/**
 * Holds migration file names to the rule in docs/aggregates.md ("Naming a migration"): a new
 * migration is named `t_YYYY_MM_DD_HHMMSS_<words>.sql` by the UTC time it was written, and sorts
 * after every migration its branch has seen.
 *
 * The runner applies files in name order and skips the ones a database has recorded. A new file
 * that sorts before an applied one it depends on would run before it on an empty database
 * (spy4x/template#351). A migration can depend only on one its author could see, which was written
 * earlier, so a name taken from the time of writing sorts after it. Two branches that cannot see
 * each other's migrations may land in either order, with no rename (spy4x/ringmaster-next#312).
 * Older migrations carry a counter, `YYYY_MM_DD_NNNN_<words>.sql`, ahead of the calendar; the `t_`
 * prefix sorts after every one of them. They keep their names: databases know them by name.
 *
 * The test compares the working tree with a base it reads from git, and uses no network: only
 * Woodpecker's clone step holds this private repository's GitHub login.
 *
 * - A `pull_request` run compares with `refs/remotes/origin/<target>`, which its clone fetches, and
 *   where the branch forked from it. A new file must be named by the time and sort after the newest
 *   migration at the fork point. Only a file present at the fork point can be renamed or deleted: a
 *   file newer on the target is one the branch has not merged yet. Its time may be up to an hour
 *   past the clock, or past the newest migration when that one is named later, so a future-named
 *   migration on the target never leaves a branch without a valid name (spy4x/issuemill#1296).
 * - A `pull_request_metadata` run (a title edit) checks name format only: its clone fetches no
 *   target branch, and the head's `pull_request` run made the comparison.
 * - Any other Woodpecker run compares with `HEAD^`, for renames and deletions and for a file its
 *   commit adds with a time past the same limit, and accepts a counter name too: a pull request
 *   that forked before this rule may still land one, and two pull requests land in either order.
 * - A local run, such as the pre-push hook, compares with `origin/main` like a pull request, or with
 *   `HEAD^` like a push when `HEAD` is `origin/main`.
 *
 * A base that cannot be read, or that holds no migrations, throws: the rule must never pass only
 * because the comparison did not happen.
 */

import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { type AppliedMigration, type MigrationDriver, runMigrations } from "@spy4x/server/db"
import { git } from "../infra/scripts/test.ts"

const MIGRATIONS_DIR = fromFileUrl(new URL("../libs/server/db/migrations", import.meta.url))
/** The same folder as git names it, from the repository's root. */
const MIGRATIONS_PATH = `libs/server/db/migrations/`
const LOCAL_BASE = `refs/remotes/origin/main`

// `.no_transaction.sql` is the runner's ending for a statement that cannot run in a transaction.
const WORDS = `[a-z0-9]+(_[a-z0-9]+)*(\\.no_transaction)?\\.sql$`
/** A name taken from the UTC time of writing: year, month, day, hours, minutes, seconds. */
const NAME = new RegExp(`^t_(\\d{4})_(\\d{2})_(\\d{2})_(\\d{2})(\\d{2})(\\d{2})_${WORDS}`)
/** The counter every migration before spy4x/ringmaster-next#312 is named by. */
const COUNTER_NAME = new RegExp(`^\\d{4}_\\d{2}_\\d{2}_\\d{4}_${WORDS}`)
/** How far ahead of the checking clock a name's time may be, for clocks that disagree. */
const CLOCK_SLACK_MS = 60 * 60 * 1000

const BAD_NAME = `is not named t_YYYY_MM_DD_HHMMSS_words_in_snake_case.sql, by the UTC time it ` +
  `was written, or .no_transaction.sql.`

type Env = (name: string) => string | undefined
type Git = (args: string[]) => Promise<string>

/**
 * The commits a tree is compared with: the tip, and where it forked. `branch` is true when the tree
 * is a branch off the tip, whose new files must follow the naming rule; false when it is a commit on
 * the tip's line, checked for renames and deletions only.
 */
interface BaseRefs {
  tip: string
  forkPoint: string
  branch: boolean
}

/** The migrations of the base, read from `BaseRefs`. */
interface Base {
  tip: string
  onTip: readonly string[]
  atForkPoint: readonly string[]
  branch: boolean
}

