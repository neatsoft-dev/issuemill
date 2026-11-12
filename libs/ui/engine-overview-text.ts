/**
 * The dashboard's words and number formats, kept as the old engine's dashboard wrote them, so the
 * two read the same during the handover. English only for now: Ringmaster has one operator, and
 * the dashboard joins the catalogs when it is translated.
 *
 * @module
 */
import type { BadgeColor } from "@spy4x/preact-ui/badge"
import { FAILED_STATUSES } from "@domain/engine"

const wholeUsd = new Intl.NumberFormat(`en-US`, {
  style: `currency`,
  currency: `USD`,
  maximumFractionDigits: 0,
})
const centsUsd = new Intl.NumberFormat(`en-US`, { style: `currency`, currency: `USD` })

/** Dollars, with cents below $10: "$4.20", "$142"; zero is "$0". */
export const usd = (value: number): string =>
  (value !== 0 && Math.abs(value) < 10 ? centsUsd : wholeUsd).format(value)

/** "1 hr, 12 min", "12 min", "45 sec": as `Intl.DurationFormat` writes them in English, short. */
export function duration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  if (total < 60) return `${total} sec`
  const minutes = Math.round(total / 60)
  const parts = [
    Math.floor(minutes / 60) ? `${Math.floor(minutes / 60)} hr` : null,
    minutes % 60 ? `${minutes % 60} min` : null,
  ]
  return parts.filter(Boolean).join(`, `)
}

const shareFormat = new Intl.NumberFormat(`en-US`, { style: `percent`, maximumFractionDigits: 0 })

/** A share of 1 as a whole percent: "25%". */
export const percent = (share: number): string => shareFormat.format(share)

const countFormat = new Intl.NumberFormat(`en-US`)

/** A count with thousands separators: "12,400". */
export const count = (value: number): string => countFormat.format(value)

/** "1 item", "3 items". */
export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`

/** `owner/repo#12` as "#12". */
export const issueNumber = (issue: string): string => `#${issue.split(`#`)[1] ?? issue}`

const MODE_NAMES: Record<number, string> = {
  1: `Read run`,
  2: `Write run`,
  3: `Lead run`,
  4: `Planning run`,
}

/** "Run on #132", or for a run with no issue "Lead run, <when>". */
export function runName(
  run: { issue: string | null; mode?: number },
  when: string,
): string {
  return run.issue
    ? `Run on ${issueNumber(run.issue)}`
    : `${MODE_NAMES[run.mode ?? 3] ?? `Agent run`}, ${when}`
}

/** "Run on #12, <when>": the start time tells two runs of one issue apart. */
export function runNameAt(run: { issue: string | null; mode?: number }, when: string): string {
  return run.issue ? `${runName(run, when)}, ${when}` : runName(run, when)
}

/** A status as a badge, and the line that says what it means. */
export interface StatusLabel {
  text: string
  color: BadgeColor
  title?: string
}

const RUN_STATUS: Record<string, StatusLabel> = {
  running: { text: `Running`, color: `blue` },
  done: { text: `Done`, color: `green` },
  parked: { text: `Parked`, color: `gray` },
  blocked: { text: `Blocked`, color: `orange` },
  waiting: { text: `Waiting`, color: `purple` },
  failed: { text: `Failed`, color: `red` },
  timeout: { text: `Out of time`, color: `red` },
  budget: { text: `Budget cap`, color: `red` },
  turns: { text: `Turn limit`, color: `red` },
  stopped: { text: `Stopped`, color: `gray` },
}

/** A run status's badge; an unknown status shows as it is, red when it is a failure. */
export function runStatus(status: string): StatusLabel {
  return Object.hasOwn(RUN_STATUS, status)
    ? RUN_STATUS[status]
    : { text: status, color: FAILED_STATUSES.includes(status) ? `red` : `gray` }
}

/** The order of the queue's counts; any other status follows. */
export const QUEUE_COUNT_ORDER = [`blocked`, `waiting`, `queued`, `claimed`, `done`, `dropped`]

