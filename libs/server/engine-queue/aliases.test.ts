import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { aliasMap, asIs, canonOf, canonPlan, type Known, repoAliases } from "./aliases.ts"
import { ghCli } from "./github.ts"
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
