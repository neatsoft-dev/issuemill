/**
 * The red main of a live project (docs/engine-queue.md, "A red main of a live project"), ported
 * from the old engine's `src/red-main.ts`: once per dispatcher pass, before the tick, main of each
 * live project's repository is read from GitHub. A red one gets its row in `tick_red_mains` and one
 * fix issue per streak, and no push; a green one ends the streak and closes the fix issue the engine
 * filed. Each failed check is followed by name along main ({@link stillFailing}) and remembered in
 * the row, so a newer commit without that check never clears it.
 * Merge on green (`merge-green.ts`) reads main's commits itself and holds while the newest finished
 * one is red; the row names the fix issue whose PR may pass. {@link livePlan} decides, {@link liveRedMains} acts. Every step is safe to
 * repeat: the row is claimed first, and an open fix issue is adopted before one is filed. A red
 * main only on CI load ({@link loadOnly}), one whose failing tests the owner's open issue or
 * just-merged PR names ({@link namingIssue}, {@link namingPull}), and one whose pipeline a fix issue
 * closed in the last 24 hours already names ({@link coveringIssue}) file no issue; that closed issue
 * is read by number from recent streaks first, then searched for. Outcomes are log lines; nothing
 * throws out of a pass.
 *
 * @module
 */
import { type } from "arktype"
import type postgres from "postgres"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { install } from "@server/engine-settings/install.ts"
import {
  type CiFault,
  type CiPipelines,
  classifyLog,
  type LogReading,
  MAX_TESTS,
  pipelineRef,
  redSteps,
} from "./ci-flake.ts"
import {
  type GitHub,
  GREEN,
  type IssueState,
  type MainCommit,
  RED,
  RED_CHECK,
  type Texted,
} from "./github.ts"
import type { LoadSignals } from "./load-hold.ts"
import {
  canceled,
  deciding,
  MAIN_GREEN,
  type MainRead,
  plainLink,
  STOPPED,
  UNFINISHED,
} from "./merge-green.ts"
import { readOwnLoadLimits, readOwnPause, readOwnProjects } from "./own-settings.ts"
import type { RedMain } from "./red-main.ts"
import { liveProjects } from "./store.ts"
import { pipelineUrl } from "./wakes.ts"

/** What starts every line this step logs. */
const SOURCE = `red-main`

/** The title prefix of every fix issue, the old engine's: an open one is adopted. */
export const FIX_TITLE = `Red main:`

/** The labels of a fix issue; a repository missing one gets it created first. */
export const FIX_LABELS = [`bug`, `p1-critical`]

/** The context name prefix of a Woodpecker push pipeline's status. */
const PUSH_CONTEXT = `ci/woodpecker/push/`

const Failed = type({ context: `string`, commit: `string`, url: `string | null` })

/** A check of main that failed and has not passed since. */
export type FailedCheck = typeof Failed.infer

/** A row of `tick_red_mains` with the failed checks it remembers. */
export type LiveRow = RedMain & { failed: FailedCheck[] }

/** The red main its failed checks show, or without any the deciding commit. */
export interface RedRead {
  /** The newest red commit among the failed checks, else the deciding commit. */
  commit: string
  /** The oldest commit of the red run `commit` ends. */
  firstRed: string
  /**
   * The commits of main newer than `commit`, newest first. The red pipeline ran with every
   * older commit in, so only a merge among these can be its fix.
   */
  newer: string[]
  /** The failed Woodpecker push pipeline's number on the installation's server, else 0. */
  pipeline: number
  /** The failed check's address: the Woodpecker push pipeline's first, or `null`. */
  url: string | null
  /** The names of the failed checks. */
  failed: string[]
  /** The checks {@link stillFailing} names; none when only the deciding commit is red. */
  checks: FailedCheck[]
  /** There are `checks` and the commit of none of them is among the commits read. */
  unseen: boolean
}

/** What main of a repository says. */
export type MainCall =
  | { kind: `green`; commit: string; url: string | null }
  | { kind: `red`; red: RedRead }
  | { kind: `unknown`; why: string }

/**
 * The first address among `checks`: a Woodpecker push pipeline's on the
 * installation's server (`ENGINE_WOODPECKER_URL`) first, as the old engine read it, else the first other check's with a plain link
 * (GitHub Actions, CircleCI, another Woodpecker); `null` when none has one.
 */