/** `tip` and the commit where `HEAD` forked from it. */
async function forkedFrom(tip: string, run: Git): Promise<BaseRefs> {
  try {
    return { tip, forkPoint: (await run([`merge-base`, tip, `HEAD`])).trim(), branch: true }
  } catch (error) {
    throw new Error(`cannot compare HEAD with ${tip}: ${(error as Error).message}`, {
      cause: error,
    })
  }
}

/** What this run compares the tree with; undefined when it makes no comparison. */
async function baseRefs(env: Env, run: Git): Promise<BaseRefs | undefined> {
  const parent = { tip: `HEAD^`, forkPoint: `HEAD^`, branch: false }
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
export function nameProblems(
  inTree: readonly string[],
  base?: Base,
  now: Date = new Date(),
): string[] {
  const problems: string[] = []
  for (const name of base?.atForkPoint ?? []) {
    if (!inTree.includes(name)) {
      problems.push(
        `${name} is on the base but has no file: a migration is never renamed or deleted.`,
      )
    }
  }
  const newest = base && [...base.atForkPoint].sort().at(-1)!
  const newestTime = newest ? NAME.exec(newest) : null
  // A newest migration named in the future would leave no valid name until its time came, so a
  // new name may also carry a time up to the slack past it.
  const latest = Math.max(now.getTime(), newestTime ? writtenAt(newestTime) : 0) + CLOCK_SLACK_MS
  for (const name of [...inTree].sort()) {
    const time = NAME.exec(name)
    if (!base || base.onTip.includes(name)) {
      if (!time && !COUNTER_NAME.test(name)) problems.push(`${name} ${BAD_NAME}`)
    } else if (!base.branch) {
      // A commit on the tip's line adds this file: a counter name may still land, a future one not.
      if (!time && !COUNTER_NAME.test(name)) problems.push(`${name} ${BAD_NAME}`)
      else if (time && writtenAt(time) > latest) {
        problems.push(`${name} is named by a time still to come: ${renameTo(name)}.`)
      }
    } else if (COUNTER_NAME.test(name)) {
      problems.push(`${name} is named by the old counter: ${renameTo(name)}.`)
    } else if (!time) {
      problems.push(`${name} ${BAD_NAME}`)
    } else if (writtenAt(time) > latest) {
      problems.push(`${name} is named by a time still to come: ${renameTo(name)}.`)
    } else if (newest && name < newest) {
      const rename = newestTime && writtenAt(newestTime) >= now.getTime()
        ? renameAfter(name, writtenAt(newestTime))
        : renameTo(name)
      problems.push(
        `${name} sorts before ${newest}, the newest migration where this branch forked from ` +
          `${base.tip}: ${rename}.`,
      )
    }
  }
  return problems
}

/** How to rename `name` when the newest migration's time, `newest`, has not come yet. */
function renameAfter(name: string, newest: number): string {
  const stamp = new Date(newest + 1000).toISOString().replace(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2}).*$/,
    `t_$1_$2_$3_$4$5$6`,
  )
  return `rename it to ${stamp}_${words(name)}, the second after it`
}

/** The UTC time a `NAME` match carries, in milliseconds. */
function writtenAt([, year, month, day, hours, minutes, seconds]: RegExpExecArray): number {
  return Date.UTC(+year, +month - 1, +day, +hours, +minutes, +seconds)
}

/** How to rename `name` by the rule: the UTC time now, the same words. */
function renameTo(name: string): string {
  return `rename it to t_YYYY_MM_DD_HHMMSS_${words(name)}, the UTC time now`
}

/** `name` without its time or counter. */
function words(name: string): string {
  return name.replace(/^(t_\d{4}_\d{2}_\d{2}_\d{6}|\d{4}_\d{2}_\d{2}_\d{4})_/, ``)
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
    branch: refs.branch,
  })
}

Deno.test("every migration file is well named, and none sorts before the newest on its base", async () => {
  const inTree = [...Deno.readDirSync(MIGRATIONS_DIR)].map((entry) => entry.name)
  expect(inTree.length).toBeGreaterThan(0)
  expect(await migrationProblems(inTree)).toEqual([])
})

const A = "2026_10_27_0001_tags.sql"
const B = "2026_10_28_0001_api_tokens_purged_audit.sql"
/** A counter name an older pull request may still land. */
const COUNTER = "2026_12_16_0063_ci_red_heads_redelivered.sql"
const MORNING = "t_2026_11_26_100000_runs_note.sql"
const NOON = "t_2026_11_26_120000_queue_flag.sql"

