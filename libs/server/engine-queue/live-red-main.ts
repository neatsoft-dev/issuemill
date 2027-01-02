/**
 * The red main of a live project (docs/queue-main.md, "A red main of a live project"), ported
 * from the old engine's `src/red-main.ts`: once per dispatcher pass, before the tick, main of each
 * live project's repository is read from GitHub. A red one gets its row in `tick_red_mains` and one
 * fix issue per streak, and no push; a green one ends the streak and closes the fix issue the engine
 * filed. Each failed check is followed by name along main ({@link stillFailing}) and remembered in
 * the row, so a newer commit without that check never clears it.
 * Merge on green (`merge-green.ts`) reads main's commits itself and holds while the newest finished
 * one is red; the row names the fix issue whose PR may pass. {@link livePlan} decides, {@link liveRedMains} acts. Every step is safe to
 * repeat: the row is claimed first, and an open fix issue is adopted before one is filed. A red
 * main whose failing tests the owner's open issue or
 * just-merged PR names ({@link namingIssue}, {@link namingPull}) and one whose pipeline a fix issue
 * closed in the last 24 hours already names ({@link coveringIssue}) file no issue; that closed issue
 * is read by number from recent streaks first, then searched for. Outcomes are log lines; nothing
 * throws out of a pass.
 *
 * @module
 */