function pushUrl(
  picked: readonly { context: string; targetUrl: string | null }[],
): string | null {
  const woodpecker = picked.find(({ context, targetUrl }) =>
    context.startsWith(PUSH_CONTEXT) && targetUrl && pipelineUrl().test(targetUrl)
  )
  if (woodpecker) return woodpecker.targetUrl
  for (const { targetUrl } of picked) {
    const link = plainLink(targetUrl)
    if (link) return link
  }
  return null
}

/** Whether a check in `state` failed; one only stopped says so on the newest commit alone. */
const failedState = (state: string, newest: boolean) =>
  RED_CHECK.includes(state) && (newest || !STOPPED.includes(state))

/** Whether a check in `state` passed; a skipped one did not run, so it says nothing. */
const passedState = (state: string) => state !== `SKIPPED` && GREEN.includes(state)

/**
 * The checks of main that still fail, newest failed commit first, those on no commit read last. The
 * newest result of each name decides, over `commits` (newest first): `SUCCESS` or `NEUTRAL` passed;
 * failed is failing at that commit; `SKIPPED`, unfinished, and `error` or `CANCELLED` below the
 * newest commit, say nothing. A name red and green on one commit is red. A `remembered` check stands
 * unless a result is on its commit or a newer one, or its commit is no longer read. Pure.
 */
export function stillFailing(
  commits: readonly MainCommit[],
  remembered: readonly FailedCheck[],
): FailedCheck[] {
  /** By check name, its result's commit index; `check` is `null` for one that passed. */
  const results = new Map<string, { check: FailedCheck | null; at: number }>()
  commits.forEach(({ oid, contexts }, at) => {
    // Failures first, so one wins over a green check of the same name on its commit.
    for (const { context, state, targetUrl } of contexts) {
      if (!results.has(context) && failedState(state, at === 0)) {
        results.set(context, { check: { context, commit: oid, url: plainLink(targetUrl) }, at })
      }
    }
    for (const { context, state } of contexts) {
      if (!results.has(context) && passedState(state)) results.set(context, { check: null, at })
    }
  })
  const index = new Map(commits.map(({ oid }, i) => [oid, i]))
  for (const check of remembered) {
    const found = results.get(check.context)
    const at = index.get(check.commit)
    // An older result never replaces a newer remembered failure.
    if (!found || (at !== undefined && found.at > at)) {
      results.set(check.context, { check, at: at ?? commits.length })
    }
  }
  const rank = (check: FailedCheck) => index.get(check.commit) ?? commits.length
  return [...results.values()].flatMap(({ check }) => check ?? []).sort((a, b) => rank(a) - rank(b))
}

/**
 * The oldest commit of the red run of the checks `names`, walking `older` (newest first) from
 * `newest`: it extends while one of them is red, ends at a commit where one is green and none red,
 * and passes over a commit that says nothing about them.
 */
function redSince(newest: string, older: readonly MainCommit[], names: readonly string[]): string {
  let first = newest
  // A set: main can name thousands of checks.
  const wanted = new Set(names)
  for (const { oid, contexts } of older) {
    const named = contexts.filter(({ context }) => wanted.has(context))
    if (named.some(({ state }) => failedState(state, false))) first = oid
    else if (named.some(({ state }) => passedState(state))) break
  }
  return first
}

/** The red read of `commit`, whose red run started at `firstRed`. */
function redCall(
  commits: readonly MainCommit[],
  commit: string,
  firstRed: string,
  links: readonly { context: string; targetUrl: string | null }[],
  failed: string[],
  checks: FailedCheck[],
): MainCall {
  const at = commits.findIndex(({ oid }) => oid === commit)
  const newer = (at === -1 ? commits : commits.slice(0, at)).map((c) => c.oid)
  const url = pushUrl(links)
  const woodpecker = url ? pipelineUrl().exec(url) : null
  const pipeline = woodpecker ? Number(woodpecker[2]) : 0
  const unseen = checks.length > 0 &&
    checks.every((check) => !commits.some(({ oid }) => oid === check.commit))
  return { kind: `red`, red: { commit, firstRed, newer, pipeline, url, failed, checks, unseen } }
}

/**
 * What `main` says, given the checks `remembered` as failed. Red while any check still fails
 * ({@link stillFailing}); else by the rule merge on green holds by ({@link deciding}), so a row
 * lasts at least as long as the hold: the newest commit with a finished rollup decides, and a
 * canceled pipeline under a newer commit is passed over, in the red streak too. Unreadable, or
 * without a failed check no finished commit or a state neither green nor red, is `unknown`. Pure.
 */