/** "2 blocked · 5 queued · 30 done". */
export function queueCounts(counts: Record<string, number>): string {
  const known = QUEUE_COUNT_ORDER.filter((status) => counts[status])
  const other = Object.keys(counts).filter((status) => !QUEUE_COUNT_ORDER.includes(status))
  return [...known, ...other].map((status) => `${counts[status]} ${status}`).join(` · `)
}

const QUEUE_STATUS: Record<string, StatusLabel> = {
  blocked: { text: `Blocked`, color: `orange`, title: `Failed twice. Needs a look.` },
  waiting: {
    text: `Waiting`,
    color: `purple`,
    title: `Waits on other work. Back in the queue once that closes or the issue changes.`,
  },
  claimed: { text: `Claimed`, color: `blue` },
  queued: { text: `Queued`, color: `gray` },
}

const PARKED: StatusLabel = {
  text: `Parked`,
  color: `gray`,
  title:
    `Stopped early on purpose, for slow CI or a long session. The next run picks up from the handoff below.`,
}

/** A queue item's badge: "Parked" for a claimed or queued item whose reason says it was parked. */
export function queueStatus(status: string, reason: string | null): StatusLabel {
  if (/^parked/i.test(reason ?? ``) && status !== `blocked` && status !== `waiting`) return PARKED
  return Object.hasOwn(QUEUE_STATUS, status)
    ? QUEUE_STATUS[status]
    : { text: status, color: `gray` }
}

const WAITING_BADGES: Record<string, StatusLabel> = {
  decision: { text: `Decision`, color: `blue` },
  action: { text: `Action`, color: `blue` },
  injection: { text: `Injection`, color: `red` },
  info: { text: `Info`, color: `gray` },
  manual: { text: `Manual step`, color: `blue` },
  question: { text: `Question`, color: `blue` },
  "gate-failed": { text: `Gate failed`, color: `red` },
  "no-green-check": { text: `No green check`, color: `orange` },
  outside: { text: `Outside author`, color: `red` },
  blocked: { text: `Blocked`, color: `orange` },
}

/** The badge of a "Waiting on you" row's kind; an unknown kind shows as it is. */
export function waitingBadge(kind: string): StatusLabel {
  return Object.hasOwn(WAITING_BADGES, kind) ? WAITING_BADGES[kind] : { text: kind, color: `gray` }
}

/** The names of the kinds of session in the spend chart. */
export const KIND_NAMES: Record<string, string> = {
  interactive: `Interactive`,
  headless: `Headless`,
  subagent: `Subagents`,
}

