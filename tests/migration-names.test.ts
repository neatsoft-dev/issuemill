/// <reference lib="deno.ns" />
/**
 * Holds migration file names to the rule in docs/aggregates.md ("Naming a migration"): a new
 * migration sorts after every migration already on `main`.
 *
 * The runner applies files in name order and skips the ones a database has recorded. A new file
 * that sorts before an applied one therefore runs late on a developer's database and early on an
 * empty one, where the tables it changes do not exist yet (spy4x/template#351). The date in a name
 * is a counter, not the calendar: the names already run ahead of it.
 *
 * The test compares the working tree with a base it reads from git, and uses no network: only
 * Woodpecker's clone step holds this private repository's GitHub login.
 *
 * - A `pull_request` run compares with `refs/remotes/origin/<target>`, which its clone fetches. A
 *   new file must sort after that tip's newest. Only a file present where the branch forked can be
 *   renamed or deleted: a file newer on the target is one the branch has not merged yet.
 * - A `pull_request_metadata` run (a title edit) checks name format only: its clone fetches no
 *   target branch, and the head's `pull_request` run made the comparison.
 * - Any other Woodpecker run compares with `HEAD^`. Branches need not be up to date to merge, so
 *   two pull requests can each pass and land out of order; the push to `main` is what catches it.
 * - A local run, such as the pre-push hook, compares with `origin/main`, or with `HEAD^` when
 *   `HEAD` is `origin/main`.
 *
 * A base that cannot be read, or that holds no migrations, throws: the rule must never pass only
 * because the comparison did not happen.
 */

import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { git } from "../infra/scripts/test.ts"

const MIGRATIONS_DIR = fromFileUrl(new URL("../libs/server/db/migrations", import.meta.url))
/** The same folder as git names it, from the repository's root. */
const MIGRATIONS_PATH = `libs/server/db/migrations/`
const LOCAL_BASE = `refs/remotes/origin/main`

// `.no_transaction.sql` is the runner's ending for a statement that cannot run in a transaction.
const NAME = /^\d{4}_\d{2}_\d{2}_\d{4}_[a-z0-9]+(_[a-z0-9]+)*(\.no_transaction)?\.sql$/

type Env = (name: string) => string | undefined
type Git = (args: string[]) => Promise<string>

/** The commits a tree is compared with: the tip new files must sort after, and where it forked. */
interface BaseRefs {
  tip: string
  forkPoint: string
}

/** The migrations of the base, read from `BaseRefs`. */
interface Base {
  tip: string
  onTip: readonly string[]
  atForkPoint: readonly string[]
}

/** `tip` and the commit where `HEAD` forked from it. */
async function forkedFrom(tip: string, run: Git): Promise<BaseRefs> {
  try {
    return { tip, forkPoint: (await run([`merge-base`, tip, `HEAD`])).trim() }
  } catch (error) {
    throw new Error(`cannot compare HEAD with ${tip}: ${(error as Error).message}`, {
      cause: error,
    })
  }
}

/** What this run compares the tree with; undefined when it makes no comparison. */
async function baseRefs(env: Env, run: Git): Promise<BaseRefs | undefined> {
  const parent = { tip: `HEAD^`, forkPoint: `HEAD^` }
  const event = env(`CI_PIPELINE_EVENT`)
  if (event === `pull_request_metadata`) return undefined
  if (event === `pull_request`) {
    const target = env(`CI_COMMIT_TARGET_BRANCH`)
    if (!target) throw new Error(`CI_COMMIT_TARGET_BRANCH is unset on a pull_request run.`)
    return forkedFrom(`refs/remotes/origin/${target}`, run)
  }
  if (event) return parent
  let commits: string[]
  try {
    commits = (await run([`rev-parse`, LOCAL_BASE, `HEAD`])).trim().split(`\n`)
  } catch (error) {
    throw new Error(
      `cannot read ${LOCAL_BASE}, so run \`git fetch origin main\`: ${(error as Error).message}`,
      { cause: error },
    )
  }
  return commits[0] === commits[1] ? parent : forkedFrom(LOCAL_BASE, run)
}