export function readMain(main: MainRead, remembered: readonly FailedCheck[] = []): MainCall {
  if (`error` in main) return { kind: `unknown`, why: `main could not be read: ${main.error}` }
  const { commits } = main
  const checks = stillFailing(commits, remembered)
  if (checks.length > 0) {
    const { commit } = checks[0]
    const names = checks.map((check) => check.context)
    const at = commits.findIndex(({ oid }) => oid === commit)
    const firstRed = at === -1 ? commit : redSince(commit, commits.slice(at + 1), names)
    const links = checks.map(({ context, url }) => ({ context, targetUrl: url }))
    return redCall(commits, commit, firstRed, links, names, checks)
  }
  const at = deciding(commits)
  if (at === null) return { kind: `unknown`, why: `no commit of main has finished checks` }
  const commit = commits[at]
  if (commit.state === MAIN_GREEN) {
    const url = pushUrl(commit.contexts.filter(({ state }) => state === MAIN_GREEN))
    return { kind: `green`, commit: commit.oid, url }
  }
  if (!RED.includes(commit.state!)) {
    return { kind: `unknown`, why: `main reports ${commit.state} at ${commit.oid.slice(0, 7)}` }
  }
  let firstRed = commit.oid
  for (const older of commits.slice(at + 1)) {
    if (older.state === null || UNFINISHED.includes(older.state)) continue
    if (canceled(older)) continue
    if (!RED.includes(older.state)) break
    firstRed = older.oid
  }
  const red = commit.contexts.filter(({ state }) => RED_CHECK.includes(state))
  return redCall(commits, commit.oid, firstRed, red, red.map((c) => c.context), [])
}

/** The state of a row's fix issue: GitHub's, `none` without one, `unknown` when unread. */
export type FixState = IssueState | `none` | `unknown`

/** What {@link livePlan} tells the step to do about one repository. */
export enum LiveAct {
  Nothing = 1,
  /** The red streak is over: delete the row, and close the fix issue when `close`. */
  Clear,
  /** Main is red: claim a row, file or adopt a fix issue, each when its flag says so. */
  Red,
}

/** The decision on one repository. */
export type LivePlan =
  | { act: LiveAct.Nothing }
  | { act: LiveAct.Clear; close: boolean }
  | { act: LiveAct.Red; claim: boolean; file: boolean }

/**
 * What to do about a repository whose main says `call`, with its `row` and the state of the row's
 * fix issue. A green main with a row clears it and closes a fix issue not known to be closed; a
 * red one claims a missing row, files a fix issue when the row has none or its issue is closed or
 * gone. A red one whose failed commits have all left the commits read ({@link RedRead.unseen}),
 * with its fix issue closed or gone, clears the row instead: the way out for a check renamed or
 * removed. An unread fix issue files nothing this pass. Pure.
 */
export function livePlan(call: MainCall, row: LiveRow | null, fix: FixState): LivePlan {
  if (call.kind === `unknown`) return { act: LiveAct.Nothing }
  if (call.kind === `green`) {
    if (!row) return { act: LiveAct.Nothing }
    return { act: LiveAct.Clear, close: fix === `open` || fix === `unknown` }
  }
  const over = fix === `closed` || fix === `gone`
  if (over && call.red.unseen) return { act: LiveAct.Clear, close: false }
  return {
    act: LiveAct.Red,
    claim: row === null,
    file: fix === `none` || fix === `closed` || fix === `gone`,
  }
}

/**
 * The faults CI load causes: a step out of time, a missed Lighthouse score, a missed clock, a
 * browser that did not answer.
 */
export const LOAD_FAULTS: readonly CiFault[] = [`timeout`, `lighthouse`, `timing`, `load`]

/** The most failing tests compared with issues and PRs; more files a fix issue. */
export const MAX_FIX_TESTS = 10

/** How long a merged PR naming every failing test holds the filer back. */
export const FIXED_WITHIN_MS = 24 * 60 * 60 * 1000

/** One log reading per failed step of a red main's pipeline, or `null` when any was not read. */
export type Readings = LogReading[] | null

/**
 * The load faults of `readings` when the CI backlog is over its limit (0 is off) and every failed
 * step ended on one, so the red main is load, not a bug; else `null`. An unread backlog or log,
 * or no failed step, is `null`. Pure.
 */
