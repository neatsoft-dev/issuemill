/**
 * The red main of a live project (docs/engine-queue.md, "A red main of a live project"), ported
 * from the old engine's `src/red-main.ts`: once per dispatcher pass, before the tick, main of each
 * live project's repository is read from GitHub. A red one gets its row in `tick_red_mains`, one
 * fix issue and one urgent push per streak; a green one ends the streak and closes its fix issue.
 * Merge on green holds every PR of a repository with a row, except the fix issue's
 * (`merge-green.ts`). {@link livePlan} decides, {@link liveRedMains} acts. Every step is safe to
 * repeat: the row is claimed first, an open fix issue is adopted before one is filed, and the push
 * is recorded on the row. Outcomes are log lines; nothing throws out of a pass.
 *
 * @module
 */
import type postgres from "postgres"
import { install } from "@server/engine-settings/install.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
import { PushKind } from "@server/engine-pushes/push.ts"
import type { GitHub, IssueState, MainCommit } from "./github.ts"
import {
  canceled,
  deciding,
  MAIN_GREEN,
  type MainRead,
  RED,
  RED_CHECK,
  UNFINISHED,
} from "./merge-green.ts"
import { readOwnPause, readOwnProjects } from "./own-settings.ts"
import { type RedMain, redMainTitle } from "./red-main.ts"
import { liveProjects } from "./store.ts"
import { pipelineUrl } from "./wakes.ts"

/** What starts every line this step logs. */
const SOURCE = `red-main`

/** The title prefix of every fix issue, the old engine's: an open one is adopted. */
export const FIX_TITLE = `Red main:`

/** The labels of a fix issue; a repository missing one gets its issue without labels. */
export const FIX_LABELS = [`bug`, `p1-critical`]

/** The context name prefix of a Woodpecker push pipeline's status. */
const PUSH_CONTEXT = `ci/woodpecker/push/`

/** A row of `tick_red_mains` with whether its urgent push went out. */
export interface LiveRedRow extends RedMain {
  pushed: boolean
}

