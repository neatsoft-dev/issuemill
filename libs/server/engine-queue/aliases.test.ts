import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import {
  aliasMap,
  asIs,
  canonOf,
  canonPlan,
  currentNames,
  type Known,
  type NameRead,
  readCurrentNames,
  renamer,
  repoAliases,
} from "./aliases.ts"
import { type Exec, ghCli } from "./github.ts"
import { fakeGh } from "./testing/fake-gh.ts"

Deno.test(`repository identity reads overlap within the pool and keep project precedence`, async () => {
  const rows = Array.from({ length: 19 }, (_, i) => ({ project: `p${i}`, repoId: `7`, own: true }))
  const tx = (() => rows) as unknown as postgres.TransactionSql
  const github = ghCli(fakeGh().exec)
  let active = 0
  let peak = 0
  github.repoIdentity = async () => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return { id: 7, name: `acme/new` }
  }
  const { canon: resolve } = await repoAliases(tx, github, [])
  expect(resolve(`acme/new#1`)).toBe(`acme/p0#1`)
  expect(peak).toBe(8)
})

Deno.test(`a failed lookup names the repositories whose id is known, and no failure names none`, async () => {
  const rows = [
    { project: `Shop`, repoId: `7`, own: true },
    { project: `lib`, repoId: null, own: true },
    { project: `seed`, repoId: null, own: true },
  ]
  const tx = (() => rows) as unknown as postgres.TransactionSql
  const fake = fakeGh()
  expect((await repoAliases(tx, ghCli(fake.exec), [])).identified).toBe(null)
  fake.failing.add(`acme/seed`).add(`acme/Shop`)
  expect((await repoAliases(tx, ghCli(fake.exec), [])).identified)
    .toEqual(new Set([`acme/shop`, `acme/lib`]))
})

const OLD: Known = { repo: `acme/old`, id: 7, name: `acme/new` }
const canon = (...known: Known[]) => canonOf(aliasMap(known))

Deno.test(`a ref under a renamed repository's new name comes under its registered name`, () => {
  expect(canon(OLD)(`acme/new#5`)).toBe(`acme/old#5`)
  expect(canon(OLD)(`ACME/New#5`)).toBe(`acme/old#5`)
  expect(canon(OLD)(`acme/old#5`)).toBe(`acme/old#5`)
})

Deno.test(`a shadow project that shares a live project's repository id maps to the live one`, () => {
  const next: Known = { repo: `acme/old-next`, id: 7, name: `acme/new` }
  // The live project comes first, as the read orders them.
  expect(canon(OLD, next)(`acme/old-next#5`)).toBe(`acme/old#5`)
  expect(canon(OLD, next)(`acme/new#5`)).toBe(`acme/old#5`)
})

Deno.test(`a ref in another letter case comes under the name its repository is registered with`, () => {
  const resolve = canonOf(new Map(), [`acme/shop`])
  expect(resolve(`Acme/SHOP#5`)).toBe(`acme/shop#5`)
  expect(resolve(`acme/other#5`)).toBe(`acme/other#5`)
})

Deno.test(`a project whose repository could not be read is not aliased`, () => {
  const unread: Known = { repo: `acme/old`, id: null, name: null }
  expect(aliasMap([unread]).size).toBe(0)
  expect(canon(unread)(`acme/new#5`)).toBe(`acme/new#5`)
})

Deno.test(`a repository never renamed maps nothing, and refs that name no issue stay as they are`, () => {
  const same: Known = { repo: `acme/seed`, id: 3, name: `acme/seed` }
  expect(aliasMap([same]).size).toBe(0)
  expect(canonOf(aliasMap([same]))).toBe(asIs)
  for (
    const ref of [`jsr:@acme/new@1.2.3`, `not before 2026-12-09`, `pipelines acme/new x 1 after 2`]
  ) {
    expect(canon(OLD)(ref)).toBe(ref)
  }
})

Deno.test(`a new name that is another registered project's repository is never taken from it`, () => {
  const other: Known = { repo: `acme/new`, id: 9, name: `acme/new` }
  expect(canon(OLD, other)(`acme/new#5`)).toBe(`acme/new#5`)
})

Deno.test(`a planned issue under a new name is planned under its registered name, once`, () => {
  const plan = [
    { issue: `acme/new#5`, title: `a`, source: `p1` },
    { issue: `acme/old#5`, title: `a`, source: `tooling` },
    { issue: `acme/seed#1`, title: `b`, source: `p2` },
  ]
  expect(canonPlan(plan, canon(OLD))).toEqual([
    { issue: `acme/old#5`, title: `a`, source: `p1` },
    { issue: `acme/seed#1`, title: `b`, source: `p2` },
  ])
})

/** A read of `repo`, which GitHub answers as `name` with `id`. */
const named = (
  repo: string,
  name: string,
  id = 7,
  storedId: number | null = id,
): NameRead => ({ repo, storedId, read: { id, name } })

/** The {@link currentNames} of `reads`, as entries. */
const current = (...reads: NameRead[]) => [...currentNames(reads)]