export function loadOnly(
  readings: Readings,
  backlog: number | null,
  limit: number,
): CiFault[] | null {
  if (limit <= 0 || backlog === null || backlog <= limit) return null
  if (!readings || readings.length === 0) return null
  // A hung check may be main's own bug, and there is no PR to compare it with.
  const faults = readings.map((reading) => reading.hung ? null : reading.fault)
  if (!faults.every((fault) => fault !== null && LOAD_FAULTS.includes(fault))) return null
  return [...new Set(faults as CiFault[])]
}

/**
 * The failing tests `readings` name, as untrusted text, when every failed step names at least one
 * and fewer than {@link MAX_TESTS}, and they are at most {@link MAX_FIX_TESTS} in all; else none,
 * so the filer files. A reading keeps only {@link MAX_TESTS} names, so a step naming that many may
 * have failed more. Pure.
 */
export function failingTestsOf(readings: Readings): string[] {
  const unknown = (reading: LogReading) =>
    reading.tests.length === 0 || reading.tests.length >= MAX_TESTS
  if (!readings || readings.some(unknown)) return []
  const tests = [...new Set(readings.flatMap((reading) => reading.tests))]
  return tests.length > MAX_FIX_TESTS ? [] : tests
}

/** Whether `item`'s title or body holds every one of `tests`, case-sensitive. */
const namesAll = (tests: readonly string[], item: Texted) =>
  tests.every((test) => item.title.includes(test) || item.body.includes(test))

/**
 * The newest of `issues` that `owner` opened and that names every one of `tests`, or `null`; none
 * without tests. Another author's issue never counts, so nobody else can silence the filer. Pure.
 */
export function namingIssue(
  tests: readonly string[],
  issues: readonly Texted[],
  owner: string,
): Texted | null {
  if (tests.length === 0) return null
  return issues.filter((issue) => issue.author === owner && namesAll(tests, issue))
    .sort((a, b) => b.number - a.number)[0] ?? null
}

/**
 * The first of `pulls` that `owner` opened, that merged within {@link FIXED_WITHIN_MS} of `now` as
 * one of the `newer` commits of main and that names every one of `tests`, or `null`; none without
 * tests. The red pipeline ran with every older commit in, so the PR that broke a test, whose body
 * may name it, never counts. Pure.
 */
export function namingPull(
  tests: readonly string[],
  pulls: readonly Texted[],
  owner: string,
  now: number,
  newer: readonly string[],
): Texted | null {
  if (tests.length === 0) return null
  return pulls.find((pull) =>
    pull.author === owner && pull.mergeCommit !== null && newer.includes(pull.mergeCommit) &&
    pull.mergedAt !== null &&
    now - Date.parse(pull.mergedAt) <= FIXED_WITHIN_MS && namesAll(tests, pull)
  ) ?? null
}

/**
 * The newest of `closed` that already covers `red`: the owner's, titled {@link FIX_TITLE}, closed
 * in the last 24 hours, and with a whole body line naming the same pipeline (`- Pipeline: <url>`),
 * or, when `red` has no link, the same newest red commit. A line is compared whole, so one
 * pipeline's address never matches another it prefixes. Pure; a body is untrusted text.
 */
export function coveringIssue(
  red: RedRead,
  closed: readonly Texted[],
  owner: string,
  now: number,
): Texted | null {
  const line = red.url ? `- Pipeline: ${red.url}` : `- Newest red commit: ${red.commit}`
  return closed
    .filter((issue) =>
      issue.author === owner && issue.title.startsWith(FIX_TITLE) && issue.closedAt !== null &&
      now - Date.parse(issue.closedAt) <= FIXED_WITHIN_MS &&
      issue.body.split(`\n`).some((text) => text.trim() === line)
    )
    .sort((a, b) => b.number - a.number)[0] ?? null
}

/** The engine's own red mains, in `tick_red_mains`. */
export interface RedStore {
  read(repo: string): Promise<LiveRow | null>
  /** Inserts `main` with its failed checks; a row already there stays as it is. */
  claim(main: RedMain, failed?: readonly FailedCheck[]): Promise<void>
  setFailed(repo: string, failed: readonly FailedCheck[]): Promise<void>
  setIssue(repo: string, issue: string): Promise<void>
  remove(repo: string): Promise<void>
  /**
   * The fix issues of `repo`'s open streak and of the streaks that ended in the last 24 hours,
   * newest streak first; a streak without one is left out.
   */
  recentIssues(repo: string): Promise<string[]>
}

