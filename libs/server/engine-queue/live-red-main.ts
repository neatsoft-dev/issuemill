/**
 * The red main of a live project (docs/engine-queue.md, "A red main of a live project"), ported
 * from the old engine's `src/red-main.ts`: once per dispatcher pass, before the tick, main of each
 * live project's repository is read from GitHub. A red one gets its row in `tick_red_mains` and one
 * fix issue per streak, and no push; a green one ends the streak and closes its fix issue.
 * Merge on green holds every PR of a repository with a row, except the fix issue's
 * (`merge-green.ts`). {@link livePlan} decides, {@link liveRedMains} acts. Every step is safe to
 * repeat: the row is claimed first, and an open fix issue is adopted before one is filed. A red
 * main only on CI load ({@link loadOnly}), one whose failing tests the owner's open issue or
 * just-merged PR names ({@link namingIssue}, {@link namingPull}), and one whose pipeline a fix issue
 * closed in the last 24 hours already names ({@link coveringIssue}) file no issue; that closed issue
 * is read by number from recent streaks first, then searched for. Outcomes are log lines; nothing
 * throws out of a pass.
 *
 * @module
 */
import type postgres from "postgres"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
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

/** The red main the deciding commit shows. */
export interface RedRead {
  /** The deciding commit. */
  commit: string
  /** The oldest commit of the red run the deciding commit ends, newest first. */
  firstRed: string
  /**
   * The commits of main newer than the deciding one, newest first. The red pipeline ran with every
   * older commit in, so only a merge among these can be its fix.
   */
  newer: string[]
  /** The failed Woodpecker push pipeline's number on the installation's server, else 0. */
  pipeline: number
  /** The failed check's address: the Woodpecker push pipeline's first, or `null`. */
  url: string | null
  /** The names of the failed checks. */
  failed: string[]
}

/** What main of a repository says. */
export type MainCall =
  | { kind: `green`; commit: string; url: string | null }
  | { kind: `red`; red: RedRead }
  | { kind: `unknown`; why: string }

/**
 * The address of the check of `commit` that `pick` keeps: a Woodpecker push pipeline's on the
 * installation's server (`ENGINE_WOODPECKER_URL`) first, as the old engine read it, else the first other check's with a plain link
 * (GitHub Actions, CircleCI, another Woodpecker); `null` when none has one.
 */