/** The migration file names at `ref`. Throws when git cannot read them or finds none. */
async function namesAt(ref: string, run: Git): Promise<string[]> {
  let listing: string
  try {
    listing = await run([`ls-tree`, `-z`, `--name-only`, `--full-tree`, ref, `--`, MIGRATIONS_PATH])
  } catch (error) {
    throw new Error(`cannot read the migrations at ${ref}: ${(error as Error).message}`, {
      cause: error,
    })
  }
  const names = listing.split(`\0`).filter(Boolean).map((path) =>
    path.slice(MIGRATIONS_PATH.length)
  )
  if (names.length === 0) throw new Error(`${ref} holds no migrations in ${MIGRATIONS_PATH}.`)
  return names
}

/**
 * What is wrong with the migration files `inTree`, given the `base` they are compared with, or
 * their name format alone without one. One sentence per problem; empty when they follow the rule.
 */
export function nameProblems(inTree: readonly string[], base?: Base): string[] {
  const problems: string[] = []
  for (const name of base?.atForkPoint ?? []) {
    if (!inTree.includes(name)) {
      problems.push(
        `${name} is on the base but has no file: a migration is never renamed or deleted.`,
      )
    }
  }
  const newest = base && [...base.onTip].sort().at(-1)!
  for (const name of [...inTree].sort()) {
    if (!NAME.test(name)) {
      problems.push(
        `${name} is not named YYYY_MM_DD_NNNN_words_in_snake_case.sql or .no_transaction.sql.`,
      )
    } else if (base && newest && !base.onTip.includes(name) && name < newest) {
      problems.push(
        `${name} sorts before ${newest}, the newest migration on ${base.tip}: rename it to sort after.`,
      )
    }
  }
  return problems
}

/** `nameProblems` for this run's base. `env` and `run` stand in for the process's in tests. */
export async function migrationProblems(
  inTree: readonly string[],
  env: Env = (name) => Deno.env.get(name),
  run: Git = git,
): Promise<string[]> {
  const refs = await baseRefs(env, run)
  if (!refs) return nameProblems(inTree)
  return nameProblems(inTree, {
    tip: refs.tip,
    onTip: await namesAt(refs.tip, run),
    atForkPoint: await namesAt(refs.forkPoint, run),
  })
}

Deno.test("every migration file is well named, and none sorts before the newest on its base", async () => {
  const inTree = [...Deno.readDirSync(MIGRATIONS_DIR)].map((entry) => entry.name)
  expect(inTree.length).toBeGreaterThan(0)
  expect(await migrationProblems(inTree)).toEqual([])
})

const A = "2026_10_27_0001_tags.sql"
const B = "2026_10_28_0001_api_tokens_purged_audit.sql"
const C = "2026_10_30_0001_api_token_hardening.sql"
const LATE = "2026_11_01_0001_probe.sql"
const EARLY = "2026_10_12_0003_probe.sql"

const TARGET = `refs/remotes/origin/main`
const FORK_POINT = `fork-point`
const PULL_REQUEST = { CI_PIPELINE_EVENT: `pull_request`, CI_COMMIT_TARGET_BRANCH: `main` }
/** The events that compare with the commit before `HEAD`. */
const PARENT_EVENTS = [`push`, `tag`, `cron`]

/**
 * Runs `migrationProblems` with `env` and a git that holds `commits`, each a ref and the migrations
 * at it. Any other ref fails, as git does. `headIsMain` makes `HEAD` the same commit as `origin/main`.
 */