/** {@link RedStore} on Postgres. */
export const sqlRedStore = (sql: postgres.Sql): RedStore => ({
  async read(repo) {
    const [row] = await sql<(RedMain & { failed: unknown })[]>`
      SELECT repo, pipeline, issue, failed FROM tick_red_mains WHERE repo = ${repo}`
    return row ? { ...row, failed: Failed.array().assert(row.failed) } : null
  },
  async claim({ repo, pipeline, issue }, failed = []) {
    await sql.begin(async (tx) => {
      const result = await tx`
        INSERT INTO tick_red_mains (repo, pipeline, issue, failed)
        VALUES (${repo}, ${pipeline}, ${issue}, ${tx.json([...failed])})
        ON CONFLICT (repo) DO NOTHING`
      if (result.count > 0) {
        await tx`
          INSERT INTO red_main_streaks (repo, pipeline, issue)
          VALUES (${repo}, ${pipeline}, ${issue}) ON CONFLICT DO NOTHING`
      }
      await announceEngineChange(tx, result.count)
    })
  },
  async setFailed(repo, failed) {
    // Nothing the panel shows changes, so no announcement.
    await sql`UPDATE tick_red_mains SET failed = ${sql.json([...failed])} WHERE repo = ${repo}`
  },
  async setIssue(repo, issue) {
    await sql.begin(async (tx) => {
      const result = await tx`UPDATE tick_red_mains SET issue = ${issue} WHERE repo = ${repo}`
      await tx`UPDATE red_main_streaks SET issue = ${issue} WHERE repo = ${repo} AND ended_at IS NULL`
      await announceEngineChange(tx, result.count)
    })
  },
  async remove(repo) {
    await sql.begin(async (tx) => {
      const result = await tx`DELETE FROM tick_red_mains WHERE repo = ${repo}`
      await tx`UPDATE red_main_streaks SET ended_at = now() WHERE repo = ${repo} AND ended_at IS NULL`
      await announceEngineChange(tx, result.count)
    })
  },
  async recentIssues(repo) {
    const rows = await sql<{ issue: string }[]>`
      SELECT issue FROM red_main_streaks
      WHERE repo = ${repo} AND issue IS NOT NULL
        AND (ended_at IS NULL OR ended_at >= now() - INTERVAL '24 hours')
      ORDER BY started_at DESC`
    return rows.map((row) => row.issue)
  },
})

/** What the step needs from the machine. */
export interface LiveRedDeps {
  github: Pick<
    GitHub,
    | `mainCommits`
    | `issueState`
    | `openIssueByTitle`
    | `closedIssueTexts`
    | `issueText`
    | `openIssueTexts`
    | `mergedPullTexts`
    | `createIssue`
    | `closeIssue`
    | `commentIssue`
  >
  store: RedStore
  /** Why the own pause holds the engine, or `null`. */
  paused(): Promise<string | null>
  /** The repositories of the live projects, `owner/repo`. */
  repos(): Promise<string[]>
  /** The failed pipeline's reads; `null` reads no log, so every red main files. */
  ci: Pick<CiPipelines, `pipeline` | `stepLog`> | null
  /** The CI workflows waiting for an agent, `null` when unread. */
  ciPending(): Promise<number | null>
  /** The CI backlog limit of the load hold, 0 when off. */
  ciLimit(): Promise<number>
  /** Now, in epoch milliseconds. */
  now(): number
  log(line: string): void
}

/** The repositories of the live projects, `owner/repo`, in the project list's order. */
export async function liveRepos(sql: postgres.Sql): Promise<string[]> {
  const live = await liveProjects(sql)
  return (await readOwnProjects(sql)).filter((p) => live.has(p.name)).map((p) => p.repo)
}

/**
 * The deps on this host's Postgres, through `github`. Without `ci` no log is read and
 * without `signals` the CI backlog is unread, so both skips stay off and every red main files.
 */
export function hostLiveRedDeps(
  sql: postgres.Sql,
  github: LiveRedDeps[`github`],
  log: (line: string) => void,
  ci: LiveRedDeps[`ci`] = null,
  signals: Pick<LoadSignals, `ciPending`> | null = null,
): LiveRedDeps {
  return {
    github,
    store: sqlRedStore(sql),
    paused: () => readOwnPause(sql),
    repos: () => liveRepos(sql),
    ci,
    ciPending: () => signals ? signals.ciPending() : Promise.resolve(null),
    ciLimit: async () => (await readOwnLoadLimits(sql)).ci,
    now: () => Date.now(),
    log,
  }
}