import { type } from "arktype"
import type postgres from "postgres"
import { issueHeader, originLabel } from "./issue-origin.ts"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { install } from "@server/engine-settings/install.ts"
import {
  type CiPipelines,
  classifyLog,
  DETERMINISTIC,
  type LogReading,
  MAX_TESTS,
  oomKilled,
  type PipelineRef,
  pipelineRef,
  redSteps,
  timedOut,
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
import {
  canceled,
  type CheckRule,
  deciding,
  MAIN_GREEN,
  type MainRead,
  plainLink,
  RedAct,
  type RedHeads,
  type Restarts,
  STOPPED,
  UNFINISHED,
} from "./merge-green.ts"
import { recoverLostMain } from "./lost-main.ts"
import { readOwnPause, readOwnProjects } from "./own-settings.ts"
import type { RedMain } from "./red-main.ts"
import { checkRules, liveProjects, redHeads } from "./store.ts"
import { pipelineUrl } from "./wakes.ts"

/** What starts every line this step logs. */
const SOURCE = `red-main`

/** New repairs name the default branch. Older repairs keep their original titles. */
export const FIX_TITLE = `Red default branch:`
const FIX_PREFIXES = [FIX_TITLE, `Red main:`]
const isFixTitle = (title: string) => FIX_PREFIXES.some((prefix) => title.startsWith(prefix))

/** The labels of a fix issue; a repository missing one gets it created first. */
export const FIX_LABELS = [`bug`, `p1-critical`, originLabel(`checks`)]

/** The context name prefix of a Woodpecker push pipeline's status. */
export const PUSH_CONTEXT = `ci/woodpecker/push/`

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
 * ({@link stillFailing}); else by {@link deciding} over every check, where merge on green holds
 * by those of pushed code only: the newest commit with a finished rollup decides, and a
 * canceled pipeline under a newer commit is passed over, in the red streak too. Unreadable, or
 * without a failed check no finished commit or a state neither green nor red, is `unknown`. Pure.
 */
export function readMain(main: MainRead, remembered: readonly FailedCheck[] = []): MainCall {
  if (`error` in main) {
    return { kind: `unknown`, why: `the default branch could not be read: ${main.error}` }
  }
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
  if (at === null) {
    return { kind: `unknown`, why: `no commit on the default branch has finished checks` }
  }
  const commit = commits[at]
  if (commit.state === MAIN_GREEN) {
    const url = pushUrl(commit.contexts.filter(({ state }) => state === MAIN_GREEN))
    return { kind: `green`, commit: commit.oid, url }
  }
  if (!RED.includes(commit.state!)) {
    return {
      kind: `unknown`,
      why: `the default branch reports ${commit.state} at ${commit.oid.slice(0, 7)}`,
    }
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
    claim: row === null || row.live === false,
    file: fix === `none` || fix === `closed` || fix === `gone`,
  }
}

/** The most failing tests compared with issues and PRs; more files a fix issue. */
export const MAX_FIX_TESTS = 10

/** How long a merged PR naming every failing test holds the filer back. */
export const FIXED_WITHIN_MS = 24 * 60 * 60 * 1000

/** One log reading per failed step of a red main's pipeline, or `null` when any was not read. */
export type Readings = LogReading[] | null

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

/** The exact evidence line recording one failed check, its commit and its link. */
const checkEvidenceLine = ({ context, commit, url }: FailedCheck) =>
  `- Check: ${context} at ${commit}: ${url ?? NO_LINK}`

/** Whether `commits` has a newer commit than `check.commit` where `check.context` is unfinished. */
function hasPendingReplacement(check: FailedCheck, commits: readonly MainCommit[]): boolean {
  const at = commits.findIndex(({ oid }) => oid === check.commit)
  const newer = at === -1 ? commits : commits.slice(0, at)
  return newer.some(({ contexts }) =>
    contexts.some((c) => c.context === check.context && UNFINISHED.includes(c.state))
  )
}

/**
 * The newest of `closed` that already covers `red`: the owner's, matching {@link isFixTitle}, closed
 * in the last 24 hours, and either:
 * - with a whole body line naming the same pipeline (`- Pipeline: <url>`), or when `red` has no link
 *   the same newest red commit, plus every remaining check's exact `- Check:` line when the issue
 *   records `- Check:` lines and `red.checks` is non-empty; or
 * - with `red.checks` non-empty, every remaining check having a link, matching its exact
 *   `- Check:` line in the body, and having an unfinished replacement on a newer commit in
 *   `commits`.
 * Lines are compared whole, so one address never matches another it prefixes. Pure; a body is
 * untrusted text.
 */
export function coveringIssue(
  red: RedRead,
  closed: readonly Texted[],
  owner: string,
  now: number,
  commits: readonly MainCommit[] = [],
): Texted | null {
  const pipelineLine = red.url ? `- Pipeline: ${red.url}` : `- Newest red commit: ${red.commit}`
  return closed
    .filter((issue) => {
      if (
        issue.author !== owner || !isFixTitle(issue.title) || issue.closedAt === null ||
        now - Date.parse(issue.closedAt) > FIXED_WITHIN_MS
      ) {
        return false
      }
      const lines = new Set(issue.body.split(`\n`).map((text) => text.trim()))
      const hasCheckLines = [...lines].some((text) => text.startsWith(`- Check: `))
      const samePipeline = lines.has(pipelineLine) &&
        (!hasCheckLines || red.checks.length === 0 ||
          red.checks.every((check) => lines.has(checkEvidenceLine(check))))
      const pendingReplacement = red.checks.length > 0 &&
        red.checks.every((check) =>
          check.url !== null && lines.has(checkEvidenceLine(check)) &&
          hasPendingReplacement(check, commits)
        )
      return samePipeline || pendingReplacement
    })
    .sort((a, b) => b.number - a.number)[0] ?? null
}

/** The engine's own red mains, in `tick_red_mains`. */
export interface RedStore {
  read(repo: string): Promise<LiveRow | null>
  /** Inserts or takes over a shadow streak with its failed checks. Live claims are idempotent. */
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
      SELECT repo, pipeline, issue, failed, live FROM tick_red_mains WHERE repo = ${repo}`
    return row ? { ...row, failed: Failed.array().assert(row.failed) } : null
  },
  async claim({ repo, pipeline, issue }, failed = []) {
    await sql.begin(async (tx) => {
      const result = await tx`
        INSERT INTO tick_red_mains (repo, pipeline, issue, failed, live)
        VALUES (${repo}, ${pipeline}, ${issue}, ${tx.json([...failed])}, TRUE)
        ON CONFLICT (repo) DO UPDATE SET live = TRUE, failed = excluded.failed
        WHERE NOT tick_red_mains.live`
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

/** How long a restarted push build on main waits before filing a fix issue: 60 minutes. */
export const MAIN_RESTART_DEADLINE_MS = 60 * 60 * 1000

/** What the step needs from the machine. */
export interface LiveRedDeps {
  github: Pick<
    GitHub,
    | `mainCommits`
    | `redeliverMain`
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
  /** The failed pipeline's reads and restart; `null` reads no log, so every red main files. */
  ci: Pick<CiPipelines, `pipeline` | `stepLog` | `hasPush` | `restart`> | null
  /** Which commits had their lost push resent or their failed push build restarted. */
  redHeads: Pick<RedHeads, `has` | `claim` | `advance` | `restartRecord` | `recordEnd`>
  /** Each project's check rule, including `restartMain` and `required`. */
  checkRules(): Promise<Map<string, CheckRule>>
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
 * The deps on this host's Postgres, through `github`. Without `ci` no log is read, so
 * every red main files.
 */
export function hostLiveRedDeps(
  sql: postgres.Sql,
  github: LiveRedDeps[`github`],
  log: (line: string) => void,
  ci: LiveRedDeps[`ci`] = null,
): LiveRedDeps {
  return {
    github,
    store: sqlRedStore(sql),
    redHeads: redHeads(sql, () => new Date()),
    checkRules: () => checkRules(sql),
    paused: () => readOwnPause(sql),
    repos: () => liveRepos(sql),
    ci,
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
  return `${FIX_TITLE} ${what} failed at ${short(red.commit)}`
}

/** Whether two lists name the same failures in the same order. */
const sameChecks = (a: readonly FailedCheck[], b: readonly FailedCheck[]) =>
  a.length === b.length &&
  a.every((x, i) => x.context === b[i].context && x.commit === b[i].commit && x.url === b[i].url)

/** The body of the fix issue of `red` in `repo`. */
export function fixBody(repo: string, red: RedRead): string {
  const failed = red.failed.length > 0 ? red.failed.join(`, `) : `none named`
  const checkLines = red.checks.length > 0
    ? `\n` + red.checks.map(checkEvidenceLine).join(`\n`)
    : ``
  return `${issueHeader(`checks`)}
## In short

Checks failed on the default branch of ${repo}. See ${pipelineText(red)}.
Only a red check of a push holds other pull requests; this issue's one can still merge.

## Why it matters

Each merge makes the breaking commit harder to find. Deploying the default branch would ship
the failure.

## What I suggest

Read the failed steps' logs, fix the cause in a pull request for this issue, and merge it. A pull
request that repairs the default branch for another issue adds \`Refs\` naming this issue so it can
merge. A fix for a nightly check is proved only by the next nightly run, so that pull request says
\`Refs\`, not \`Closes\`. If a failed check no longer exists, close this issue.

## Done when

- [ ] Each failed check passes on that commit or a newer commit on the default branch.
  The engine then closes this issue.

<details><summary>Evidence</summary>

- Pipeline: ${pipelineText(red)}
- First red commit: ${red.firstRed}
- Newest red commit: ${red.commit}
- Failed checks: ${failed}${checkLines}

</details>
`
}

/** The comment telling the fix issue of `repo` that the checks `added` now fail too. */
function newFailuresBody(repo: string, added: readonly FailedCheck[]): string {
  const list = added.map(({ context, commit, url }) =>
    `- ${context} at ${short(commit)}: ${url ?? NO_LINK}`
  ).join(`\n`)
  return `<!-- agent -->
These checks now also fail on the default branch of ${repo}:

${list}

Fix these checks in the pull request for this issue; a pull request that repairs the default
branch for another issue adds \`Refs\` naming this issue so it can merge. Only a red check of a push
holds the other pull requests.`
}

/** What {@link fileFix} did: the fix issue, `null` for a fixing PR, and its log line. */
interface Filed {
  issue: string | null
  line: string
}

const WOODPECKER_PREFIXES = [`ci/woodpecker/pr/`, `ci/woodpecker/push/`]

/** Workflow names extracted from a project's `required_checks`. */
function allowedWorkflows(required: readonly string[]): Set<string> {
  const names = new Set<string>()
  for (const check of required) {
    const prefix = WOODPECKER_PREFIXES.find((p) => check.startsWith(p))
    if (prefix) names.add(check.slice(prefix.length))
  }
  return names
}

/**
 * Distinct Woodpecker push pipelines from `red`'s failed checks, or `null` if any check is not a
 * push check or has no Woodpecker pipeline URL.
 */
function pushPipelineRefs(red: RedRead): Map<string, PipelineRef> | null {
  const refs = new Map<string, PipelineRef>()
  if (red.checks.length > 0) {
    for (const check of red.checks) {
      if (!check.context.startsWith(PUSH_CONTEXT)) return null
      const ref = check.url ? pipelineRef(check.url) : null
      if (!ref) return null
      refs.set(`${ref.id}/${ref.number}`, ref)
    }
    return refs
  }
  if (red.failed.length === 0 || !red.failed.every((name) => name.startsWith(PUSH_CONTEXT))) {
    return null
  }
  const ref = red.url ? pipelineRef(red.url) : null
  if (!ref) return null
  refs.set(`${ref.id}/${ref.number}`, ref)
  return refs
}

/** Whether a step's log reading is safe to restart on the default branch. */
function isMainSafeReading(reading: LogReading): boolean {
  switch (reading.fault) {
    case `network`:
    case `registry`:
    case `lighthouse`:
      return true
    case `timeout`:
      return !reading.specs?.length
    case `load`:
      return !reading.hung?.length
    default:
      return false
  }
}

/**
 * Restarts a failed Woodpecker push build on main once per commit when the project opts in with
 * `restartMain`, every workflow is in `required_checks`, and every failed step is an OOM kill or a
 * main-safe passing fault. Returns `handled: true` when waiting for a rerun or after starting one.
 */
async function maybeRestartMain(
  repo: string,
  red: RedRead,
  deps: LiveRedDeps,
  log: (line: string) => void,
): Promise<{ handled: boolean; readings?: Readings }> {
  const key = `${repo}#main`
  const currentRefs = pushPipelineRefs(red)
  const record = await deps.redHeads.restartRecord(key, red.commit)
  if (record) {
    const restarts = record.restarts ?? {}
    const failedAgain = record.ended ||
      Object.values(restarts).some((state) => state === `refused`) ||
      currentRefs === null ||
      [...currentRefs.keys()].some((k) => !(k in restarts))
    if (failedAgain) {
      if (!record.ended) await deps.redHeads.recordEnd(key, red.commit, false)
      log(`restart of ${short(red.commit)} on ${repo} did not clear the failure; filing`)
      return { handled: false }
    }
    if (deps.now() - record.at.getTime() < MAIN_RESTART_DEADLINE_MS) {
      log(`waiting for restarted push build at ${short(red.commit)} on ${repo}`)
      return { handled: true }
    }
    await deps.redHeads.recordEnd(key, red.commit, false)
    log(`restarted push build at ${short(red.commit)} on ${repo} passed its deadline; filing`)
    return { handled: false }
  }
  if (!deps.ci || !currentRefs) return { handled: false }
  const rules = await deps.checkRules()
  const rule = rules.get(repo.split(`/`)[1])
  if (!rule?.restartMain) return { handled: false }
  const allowed = allowedWorkflows(rule.required)
  if (allowed.size === 0) return { handled: false }

  const collected: LogReading[] = []
  let eligible = true
  let allRead = true
  try {
    for (const ref of currentRefs.values()) {
      const pipeline = await deps.ci.pipeline(ref)
      if (!pipeline || timedOut(pipeline)) return { handled: false }
      if (pipeline.commit && pipeline.commit !== red.commit) return { handled: false }
      if ([`pending`, `running`, `success`].includes(pipeline.status)) return { handled: true }
      const workflows = pipeline.workflows ?? []
      if (workflows.length === 0 || !workflows.every((w) => allowed.has(w.name))) {
        return { handled: false }
      }
      const steps = redSteps(pipeline)
      if (steps.length === 0) return { handled: false }
      const others = steps.filter((step) => !oomKilled(step))
      if (others.length > 0 && others.every((step) => DETERMINISTIC.test(step.name))) {
        return { handled: false }
      }
      for (const step of others) {
        const lines = step.id === undefined ? null : await deps.ci.stepLog(ref, step.id)
        if (!lines) return { handled: false }
        const reading = classifyLog(lines)
        collected.push(reading)
        if (!isMainSafeReading(reading)) eligible = false
      }
      if (others.length !== steps.length) allRead = false
    }
  } catch {
    return { handled: false }
  }
  if (!eligible) return { handled: false, ...(allRead ? { readings: collected } : {}) }

  const batch: Restarts = {}
  for (const k of currentRefs.keys()) batch[k] = `pending`
  const claimed = await deps.redHeads.claim(key, red.commit, RedAct.Restarted, key, batch)
  if (!claimed) return { handled: true }
  for (const [k, ref] of currentRefs) {
    if (!await deps.redHeads.advance(key, red.commit, k, `sending`)) return { handled: true }
    const ok = await deps.ci.restart(ref).catch(() => null)
    if (ok === null) {
      log(
        `restart outcome unknown for ${k} at ${short(red.commit)} on ${repo}; ` +
          `waiting until deadline`,
      )
      return { handled: true }
    }
    if (ok === false) {
      await deps.redHeads.advance(key, red.commit, k, `refused`)
      await deps.redHeads.recordEnd(key, red.commit, false)
      log(`Woodpecker refused restart of ${k} at ${short(red.commit)} on ${repo}; filing`)
      return { handled: false, ...(allRead ? { readings: collected } : {}) }
    }
    await deps.redHeads.advance(key, red.commit, k, `sent`)
  }
  log(`restarted ${[...currentRefs.keys()].join(`, `)} at ${short(red.commit)} on ${repo}`)
  return { handled: true }
}

/** An open fix issue or a closed fix issue from the last 24 hours that already covers `red`. */
async function existingFix(
  repo: string,
  red: RedRead,
  commits: readonly MainCommit[],
  deps: LiveRedDeps,
  log: (line: string) => void,
): Promise<Filed | null> {
  const { github } = deps
  const owner = install().owner
  for (const prefix of FIX_PREFIXES) {
    const open = await github.openIssueByTitle(repo, prefix, owner)
    if (open) {
      return { issue: open, line: `adopted fix issue ${open} for the default branch of ${repo}` }
    }
  }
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
    covering = found && coveringIssue(red, [found], owner, deps.now(), commits)
    if (covering) break
  }
  if (!covering) {
    const closed: Texted[] = []
    for (const prefix of FIX_PREFIXES) {
      try {
        closed.push(...await github.closedIssueTexts(repo, prefix, owner))
      } catch (error) {
        log(`closed fix issues of ${repo} not read: ${messageOf(error)}`)
      }
    }
    covering = coveringIssue(red, closed, owner, deps.now(), commits)
  }
  if (covering) {
    const issue = `${repo}#${covering.number}`
    const at = new Date(Date.parse(covering.closedAt!)).toISOString()
    return {
      issue,
      line: `fix issue ${issue}, closed ${at}, already covers ${pipelineText(red)} ` +
        `on the default branch of ${repo}; nothing filed`,
    }
  }
  return null
}