/** Every fixed string of the dashboard. */
export const TEXT = {
  title: `Dashboard`,
  adminTitle: `Engine`,
  subtitle: `All projects, from the old engine's mirror`,
  loading: `Loading the dashboard`,
  retry: `Try again`,
  error: `Can't read the dashboard.`,
  noRunsTitle: `No runs yet.`,
  noRunsBody: `The database is ready. The lead starts a run on the next tick, every 30 minutes.`,
  nothingNeedsYou: `Nothing needs you.`,
  needsYou: `Needs you`,
  pausedLead: `The lead is paused:`,
  pausedTail: `No new lead starts until you run`,
  unpause: `agent-run unpause`,
  budgetSpent: `Today's budget is spent:`,
  budgetTail: `A run already going will finish. No new run starts until midnight.`,
  failed: `failed`,
  and: ` and `,
  cost: (amount: string) => `cost ${amount}`,
  stalls: (count: number) =>
    `${plural(count, `session`)} stalled for 10 minutes or more in the last 24 hours.`,
  nothingImportedSince: `Nothing imported since`,
  noSessions: `No sessions imported yet.`,
  todayTitle: `Today's budget`,
  spent: `Spent`,
  spentOf: (used: string, limit: string) => `${used} of ${limit}`,
  keyFigures: `Key figures`,
  merged7: `Merged per $100, 7 days`,
  merged30: `Merged per $100, 30 days`,
  noMerged: `No merged issues yet`,
  mergedFor: (merged: number, cost: string) => `${plural(merged, `issue`)} for ${cost}`,
  runsToday: `Runs today`,
  runningNow: (count: number) => `${count} running now`,
  noneRunning: `None running`,
  failed7: `Failed runs, 7 days`,
  failedHint: `2 in a row pause the lead`,
  runsTitle: `Lead runs`,
  runsCaption: `Last 20, newest first`,
  runColumn: `Run`,
  statusCostColumn: `Status, cost`,
  over: (amount: string) => `Over ${amount}`,
  noSpendYet: `No spend yet`,
  reviewRounds: (count: number) => plural(count, `review round`),
  ciWait: (time: string) => `CI wait ${time}`,
  picksUpFrom: (parentIssue: string | null) =>
    `picks up from ${parentIssue ? `the run on ${issueNumber(parentIssue)}` : `an earlier run`}`,
  dailyTitle: `Spend per day, 30 days`,
  dailyLabel: `Spend per day for the last 30 days, by kind of session`,
  budgetLine: (amount: string) => `Budget ${amount}`,
  queueTitle: `Queue`,
  queueTable: `Open queue items`,
  issueColumn: `Issue`,
  statusColumn: `Status`,
  noneOpen: `None open.`,
  attempts: (count: number) => `${count} of 2 failed`,
  prs: (count: number) => count > 1 ? `PRs` : `PR`,
  waitsOn: `Waits on`,
  waitingTitle: `Waiting on you`,
  waitingCount: (items: number, projects: number) =>
    `${plural(items, `item`)} in ${plural(projects, `project`)}.`,
  checkedGitHub: `Checked GitHub`,
  neverCheckedTitle: `Can't show what's waiting on you`,
  neverCheckedBody: `The lead hasn't checked GitHub yet. This list fills in after its next tick.`,
  lastChecked: `Last checked`,
  staleTail: `The tick may have stopped, so this list may be out of date.`,
  couldNotRead: (repo: string) => `Could not read GitHub for ${repo}`,
  missingTail: `Its items may be missing.`,
  nothingWaiting: `Nothing is waiting on you.`,
  items: (count: number) => plural(count, `item`),
  more: (count: number) => `${count} more`,
  moreOnPage: (count: number, project: string) => `${count} more on ${project}'s page`,
  nothingWaitingIn: (project: string) => `Nothing in ${project} is waiting on you.`,
  projectSubtitle: (project: string) => `Runs, queue and spend for ${project}`,
  dailyLabelOf: (project: string) =>
    `Spend per day for the last 30 days, by kind of session, ${project} only`,
  projects: `Projects`,
  notFoundTitle: `Project not found`,
  notFoundBody: (name: string) => `No project is called "${name}".`,
  allProjects: `Go to all projects`,
  spendTitle: `Spend by project, 7 days`,
  spendLabel: `Spend by project, last 7 days`,
  projectColumn: `Project`,
  costColumn: `Cost`,
  sessionsColumn: `Sessions`,
  noneThisWeek: `None in the last 7 days.`,
  timeLostTitle: `Time lost, 7 days`,
  timeLostLabel: `Time lost in the last 7 days`,
  whatColumn: `What`,
  timeColumn: `Time`,
  tokensColumn: `Tokens`,
  slowStepsTitle: `Slowest steps, 7 days`,
  slowStepsLabel: `Slowest steps in the last 7 days`,
  stepColumn: `Step`,
  resultColumn: `Result`,
  stepFailed: `Failed`,
  stepOk: `OK`,
  stepNote: (project: string, run: string) => `${project} · ${run}`,
  outcomesTitle: `Run outcomes, 7 days`,
  outcomesLabel: `How the runs of the last 7 days ended`,
  outcomeColumn: `Outcome`,
  runsColumn: `Runs`,
  shareColumn: `Share`,
  noOutcomes: `No run ended in the last 7 days.`,
} as const