function pushUrl(commit: MainCommit, pick: (state: string) => boolean): string | null {
  const picked = commit.contexts.filter(({ state }) => pick(state))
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

/**
 * What `main` says, by the rule merge on green holds by ({@link deciding}): the newest commit with
 * a finished rollup decides, and a canceled pipeline under a newer commit is passed over, in the
 * red streak too; so is a red commit whose failed checks passed on a newer one (`deciding` only,
 * not the streak). Unreadable, no finished commit, or a state neither green nor red is `unknown`.
 * Pure.
 */
export function readMain(main: MainRead): MainCall {
  if (`error` in main) return { kind: `unknown`, why: `main could not be read: ${main.error}` }
  const { commits } = main
  const at = deciding(commits)
  if (at === null) return { kind: `unknown`, why: `no commit of main has finished checks` }
  const commit = commits[at]
  if (commit.state === MAIN_GREEN) {
    return { kind: `green`, commit: commit.oid, url: pushUrl(commit, (s) => s === MAIN_GREEN) }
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
  const url = pushUrl(commit, (s) => RED_CHECK.includes(s))
  const failed = commit.contexts.filter(({ state }) => RED_CHECK.includes(state))
    .map((c) => c.context)
  const woodpecker = url ? pipelineUrl().exec(url) : null
  const pipeline = woodpecker ? Number(woodpecker[2]) : 0
  const newer = commits.slice(0, at).map((c) => c.oid)
  return { kind: `red`, red: { commit: commit.oid, firstRed, newer, pipeline, url, failed } }
}

/** The state of a row's fix issue: GitHub's, `none` without one, `unknown` when unread. */
export type FixState = IssueState | `none` | `unknown`

/** What {@link livePlan} tells the step to do about one repository. */
export enum LiveAct {
  Nothing = 1,
  /** Main is green after red: delete the row, and close the fix issue when `close`. */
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
 * gone. An unread fix issue files nothing this
 * pass. Pure.
 */
export function livePlan(call: MainCall, row: RedMain | null, fix: FixState): LivePlan {
  if (call.kind === `unknown`) return { act: LiveAct.Nothing }
  if (call.kind === `green`) {
    if (!row) return { act: LiveAct.Nothing }
    return { act: LiveAct.Clear, close: fix === `open` || fix === `unknown` }
  }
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
  read(repo: string): Promise<RedMain | null>
  /** Inserts `main`; a row already there stays as it is. */
  claim(main: RedMain): Promise<void>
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
    const [row] = await sql<RedMain[]>`
      SELECT repo, pipeline, issue FROM tick_red_mains WHERE repo = ${repo}`
    return row ? { ...row } : null
  },
  async claim({ repo, pipeline, issue }) {
    await sql.begin(async (tx) => {
      const result = await tx`
        INSERT INTO tick_red_mains (repo, pipeline, issue)
        VALUES (${repo}, ${pipeline}, ${issue}) ON CONFLICT (repo) DO NOTHING`
      if (result.count > 0) {
        await tx`
          INSERT INTO red_main_streaks (repo, pipeline, issue)
          VALUES (${repo}, ${pipeline}, ${issue}) ON CONFLICT DO NOTHING`
      }
      await announceEngineChange(tx, result.count)
    })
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
 * One {@link classifyLog} reading per failed step of `red`'s Woodpecker push pipeline, or `null`
 * without `ci`, for another CI, or when the pipeline, a step's id or a step's log is unread or no
 * step failed. Never throws.
 */
async function readFailed(red: RedRead, ci: LiveRedDeps[`ci`]): Promise<Readings> {
  const ref = ci && red.url ? pipelineRef(red.url) : null
  if (!ci || !ref) return null
  try {
    const pipeline = await ci.pipeline(ref)
    const steps = pipeline ? redSteps(pipeline) : []
    if (steps.length === 0) return null
    const readings: LogReading[] = []
    for (const { id } of steps) {
      const lines = id === undefined ? null : await ci.stepLog(ref, id)
      if (!lines) return null
      readings.push(classifyLog(lines))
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

/** The body of the fix issue of `red` in `repo`. */
export function fixBody(repo: string, red: RedRead): string {
  const failed = red.failed.length > 0 ? red.failed.join(`, `) : `none named`
  return `<!-- agent -->
## In short

The checks on main of ${repo} are red: ${pipelineText(red)}. The engine holds every merge in
this repository, except the pull request for this issue, until main is green again.

## Why it matters

Each merge on a red main builds on a broken base, the breaking commit gets harder to find, and a
deploy from this main ships the failure.

## What I suggest

Read the failed steps' logs, fix the cause in a pull request for this issue, and merge it.

## Done when

- [ ] The newest finished checks on main are green; the engine then closes this issue.

<details><summary>Evidence</summary>

- Pipeline: ${pipelineText(red)}
- First red commit: ${red.firstRed}
- Newest red commit: ${red.commit}
- Failed checks: ${failed}

</details>
`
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
 */
async function fileFix(
  repo: string,
  red: RedRead,
  tests: readonly string[],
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
  const call = readMain(main)
  if (call.kind === `unknown`) return log(`main of ${repo} not checked: ${call.why}`)
  const row = await deps.store.read(repo)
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
      const body = `<!-- agent -->\nMain is green again at ${at}; closing.`
      try {
        await deps.github.closeIssue(row.issue, body)
        log(`closed ${row.issue}`)
      } catch (error) {
        return log(`closing ${row.issue} failed, its row kept to retry: ${messageOf(error)}`)
      }
    }
    await deps.store.remove(repo)
    log(`main of ${repo} is green again at ${at}; merges resume`)
    return
  }
  if (plan.act !== LiveAct.Red || call.kind !== `red`) return
  const { red } = call
  const readings = plan.claim || plan.file ? await readFailed(red, deps.ci) : null
  if (plan.claim) {
    const limit = await deps.ciLimit().catch(() => 0)
    const backlog = limit > 0 ? await deps.ciPending().catch(() => null) : null
    const faults = loadOnly(readings, backlog, limit)
    if (faults) {
      return log(
        `main of ${repo} red at ${short(red.commit)} only on load faults (${
          faults.join(`, `)
        }) with CI backlog ${backlog} over ${limit}; read again next pass`,
      )
    }
    await deps.store.claim({ repo, pipeline: red.pipeline, issue: null })
    log(`main of ${repo} is red at ${short(red.commit)} (${pipelineText(red)}); merges held`)
  }
  if (plan.file) {
    try {
      const filed = await fileFix(repo, red, failingTestsOf(readings), deps, log)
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