const TARGET = `refs/remotes/origin/main`
const FORK_POINT = `fork-point`
const PULL_REQUEST = { CI_PIPELINE_EVENT: `pull_request`, CI_COMMIT_TARGET_BRANCH: `main` }
/** The events that compare with the commit before `HEAD`. */
const PARENT_EVENTS = [`push`, `tag`, `cron`]
const gone = (name: string) =>
  `${name} is on the base but has no file: a migration is never renamed or deleted.`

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

Deno.test("a pull request's migration named by the time of writing passes", async () => {
  const commits = { [TARGET]: [A, B], [FORK_POINT]: [A, B] }
  const { problems, calls } = await check([A, B, MORNING], PULL_REQUEST, commits)
  expect(problems).toEqual([])
  expect(listed(calls)).toEqual([TARGET, FORK_POINT])
})

Deno.test("two pull requests that add a migration the same day pass in either merge order", async () => {
  for (const [first, second] of [[MORNING, NOON], [NOON, MORNING]]) {
    // The first lands; the second, forked before it, still passes on its pull request.
    const landed = { [TARGET]: [A, B, first], [FORK_POINT]: [A, B] }
    expect((await check([A, B, second], PULL_REQUEST, landed)).problems).toEqual([])
    // Then the second lands too, and the push to main passes.
    for (const event of PARENT_EVENTS) {
      const onMain = { "HEAD^": [A, B, first] }
      expect((await check([A, B, first, second], { CI_PIPELINE_EVENT: event }, onMain)).problems)
        .toEqual([])
    }
  }
})

Deno.test("a pull request's migration that sorts before the newest at its fork point is refused", async () => {
  const commits = { [TARGET]: [A, B, NOON], [FORK_POINT]: [A, B, NOON] }
  expect((await check([A, B, NOON, MORNING], PULL_REQUEST, commits)).problems).toEqual([
    `${MORNING} sorts before ${NOON}, the newest migration where this branch forked from ` +
    `${TARGET}: rename it to t_YYYY_MM_DD_HHMMSS_runs_note.sql, the UTC time now.`,
  ])
})

Deno.test("a pull request's new migration named by the old counter is told to rename it", async () => {
  const commits = { [TARGET]: [A, B], [FORK_POINT]: [A, B] }
  expect((await check([A, B, COUNTER], PULL_REQUEST, commits)).problems).toEqual([
    `${COUNTER} is named by the old counter: rename it to ` +
    `t_YYYY_MM_DD_HHMMSS_ci_red_heads_redelivered.sql, the UTC time now.`,
  ])
})

Deno.test("a counter name that landed before a branch's migration passes on either side", async () => {
  // The counter landed first, and the branch merged main.
  const merged = { [TARGET]: [A, B, COUNTER], [FORK_POINT]: [A, B, COUNTER] }
  expect((await check([A, B, COUNTER, MORNING], PULL_REQUEST, merged)).problems).toEqual([])
  // The branch had not merged it.
  const behind = { [TARGET]: [A, B, COUNTER], [FORK_POINT]: [A, B] }
  expect((await check([A, B, MORNING], PULL_REQUEST, behind)).problems).toEqual([])
  // The counter lands after a time-named one: main takes it.
  const onMain = { "HEAD^": [A, B, MORNING] }
  expect((await check([A, B, MORNING, COUNTER], { CI_PIPELINE_EVENT: `push` }, onMain)).problems)
    .toEqual([])
})

Deno.test("a migration named by a time more than an hour ahead of the clock is refused", () => {
  const base = { tip: TARGET, onTip: [A], atForkPoint: [A], branch: true }
  const now = new Date(`2026-11-27T12:00:00Z`)
  const soon = "t_2026_11_27_125959_probe.sql"
  const later = "t_2026_11_27_130001_probe.sql"
  expect(nameProblems([A, soon], base, now)).toEqual([])
  expect(nameProblems([A, later], base, now)).toEqual([
    `${later} is named by a time still to come: rename it to t_YYYY_MM_DD_HHMMSS_probe.sql, ` +
    `the UTC time now.`,
  ])
})