/**
 * One {@link classifyLog} reading per failed step of each pipeline of `red`'s failed checks, or
 * `null` without `ci`, for a check without a Woodpecker pipeline link, or when a pipeline, a step's
 * id or a step's log is unread or a pipeline has no failed step. Never throws.
 */
async function readFailed(red: RedRead, ci: LiveRedDeps[`ci`]): Promise<Readings> {
  if (!ci) return null
  const urls = red.checks.length > 0 ? red.checks.map((check) => check.url) : [red.url]
  const refs = new Map<string, NonNullable<ReturnType<typeof pipelineRef>>>()
  for (const url of urls) {
    const ref = url ? pipelineRef(url) : null
    if (!ref) return null
    refs.set(`${ref.id}/${ref.number}`, ref)
  }
  try {
    const readings: LogReading[] = []
    for (const ref of refs.values()) {
      const pipeline = await ci.pipeline(ref)
      const steps = pipeline ? redSteps(pipeline) : []
      if (steps.length === 0) return null
      for (const { id } of steps) {
        const lines = id === undefined ? null : await ci.stepLog(ref, id)
        if (!lines) return null
        readings.push(classifyLog(lines))
      }
    }
    return readings
  } catch {
    return null
  }
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
const short = (oid: string) => oid.slice(0, 7)

/** What a red main's pipeline is called in text. */
const pipelineText = (red: RedRead) => red.url ?? NO_LINK

/** What text says when no check on main named a link. */
const NO_LINK = `no check named a link`

/** The title of the fix issue of `red`. */
export function fixTitle(red: RedRead): string {
  const what = red.failed.length > 0 ? red.failed.join(`, `) : `the checks`
  return `${FIX_TITLE} ${what} failed on main at ${short(red.commit)}`
}

/** Whether two lists name the same failures in the same order. */
const sameChecks = (a: readonly FailedCheck[], b: readonly FailedCheck[]) =>
  a.length === b.length &&
  a.every((x, i) => x.context === b[i].context && x.commit === b[i].commit && x.url === b[i].url)

/** The body of the fix issue of `red` in `repo`. */
export function fixBody(repo: string, red: RedRead): string {
  const failed = red.failed.length > 0 ? red.failed.join(`, `) : `none named`
  return `<!-- agent -->
## In short

The checks on main of ${repo} are red: ${pipelineText(red)}. While the newest finished commit of
main is red, the engine holds every merge in this repository except the pull request for this
issue.

## Why it matters

Each merge on a red main builds on a broken base, the breaking commit gets harder to find, and a
deploy from this main ships the failure.

## What I suggest

Read the failed steps' logs, fix the cause in a pull request for this issue, and merge it. A fix
for a nightly check is proved only by the next nightly run, so that pull request says \`Refs\`, not
\`Closes\`. If a failed check no longer exists, close this issue.

## Done when

- [ ] Each failed check passes on that commit or a newer one of main; the engine then closes this
  issue.

<details><summary>Evidence</summary>

- Pipeline: ${pipelineText(red)}
- First red commit: ${red.firstRed}
- Newest red commit: ${red.commit}
- Failed checks: ${failed}

</details>
`
}

/** The comment telling the fix issue of `repo` that the checks `added` now fail too. */
function newFailuresBody(repo: string, added: readonly FailedCheck[]): string {
  const list = added.map(({ context, commit, url }) =>
    `- ${context} at ${short(commit)}: ${url ?? NO_LINK}`
  ).join(`\n`)
  return `<!-- agent -->
These checks now also fail on main of ${repo}:

${list}

This issue covers them too. While the newest finished commit of main is red, the pull request for
this issue is the only one that can merge, so fix them in a pull request for this issue.`
}

/** What {@link fileFix} did: the fix issue, `null` for a fixing PR, and its log line. */
interface Filed {
  issue: string | null
  line: string
}

/**
 * The fix issue of `red`: an open `Red main:` issue the owner opened is adopted; else the owner's
 * `Red main:` issue closed in the last 24 hours that names the same pipeline ({@link coveringIssue})
 * is the row's issue and nothing is filed. That closed issue is looked for first by number among
 * the fix issues of recent streaks ({@link RedStore.recentIssues}), then in GitHub's closed search.
 * Else, with failing `tests`, the owner's newest open issue naming them all is adopted, and the owner's PR naming them
 * all merged in the last 24 hours as a commit newer than the red one files nothing; else one is
 * filed. A failed initial list files. After a cut list the failing test is searched; a search that
 * fails or finds no issue naming them all goes on as a miss, so it never holds filing back.
 * `failingTests` reads the logs, so it is called only when no issue was found first.
 */
async function fileFix(
  repo: string,
  red: RedRead,
  failingTests: () => Promise<string[]>,
  deps: LiveRedDeps,
  log: (line: string) => void,
): Promise<Filed> {
  const { github } = deps
  const owner = install().owner
  const open = await github.openIssueByTitle(repo, FIX_TITLE, owner)
  if (open) return { issue: open, line: `adopted fix issue ${open} for main of ${repo}` }
  const recent = await deps.store.recentIssues(repo).catch((error) => {
    log(`recent fix issues of ${repo} not read: ${messageOf(error)}`)
    return []
  })
  let covering: Texted | null = null
  for (const ref of recent) {
    const found = await github.issueText(ref).catch((error) => {
      log(`fix issue ${ref} not read: ${messageOf(error)}`)
      return null
    })
    covering = found && coveringIssue(red, [found], owner, deps.now())
    if (covering) break
  }
  if (!covering) {
    const closed = await github.closedIssueTexts(repo, FIX_TITLE, owner).catch((error) => {
      log(`closed fix issues of ${repo} not read: ${messageOf(error)}`)
      return []
    })
    covering = coveringIssue(red, closed, owner, deps.now())
  }
  if (covering) {
    const issue = `${repo}#${covering.number}`
    const at = new Date(Date.parse(covering.closedAt!)).toISOString()
    return {
      issue,
      line: `fix issue ${issue}, closed ${at}, already covers ${pipelineText(red)} of main of ` +
        `${repo}; nothing filed`,
    }
  }
  const tests = await failingTests()
  if (tests.length > 0) {
    const issues = await github.openIssueTexts(repo).catch((error) => {
      log(`open issues of ${repo} not read, filing: ${messageOf(error)}`)
      return null
    })
    let named = issues && namingIssue(tests, issues, owner)
    if (!named && issues && issues.length > 100) {
      // Any matching issue must name the first test. Search only after a cut list misses.
      const hits = await github.openIssueTexts(repo, tests[0]).catch((error) => {
        log(`open issues of ${repo} not searched, filing: ${messageOf(error)}`)
        return []
      })
      named = namingIssue(tests, hits, owner)
      if (!named && hits.length > 100) {
        log(
          `over 100 issues of ${repo} match the failing test search, none of those read names ` +
            `every failing test, filing`,
        )
      }
    }
    if (named) {
      const issue = `${repo}#${named.number}`
      return {
        issue,
        line: `adopted fix issue ${issue} naming the failing tests of main of ${repo}`,
      }
    }
    const pulls = issues && await github.mergedPullTexts(repo).catch((error) => {
      log(`merged PRs of ${repo} not read, filing: ${messageOf(error)}`)
      return null
    })
    const pull = pulls && namingPull(tests, pulls, owner, deps.now(), red.newer)
    if (pull) {
      const merged = new Date(Date.parse(pull.mergedAt!)).toISOString()
      return {
        issue: null,
        line: `no fix issue for main of ${repo}: ${repo}#${pull.number}, merged ${merged}, ` +
          `names the failing tests; read again next pass`,
      }
    }
  }
  const issue = await github.createIssue(repo, fixTitle(red), fixBody(repo, red), FIX_LABELS)
  return { issue, line: `filed fix issue ${issue} for main of ${repo}` }
}

/** Reads, decides and acts on one repository. A failure throws, for {@link liveRedMains}. */
async function settle(repo: string, deps: LiveRedDeps): Promise<void> {
  const log = (line: string) => deps.log(`${SOURCE}: ${line}`)
  const main: MainRead = await deps.github.mainCommits(repo).then(
    (commits) => ({ commits }),
    (error) => ({ error: messageOf(error) }),
  )
  const row = await deps.store.read(repo)
  const call = readMain(main, row?.failed)
  if (call.kind === `unknown`) return log(`main of ${repo} not checked: ${call.why}`)
  const fix: FixState = row?.issue
    ? await deps.github.issueState(row.issue).catch((error) => {
      log(`state of ${row.issue} not read: ${messageOf(error)}`)
      return `unknown` as const
    })
    : `none`
  const plan = livePlan(call, row, fix)
  if (plan.act === LiveAct.Nothing) return
  if (plan.act === LiveAct.Clear && call.kind === `green`) {
    const at = `${short(call.commit)} (${call.url ?? NO_LINK})`
    if (plan.close && row?.issue) {
      const body = `<!-- agent -->\nMain's failed checks passed at ${at}; closing.`
      try {
        // Only an issue the engine filed, or adopted by this title, is its to close.
        const { title } = await deps.github.issueText(row.issue)
        if (title.startsWith(FIX_TITLE)) {
          await deps.github.closeIssue(row.issue, body)
          log(`closed ${row.issue}`)
        } else {
          log(`${row.issue} left open: its title does not start with "${FIX_TITLE}"`)
        }
      } catch (error) {
        return log(`closing ${row.issue} failed, its row kept to retry: ${messageOf(error)}`)
      }
    }
    await deps.store.remove(repo)
    log(`main of ${repo}: its failed checks passed at ${at}; the red streak ended`)
    return
  }
  if (call.kind !== `red`) return
  if (plan.act === LiveAct.Clear) {
    await deps.store.remove(repo)
    return log(
      `main of ${repo}: no commit read has its failed checks ${call.red.failed.join(`, `)} and ` +
        `${row?.issue} is closed or gone; row deleted`,
    )
  }
  const { red } = call
  if (row && !sameChecks(row.failed, red.checks)) {
    const known = new Set(row.failed.map((check) => check.context))
    // A row without remembered checks is from before they were kept: nothing in it is new.
    const added = known.size > 0 ? red.checks.filter((check) => !known.has(check.context)) : []
    if (added.length === 0 || (fix !== `open` && fix !== `unknown`)) {
      await deps.store.setFailed(repo, red.checks)
    } else if (fix === `open`) {
      const issue = row.issue!
      const names = added.map((check) => check.context).join(`, `)
      try {
        // Told before it is remembered, so a failed comment is tried again.
        await deps.github.commentIssue(issue, newFailuresBody(repo, added))
        await deps.store.setFailed(repo, red.checks)
        log(`told ${issue} that ${names} now fail on main of ${repo} too`)
      } catch (error) {
        log(`${issue} not told that ${names} now fail, tried next pass: ${messageOf(error)}`)
      }
    }
  }
  let read: Promise<Readings> | undefined
  const readings = () => read ??= readFailed(red, deps.ci)
  if (plan.claim) {
    const limit = await deps.ciLimit().catch(() => 0)
    const backlog = limit > 0 ? await deps.ciPending().catch(() => null) : null
    const faults = backlog !== null && backlog > limit
      ? loadOnly(await readings(), backlog, limit)
      : null
    if (faults) {
      return log(
        `main of ${repo} red at ${short(red.commit)} only on load faults (${
          faults.join(`, `)
        }) with CI backlog ${backlog} over ${limit}; read again next pass`,
      )
    }
    await deps.store.claim({ repo, pipeline: red.pipeline, issue: null }, red.checks)
    log(`main of ${repo} is red at ${short(red.commit)} (${pipelineText(red)})`)
  }
  if (plan.file) {
    try {
      const tests = async () => failingTestsOf(await readings())
      const filed = await fileFix(repo, red, tests, deps, log)
      if (filed.issue) await deps.store.setIssue(repo, filed.issue)
      log(filed.line)
    } catch (error) {
      log(`fix issue for main of ${repo} not filed: ${messageOf(error)}`)
    }
  }
}

/**
 * The step for each live repository, one after another; nothing while the own pause is set, not
 * even a GitHub read. One repository's failure is a log line and never stops the next. Never
 * throws.
 */
export async function liveRedMains(deps: LiveRedDeps): Promise<void> {
  let repos: string[]
  try {
    if (await deps.paused()) return
    repos = await deps.repos()
  } catch (error) {
    return deps.log(`${SOURCE}: live projects not read: ${messageOf(error)}`)
  }
  for (const repo of repos) {
    await settle(repo, deps).catch((error) =>
      deps.log(`${SOURCE}: ${repo} failed: ${messageOf(error)}`)
    )
  }
}