async function check(
  inTree: readonly string[],
  env: Record<string, string | undefined>,
  commits: Record<string, readonly string[]>,
  headIsMain = false,
): Promise<{ problems: string[]; calls: string[][] }> {
  const calls: string[][] = []
  const unknown = (ref: string) => Promise.reject(new Error(`unknown revision ${ref}`))
  const problems = await migrationProblems(inTree, (name) => env[name], (args) => {
    calls.push(args)
    const ref = args[0] === `ls-tree` ? args[4] : args[1]
    if (!(ref in commits)) return unknown(ref)
    if (args[0] === `rev-parse`) {
      return Promise.resolve(`${headIsMain ? `head` : `main`}\nhead\n`)
    }
    if (args[0] === `merge-base`) return Promise.resolve(`${FORK_POINT}\n`)
    return Promise.resolve(commits[ref].map((name) => `${MIGRATIONS_PATH}${name}\0`).join(``))
  })
  return { problems, calls }
}

/** The refs `calls` listed migrations at. */
const listed = (calls: string[][]) =>
  calls.filter((args) => args[0] === `ls-tree`).map((args) => args[4])

Deno.test("a pull request's new migration that sorts after the target's newest passes", async () => {
  const commits = { [TARGET]: [A, B], [FORK_POINT]: [A, B] }
  const { problems, calls } = await check([A, B, LATE], PULL_REQUEST, commits)
  expect(problems).toEqual([])
  expect(listed(calls)).toEqual([TARGET, FORK_POINT])
})

Deno.test("a pull request's new migration that sorts before the target's newest is refused", async () => {
  const sorted = (name: string, newest: string) =>
    `${name} sorts before ${newest}, the newest migration on ${TARGET}: rename it to sort after.`
  const upToDate = { [TARGET]: [A, B], [FORK_POINT]: [A, B] }
  expect((await check([A, B, EARLY], PULL_REQUEST, upToDate)).problems).toEqual([
    sorted(EARLY, B),
  ])
  // The target moved past the branch, whose file sorted last where it forked.
  const between = "2026_10_29_0001_probe.sql"
  const behind = { [TARGET]: [A, B, C], [FORK_POINT]: [A, B] }
  expect((await check([A, B, between], PULL_REQUEST, behind)).problems).toEqual([
    sorted(between, C),
  ])
})

Deno.test("a branch behind its target is not taken for deleting the target's newer migration", async () => {
  const commits = { [TARGET]: [A, B, C], [FORK_POINT]: [A, B] }
  expect((await check([A, B], PULL_REQUEST, commits)).problems).toEqual([])
})

Deno.test("a pull request that renames or deletes a migration from its fork point is refused", async () => {
  const commits = { [TARGET]: [A, B], [FORK_POINT]: [A, B] }
  const gone = `${B} is on the base but has no file: a migration is never renamed or deleted.`
  expect((await check([A], PULL_REQUEST, commits)).problems).toEqual([gone])
  expect((await check([A, LATE], PULL_REQUEST, commits)).problems).toEqual([gone])
})

Deno.test("a pull request whose target ref cannot be read throws, naming the ref", async () => {
  await expect(check([A], PULL_REQUEST, {})).rejects.toThrow(TARGET)
})

Deno.test("a pull request run with no target branch throws without asking git", async () => {
  const calls: string[][] = []
  const run = (args: string[]) => {
    calls.push(args)
    return Promise.resolve(``)
  }
  const env = (name: string) => name === `CI_PIPELINE_EVENT` ? `pull_request` : undefined
  await expect(migrationProblems([A], env, run)).rejects.toThrow(`CI_COMMIT_TARGET_BRANCH`)
  expect(calls).toEqual([])
})

Deno.test("a title edit checks the name format only and runs no git", async () => {
  const env = { CI_PIPELINE_EVENT: `pull_request_metadata`, CI_COMMIT_TARGET_BRANCH: `main` }
  const { problems, calls } = await check([A, `not-a-migration.sql`], env, {})
  expect(problems).toEqual([
    `not-a-migration.sql is not named YYYY_MM_DD_NNNN_words_in_snake_case.sql or .no_transaction.sql.`,
  ])
  expect(calls).toEqual([])
})