Deno.test("a branch whose base's newest migration is named in the future can still add one", () => {
  const future = "t_2026_12_15_230000_runs_lead.sql"
  const base = { tip: TARGET, onTip: [A, future], atForkPoint: [A, future], branch: true }
  const now = new Date(`2026-12-15T10:00:00Z`)
  const after = "t_2026_12_15_230001_probe.sql"
  const hourAfter = "t_2026_12_16_000000_probe.sql"
  const pastHour = "t_2026_12_16_000001_probe.sql"
  const byClock = "t_2026_12_15_100000_probe.sql"
  expect(nameProblems([A, future, after], base, now)).toEqual([])
  expect(nameProblems([A, future, hourAfter], base, now)).toEqual([])
  expect(nameProblems([A, future, pastHour], base, now)).toEqual([
    `${pastHour} is named by a time still to come: rename it to t_YYYY_MM_DD_HHMMSS_probe.sql, ` +
    `the UTC time now.`,
  ])
  // The time now sorts before the newest, so the message names the first name after it.
  expect(nameProblems([A, future, byClock], base, now)).toEqual([
    `${byClock} sorts before ${future}, the newest migration where this branch forked from ` +
    `${TARGET}: rename it to t_2026_12_15_230001_probe.sql, the second after it.`,
  ])
})

Deno.test("a run on main refuses a new migration named by a time still to come", async () => {
  const future = "t_2099_01_01_000000_probe.sql"
  const refused = [
    `${future} is named by a time still to come: rename it to t_YYYY_MM_DD_HHMMSS_probe.sql, ` +
    `the UTC time now.`,
  ]
  for (const event of PARENT_EVENTS) {
    const env = { CI_PIPELINE_EVENT: event }
    // The commit adds it: refused.
    expect((await check([A, future], env, { "HEAD^": [A] })).problems).toEqual(refused)
    // An earlier commit added it: this run does not refuse it again.
    expect((await check([A, future, MORNING], env, { "HEAD^": [A, future] })).problems)
      .toEqual([])
  }
  // A local run on origin/main itself checks the same way.
  expect((await check([A, future], {}, { [TARGET]: [A], "HEAD^": [A] }, true)).problems)
    .toEqual(refused)
})

Deno.test("a run on main takes a migration named just after a future newest one", () => {
  const future = "t_2026_12_15_230000_runs_lead.sql"
  const base = { tip: `HEAD^`, onTip: [A, future], atForkPoint: [A, future], branch: false }
  const now = new Date(`2026-12-15T10:00:00Z`)
  const pastHour = "t_2026_12_16_000001_probe.sql"
  expect(nameProblems([A, future, "t_2026_12_15_230001_probe.sql"], base, now)).toEqual([])
  expect(nameProblems([A, future, pastHour], base, now)).toEqual([
    `${pastHour} is named by a time still to come: rename it to t_YYYY_MM_DD_HHMMSS_probe.sql, ` +
    `the UTC time now.`,
  ])
})

Deno.test("a branch behind its target is not taken for deleting the target's newer migration", async () => {
  const commits = { [TARGET]: [A, B, NOON], [FORK_POINT]: [A, B] }
  expect((await check([A, B], PULL_REQUEST, commits)).problems).toEqual([])
})

Deno.test("a pull request that renames or deletes a migration from its fork point is refused", async () => {
  const commits = { [TARGET]: [A, B], [FORK_POINT]: [A, B] }
  expect((await check([A], PULL_REQUEST, commits)).problems).toEqual([gone(B)])
  expect((await check([A, MORNING], PULL_REQUEST, commits)).problems).toEqual([gone(B)])
})

Deno.test("a pull request whose target ref cannot be read throws, naming the ref", async () => {
  await expect(check([A], PULL_REQUEST, {})).rejects.toThrow(TARGET)
})

Deno.test("a branch whose fork point git cannot find throws, though the tip is readable", async () => {
  // A shallow clone holds the tip but not the commit where the branch forked.
  const run = (args: string[]) => {
    if (args[0] === `merge-base`) return Promise.reject(new Error(`no merge base`))
    if (args[0] === `rev-parse`) return Promise.resolve(`main\nhead\n`)
    return Promise.resolve(`${MIGRATIONS_PATH}${A}\0${MIGRATIONS_PATH}${NOON}\0`)
  }
  for (const env of [PULL_REQUEST, {}] as Record<string, string>[]) {
    await expect(migrationProblems([A, NOON, MORNING], (name) => env[name], run)).rejects
      .toThrow(`cannot compare HEAD with ${TARGET}: no merge base`)
  }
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
  const { problems, calls } = await check([A, COUNTER, MORNING, `not-a-migration.sql`], env, {})
  expect(problems).toEqual([`not-a-migration.sql ${BAD_NAME}`])
  expect(calls).toEqual([])
})