/**
 * The fix issue of `red`: an open fix issue the owner opened is adopted; else the owner's
 * fix issue closed in the last 24 hours that names the same pipeline ({@link coveringIssue})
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
  found?: Filed | null,
): Promise<Filed> {
  const { github } = deps
  const owner = install().owner
  const existing = found === undefined ? await existingFix(repo, red, [], deps, log) : found
  if (existing) return existing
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
        line:
          `adopted fix issue ${issue} naming the failing tests on the default branch of ${repo}`,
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
        line:
          `no fix issue for the default branch of ${repo}: ${repo}#${pull.number}, merged ${merged}, ` +
          `names the failing tests; read again next pass`,
      }
    }
  }
  const issue = await github.createIssue(repo, fixTitle(red), fixBody(repo, red), FIX_LABELS)
  return { issue, line: `filed fix issue ${issue} for the default branch of ${repo}` }
}

/** Reads, decides and acts on one repository. A failure throws, for {@link liveRedMains}. */
async function settle(repo: string, deps: LiveRedDeps): Promise<void> {
  const log = (line: string) => deps.log(`${SOURCE}: ${line}`)
  const main: MainRead = await deps.github.mainCommits(repo).then(
    (commits) => ({ commits }),
    (error) => ({ error: messageOf(error) }),
  )
  if (`commits` in main) {
    await recoverLostMain(repo, main.commits, { ...deps, log }).catch((error) =>
      log(`the build on the default branch of ${repo} not checked: ${messageOf(error)}`)
    )
  }
  const row = await deps.store.read(repo)
  const call = readMain(main, row?.failed)
  if (call.kind === `unknown`) return log(`the default branch of ${repo} not checked: ${call.why}`)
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
      const body =
        `<!-- agent -->\nThe failed checks passed on the default branch at ${at}. Closing.`
      try {
        // Only an issue the engine filed, or adopted by this title, is its to close.
        const { title } = await deps.github.issueText(row.issue)
        if (isFixTitle(title)) {
          await deps.github.closeIssue(row.issue, body)
          log(`closed ${row.issue}`)
        } else {
          log(`${row.issue} left open: its title does not match a fix issue`)
        }
      } catch (error) {
        return log(`closing ${row.issue} failed, its row kept to retry: ${messageOf(error)}`)
      }
    }
    await deps.store.remove(repo)
    await deps.redHeads.recordEnd(`${repo}#main`, call.commit, true).catch((error) =>
      log(`restart end for ${repo} not recorded: ${messageOf(error)}`)
    )
    log(`the default branch of ${repo}: its failed checks passed at ${at}; the red streak ended`)
    return
  }
  if (call.kind !== `red`) return
  if (plan.act === LiveAct.Clear) {
    await deps.store.remove(repo)
    return log(
      `the default branch of ${repo}: no commit read has its failed checks ${
        call.red.failed.join(`, `)
      } and ` +
        `${row?.issue} is closed or gone; row deleted`,
    )
  }
  const { red } = call
  if (row && !plan.claim && !sameChecks(row.failed, red.checks)) {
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
        log(`told ${issue} that ${names} now fail on the default branch of ${repo} too`)
      } catch (error) {
        log(`${issue} not told that ${names} now fail, tried next pass: ${messageOf(error)}`)
      }
    }
  }
  let read: Promise<Readings> | undefined
  const readings = () => read ??= readFailed(red, deps.ci)
  if (plan.claim) {
    await deps.store.claim({ repo, pipeline: red.pipeline, issue: null }, red.checks)
    log(`the default branch of ${repo} is red at ${short(red.commit)} (${pipelineText(red)})`)
  }
  if (plan.file) {
    try {
      const existing = await existingFix(
        repo,
        red,
        `commits` in main ? main.commits : [],
        deps,
        log,
      )
      if (existing) {
        if (existing.issue) await deps.store.setIssue(repo, existing.issue)
        log(existing.line)
        return
      }
      const restart = await maybeRestartMain(repo, red, deps, log)
      if (restart.handled) return
      const tests = async () => failingTestsOf(restart.readings ?? await readings())
      const filed = await fileFix(repo, red, tests, deps, log, existing)
      if (filed.issue) await deps.store.setIssue(repo, filed.issue)
      log(filed.line)
    } catch (error) {
      log(`fix issue for the default branch of ${repo} not filed: ${messageOf(error)}`)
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