/** The red main the deciding commit shows. */
export interface RedRead {
  /** The deciding commit. */
  commit: string
  /** The oldest commit of the red run the deciding commit ends, newest first. */
  firstRed: string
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
 * A check's address from GitHub, only when it is a plain `https` link of at most 300 characters,
 * since it goes into an issue body a lead run reads; else `null`.
 */
const plainLink = (url: string | null): string | null =>
  url && url.length <= 300 && /^https:\/\/[\w.-]+(?::\d+)?\/[\w./%?=&+#~:@-]*$/.test(url)
    ? url
    : null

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
 * red streak too. Unreadable, no finished commit, or a state neither green nor red is `unknown`.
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
  return { kind: `red`, red: { commit: commit.oid, firstRed, pipeline, url, failed } }
}

/** The state of a row's fix issue: GitHub's, `none` without one, `unknown` when unread. */
export type FixState = IssueState | `none` | `unknown`

/** What {@link livePlan} tells the step to do about one repository. */
export enum LiveAct {
  Nothing = 1,
  /** Main is green after red: delete the row, and close the fix issue when `close`. */
  Clear,
  /** Main is red: claim a row, file or adopt a fix issue, push, each when its flag says so. */
  Red,
}

/** The decision on one repository. */
export type LivePlan =
  | { act: LiveAct.Nothing }
  | { act: LiveAct.Clear; close: boolean }
  | { act: LiveAct.Red; claim: boolean; file: boolean; push: boolean }

/**
 * What to do about a repository whose main says `call`, with its `row` and the state of the row's
 * fix issue. A green main with a row clears it and closes a fix issue not known to be closed; a
 * red one claims a missing row, files a fix issue when the row has none or its issue is closed or
 * gone, and pushes when the row's push has not gone out. An unread fix issue files nothing this
 * pass. Pure.
 */
export function livePlan(call: MainCall, row: LiveRedRow | null, fix: FixState): LivePlan {
  if (call.kind === `unknown`) return { act: LiveAct.Nothing }
  if (call.kind === `green`) {
    if (!row) return { act: LiveAct.Nothing }
    return { act: LiveAct.Clear, close: fix === `open` || fix === `unknown` }
  }
  return {
    act: LiveAct.Red,
    claim: row === null,
    file: fix === `none` || fix === `closed` || fix === `gone`,
    push: !row?.pushed,
  }
}

/** The engine's own red mains, in `tick_red_mains`. */
export interface RedStore {
  read(repo: string): Promise<LiveRedRow | null>
  /** Inserts `main` with its push not sent; a row already there stays as it is. */
  claim(main: RedMain): Promise<void>
  setIssue(repo: string, issue: string): Promise<void>
  markPushed(repo: string): Promise<void>
  remove(repo: string): Promise<void>
}

/** {@link RedStore} on Postgres. */
export const sqlRedStore = (sql: postgres.Sql): RedStore => ({
  async read(repo) {
    const [row] = await sql<LiveRedRow[]>`
      SELECT repo, pipeline, issue, pushed FROM tick_red_mains WHERE repo = ${repo}`
    return row ? { ...row } : null
  },
  async claim({ repo, pipeline, issue }) {
    await sql`
      INSERT INTO tick_red_mains (repo, pipeline, issue, pushed)
      VALUES (${repo}, ${pipeline}, ${issue}, false) ON CONFLICT (repo) DO NOTHING`
  },
  async setIssue(repo, issue) {
    await sql`UPDATE tick_red_mains SET issue = ${issue} WHERE repo = ${repo}`
  },
  async markPushed(repo) {
    await sql`UPDATE tick_red_mains SET pushed = true WHERE repo = ${repo}`
  },
  async remove(repo) {
    await sql`DELETE FROM tick_red_mains WHERE repo = ${repo}`
  },
})

/** What the step needs from the machine. */
export interface LiveRedDeps {
  github: Pick<
    GitHub,
    `mainCommits` | `issueState` | `openIssueByTitle` | `createIssue` | `closeIssue`
  >
  store: RedStore
  push: Pusher
  /** Why the own pause holds the engine, or `null`. */
  paused(): Promise<string | null>
  /** The repositories of the live projects, `owner/repo`. */
  repos(): Promise<string[]>
  log(line: string): void
}

/** The deps on this host's Postgres, through `github` and `push`. */
export function hostLiveRedDeps(
  sql: postgres.Sql,
  github: LiveRedDeps[`github`],
  push: Pusher,
  log: (line: string) => void,
): LiveRedDeps {
  return {
    github,
    store: sqlRedStore(sql),
    push,
    paused: () => readOwnPause(sql),
    async repos() {
      const live = await liveProjects(sql)
      return (await readOwnProjects(sql)).filter((p) => live.has(p.name)).map((p) => p.repo)
    },
    log,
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

/** The fix issue of `red`: an open one the owner opened is adopted, else one is filed. */
async function fileFix(repo: string, red: RedRead, github: LiveRedDeps[`github`]) {
  const open = await github.openIssueByTitle(repo, FIX_TITLE, install().owner)
  if (open) return { issue: open, adopted: true }
  const issue = await github.createIssue(repo, fixTitle(red), fixBody(repo, red), FIX_LABELS)
  return { issue, adopted: false }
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
  if (plan.claim) {
    await deps.store.claim({ repo, pipeline: red.pipeline, issue: null })
    log(`main of ${repo} is red at ${short(red.commit)} (${pipelineText(red)}); merges held`)
  }
  let issue = plan.file ? null : row?.issue ?? null
  if (plan.file) {
    try {
      const filed = await fileFix(repo, red, deps.github)
      await deps.store.setIssue(repo, filed.issue)
      issue = filed.issue
      log(`${filed.adopted ? `adopted` : `filed`} fix issue ${issue} for main of ${repo}`)
    } catch (error) {
      log(`fix issue for main of ${repo} not filed: ${messageOf(error)}`)
    }
  }
  if (!plan.push) return
  const body = `main of ${repo} is red at ${short(red.commit)}: ${pipelineText(red)}; ` +
    (issue ? `fix issue ${issue}` : `no fix issue yet`)
  const sent = await deps.push({ kind: PushKind.Urgent, title: redMainTitle(repo), body }, null)
  if (sent.sent) await deps.store.markPushed(repo)
  log(`push for main of ${repo} ${sent.sent ? `sent` : `not sent`}: ${sent.detail}`)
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