Deno.test("a run on main takes migrations that landed in either order", async () => {
  for (const event of PARENT_EVENTS) {
    const env = { CI_PIPELINE_EVENT: event }
    const { problems, calls } = await check([A, B, NOON, MORNING], env, { "HEAD^": [A, B, NOON] })
    expect(problems).toEqual([])
    expect(listed(calls)).toEqual([`HEAD^`, `HEAD^`])
  }
})

Deno.test("a run on main fails when its commit deleted a migration", async () => {
  for (const event of PARENT_EVENTS) {
    const env = { CI_PIPELINE_EVENT: event }
    expect((await check([A, NOON], env, { "HEAD^": [A, B] })).problems).toEqual([gone(B)])
  }
})

Deno.test("a run on main throws when the commit before HEAD cannot be read", async () => {
  for (const event of PARENT_EVENTS) {
    await expect(check([A], { CI_PIPELINE_EVENT: event }, {})).rejects.toThrow(`HEAD^`)
  }
})

Deno.test("a local run on a branch compares with origin/main like a pull request", async () => {
  const commits = { [TARGET]: [A, B, NOON], [FORK_POINT]: [A, B] }
  const passing = await check([A, B, MORNING], {}, commits)
  expect(passing.problems).toEqual([])
  expect(listed(passing.calls)).toEqual([TARGET, FORK_POINT])
  expect((await check([A, B, COUNTER], {}, commits)).problems).toEqual([
    `${COUNTER} is named by the old counter: rename it to ` +
    `t_YYYY_MM_DD_HHMMSS_ci_red_heads_redelivered.sql, the UTC time now.`,
  ])
  expect((await check([A, MORNING], {}, commits)).problems).toEqual([gone(B)])
})

Deno.test("a local run on origin/main itself compares with the commit before HEAD", async () => {
  const commits = { [TARGET]: [A, B, NOON], "HEAD^": [A, B] }
  const { problems, calls } = await check([A, B, NOON], {}, commits, true)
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

Deno.test("a name outside both patterns is refused on every kind of run", async () => {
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
        "t_2026_11_27_1200_probe.sql",
        "T_2026_11_27_120000_probe.sql",
        "t_2026_11_27_120000_Probe.sql",
      ]
    ) {
      expect((await check([A, name], env, commits)).problems).toEqual([`${name} ${BAD_NAME}`])
    }
  }
})

/**
 * A driver over an in-memory history, recording what it applies. `applied` is the history.
 */
function memoryDriver(applied: AppliedMigration[]): MigrationDriver & { ran: string[] } {
  const ran: string[] = []
  const record = (migration: { name: string; checksum: string }) => {
    ran.push(migration.name)
    applied.push({ name: migration.name, checksum: migration.checksum })
    return Promise.resolve()
  }
  return {
    ran,
    withLock: (run) => run(),
    createHistoryTable: () => Promise.resolve(),
    appliedMigrations: () => Promise.resolve([...applied]),
    applyInTransaction: record,
    applyWithoutTransaction: record,
  }
}

Deno.test("the runner applies a time-named migration after every counter one, and only once", async () => {
  const files: Record<string, string> = {
    [NOON]: `SELECT 3`,
    [COUNTER]: `SELECT 2`,
    [A]: `SELECT 1`,
    "t_2026_11_26_100000_index.no_transaction.sql": `SELECT 4`,
  }
  const reader = {
    list: () => Promise.resolve(Object.keys(files)),
    readText: (_folder: string, name: string) => Promise.resolve(files[name]),
  }
  const stem = (name: string) => name.replace(/(\.no_transaction)?\.sql$/, ``)
  const history: AppliedMigration[] = []
  const empty = memoryDriver(history)
  await runMigrations(empty, { folder: `migrations`, reader })
  expect(empty.ran).toEqual([
    stem(A),
    stem(COUNTER),
    `t_2026_11_26_100000_index`,
    stem(NOON),
  ])
  const again = memoryDriver(history)
  await runMigrations(again, { folder: `migrations`, reader })
  expect(again.ran).toEqual([])
})