Deno.test("a run on main passes when its commit added the migration that sorts last", async () => {
  for (const event of PARENT_EVENTS) {
    const env = { CI_PIPELINE_EVENT: event }
    const { problems, calls } = await check([A, B, LATE], env, { "HEAD^": [A, B] })
    expect(problems).toEqual([])
    expect(listed(calls)).toEqual([`HEAD^`, `HEAD^`])
  }
})

Deno.test("a run on main fails when two pull requests landed their migrations out of order", async () => {
  for (const event of PARENT_EVENTS) {
    const env = { CI_PIPELINE_EVENT: event }
    expect((await check([A, B, EARLY], env, { "HEAD^": [A, B] })).problems).toEqual([
      `${EARLY} sorts before ${B}, the newest migration on HEAD^: rename it to sort after.`,
    ])
  }
})

Deno.test("a run on main throws when the commit before HEAD cannot be read", async () => {
  for (const event of PARENT_EVENTS) {
    await expect(check([A], { CI_PIPELINE_EVENT: event }, {})).rejects.toThrow(`HEAD^`)
  }
})

Deno.test("a local run on a branch compares with origin/main like a pull request", async () => {
  const commits = { [TARGET]: [A, B, C], [FORK_POINT]: [A, B] }
  const passing = await check([A, B, LATE], {}, commits)
  expect(passing.problems).toEqual([])
  expect(listed(passing.calls)).toEqual([TARGET, FORK_POINT])
  expect((await check([A, B, EARLY], {}, commits)).problems).toEqual([
    `${EARLY} sorts before ${C}, the newest migration on ${TARGET}: rename it to sort after.`,
  ])
  expect((await check([A, LATE], {}, commits)).problems).toEqual([
    `${B} is on the base but has no file: a migration is never renamed or deleted.`,
  ])
})

Deno.test("a local run on origin/main itself compares with the commit before HEAD", async () => {
  const commits = { [TARGET]: [A, B, LATE], "HEAD^": [A, B] }
  const { problems, calls } = await check([A, B, LATE], {}, commits, true)
  expect(problems).toEqual([])
  expect(listed(calls)).toEqual([`HEAD^`, `HEAD^`])
})

Deno.test("a local run without origin/main throws and says to fetch it", async () => {
  await expect(check([A], {}, {})).rejects.toThrow(`git fetch origin main`)
})

Deno.test("a base that holds no migrations throws rather than passes", async () => {
  const empty = `holds no migrations`
  await expect(check([A], PULL_REQUEST, { [TARGET]: [], [FORK_POINT]: [A] })).rejects.toThrow(empty)
  await expect(check([A], PULL_REQUEST, { [TARGET]: [A], [FORK_POINT]: [] })).rejects.toThrow(empty)
  await expect(check([A], { CI_PIPELINE_EVENT: `push` }, { "HEAD^": [] })).rejects.toThrow(empty)
  await expect(check([A], {}, { [TARGET]: [], [FORK_POINT]: [] })).rejects.toThrow(empty)
})

Deno.test("a name outside the pattern is refused on every kind of run", async () => {
  const commits = { [TARGET]: [A], [FORK_POINT]: [A], "HEAD^": [A] }
  for (
    const env of [
      PULL_REQUEST,
      { CI_PIPELINE_EVENT: `pull_request_metadata` },
      { CI_PIPELINE_EVENT: `push` },
      {},
    ]
  ) {
    for (
      const name of [
        "2026_10_29_1_probe.sql",
        "2026-10-29-0001-probe.sql",
        "2026_10_29_0001_Probe.sql",
      ]
    ) {
      expect((await check([A, name], env, commits)).problems).toEqual([
        `${name} is not named YYYY_MM_DD_NNNN_words_in_snake_case.sql or .no_transaction.sql.`,
      ])
    }
  }
})