Deno.test(`a repository that could not be read keeps its registered name`, () => {
  expect(current({ repo: `acme/old`, storedId: 7, read: null })).toEqual([])
})

Deno.test(`a repository GitHub answers under its registered name keeps it`, () => {
  expect(current(named(`acme/old`, `acme/old`))).toEqual([])
})

Deno.test(`every registered name of one repository gets GitHub's letter case`, () => {
  expect(current(named(`acme/old`, `acme/New`), named(`acme/new`, `acme/New`))).toEqual([
    [`acme/old`, `acme/New`],
    [`acme/new`, `acme/New`],
  ])
})

Deno.test(`an unread repository gets the name read for its stored id under another registered name`, () => {
  const read = named(`acme/old`, `acme/New`)
  for (const repo of [`acme/new`, `acme/old-next`]) {
    expect(current(read, { repo, storedId: 7, read: null })).toEqual([
      [`acme/old`, `acme/New`],
      [repo, `acme/New`],
    ])
  }
  expect(current(read, { repo: `acme/other`, storedId: null, read: null })).toHaveLength(1)
})

Deno.test(`stalled GitHub reads stop at one deadline for all of them, and every name stays`, async () => {
  const rows = Array.from({ length: 33 }, (_, i) => ({ project: `p${i}`, repoId: `7`, own: true }))
  const sql = (() => rows) as unknown as postgres.Sql
  let stopped = 0
  const stalled: Exec = (_, { signal }) =>
    new Promise((_, reject) => {
      const stop = () => {
        stopped++
        reject(signal.reason)
      }
      if (signal.aborted) return stop()
      signal.addEventListener(`abort`, stop)
    })
  const shown = await readCurrentNames(sql, stalled, 20)
  expect(stopped).toBe(33)
  expect(shown(`acme/p0#1`)).toBe(`acme/p0#1`)
})

Deno.test(`a renamed repository is shown under its current name, with its id stored or not`, () => {
  expect(current(named(`acme/old`, `acme/new`))).toEqual([[`acme/old`, `acme/new`]])
  expect(current(named(`Acme/Old`, `acme/new`, 7, null))).toEqual([[`acme/old`, `acme/new`]])
})

Deno.test(`a current name registered as the same repository is used`, () => {
  const to = [[`acme/old`, `acme/new`]]
  expect(current(named(`acme/old`, `acme/new`), named(`acme/new`, `acme/new`))).toEqual(to)
  // The registered current name's id may be only stored: its own read failed.
  const unread: NameRead = { repo: `acme/new`, storedId: 7, read: null }
  expect(current(named(`acme/old`, `acme/new`), unread)).toEqual(to)
})

Deno.test(`a current name registered as another or an unknown repository is never used`, () => {
  const old = named(`acme/old`, `acme/new`)
  expect(current(old, named(`acme/new`, `acme/new`, 9))).toEqual([])
  expect(current(old, { repo: `acme/new`, storedId: null, read: null })).toEqual([])
})

Deno.test(`an old name GitHub gave to another repository is not renamed`, () => {
  expect(current(named(`acme/old`, `acme/new`, 9, 7))).toEqual([])
})

Deno.test(`two registered names of one repository are both shown under its current name`, () => {
  expect(current(named(`acme/old`, `acme/new`), named(`acme/old-next`, `acme/new`))).toEqual([
    [`acme/old`, `acme/new`],
    [`acme/old-next`, `acme/new`],
  ])
})

const rename = renamer(new Map([[`acme/old`, `acme/new`], [`acme/new`, `acme/newest`]]))

Deno.test(`the renamer replaces whole repository names, in refs and GitHub links`, () => {
  for (
    const [from, to] of [
      [`acme/old`, `acme/new`],
      [`ACME/Old#5 (closed)`, `acme/new#5 (closed)`],
      [`lead acme/old#5 (acme/old#5)`, `lead acme/new#5 (acme/new#5)`],
      [`https://github.com/acme/old/pull/5`, `https://github.com/acme/new/pull/5`],
      [`main of acme/old is red; see acme/old.`, `main of acme/new is red; see acme/new.`],
      [`acme/old, acme/old: acme/old...`, `acme/new, acme/new: acme/new...`],
    ]
  ) {
    expect(rename(from)).toBe(to)
  }
})

Deno.test(`the renamer never chains one rename into another`, () => {
  expect(rename(`acme/old#1 acme/new#2`)).toBe(`acme/new#1 acme/newest#2`)
})

Deno.test(`the renamer leaves longer names, paths and packages as they are`, () => {
  for (
    const text of [
      `acme/old-prototype#1`,
      `acme/old.js`,
      `acme/old_2`,
      `xacme/old`,
      `the worktree /srv/worktrees/acme/old/fix: idle`,
      `jsr:@acme/old@1.2.3`,
    ]
  ) {
    expect(rename(text)).toBe(text)
  }
})

Deno.test(`a renamer with no rename returns every text unchanged`, () => {
  expect(renamer(new Map())(`acme/old#1`)).toBe(`acme/old#1`)
})
