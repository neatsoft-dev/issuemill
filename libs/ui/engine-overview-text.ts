/**
 * The dashboard's words and number formats, kept as the old engine's dashboard wrote them, so the
 * two read the same during the handover. A run's status words, their lines and the run mode names
 * come from the `i18n/app` catalog (`RunStatus.*`, `RunName.*`), and {@link duration} takes the
 * interface language from the translated chat and run pages; the rest is English until the
 * dashboard joins the catalogs.
 *
 * @module
 */
import type { Translator } from "@spy4x/platform/universal/i18n"
import type { BadgeColor } from "@spy4x/preact-ui/badge"
import type { StatusMarkStatus } from "@spy4x/preact-ui/status-mark"
import { FAILED_STATUSES, issueNumber, MICROS_PER_USD, RunMode } from "@domain/engine"

const wholeUsd = new Intl.NumberFormat(`en-US`, {
  style: `currency`,
  currency: `USD`,
  maximumFractionDigits: 0,
})
const centsUsd = new Intl.NumberFormat(`en-US`, { style: `currency`, currency: `USD` })

/** Dollars, with cents below $10: "$4.20", "$142"; zero is "$0". */
export const usd = (value: number): string =>
  (value !== 0 && Math.abs(value) < 10 ? centsUsd : wholeUsd).format(value)

/**
 * Dollars, always with cents: "$0.42", "$12.00". Now and a project's page write every cost and
 * budget this way, because a run often costs less than a dollar.
 */
export const cents = (value: number): string => centsUsd.format(value)

/** {@link usd} for micros, millionths of a dollar: 4_200_000 is "$4.20". */
export const usdMicros = (micros: number): string => usd(micros / MICROS_PER_USD)

/** {@link cents} for micros, millionths of a dollar: 420_000 is "$0.42". */
export const centsMicros = (micros: number): string => cents(micros / MICROS_PER_USD)

const durationFormats = new Map<string, Intl.DurationFormat>()

/**
 * A run's length: seconds under a minute, else rounded minutes split into hours and minutes, with
 * zero parts left out. Without a language, or in English, it reads "1 h 12 min", "12 min",
 * "45 sec", the same short units as Now's ages. Any other interface language gets its own short
 * units from `Intl.DurationFormat`, such as "1 س و12 د" in Arabic.
 */
export function duration(seconds: number, language = `en`): string {
  const total = Math.max(0, Math.round(seconds))
  const minutes = Math.round(total / 60)
  const parts = total < 60
    ? { seconds: total }
    : { hours: Math.floor(minutes / 60), minutes: minutes % 60 }
  if (language === `en` || language.startsWith(`en-`)) {
    if (parts.seconds !== undefined) return `${parts.seconds} sec`
    return [parts.hours ? `${parts.hours} h` : null, parts.minutes ? `${parts.minutes} min` : null]
      .filter(Boolean).join(` `)
  }
  // Under a minute keeps its seconds even at zero: `Intl.DurationFormat` drops zero parts.
  const secondsDisplay = parts.seconds === undefined ? `auto` : `always`
  const key = `${language} ${secondsDisplay}`
  let format = durationFormats.get(key)
  if (!format) {
    format = new Intl.DurationFormat(language, { style: `short`, secondsDisplay })
    durationFormats.set(key, format)
  }
  return format.format(parts)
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

/**
 * The warning an engine page shows over its saved copy of `what`, taken at `time`: offline, or
 * online when the server did not answer, so it never says "offline" while the device is online.
 */
export const offlineAsOf = (what: string, time: string): string =>
  `Not live: showing ${what} as of ${time}. Live updates resume once the server answers.`

// The domain keeps the English words too (`MODE_NAMES`, `RUN_STATUS_WORDS`): the server's search
// matches them, in English only until spy4x/ringmaster#600.
export { issueNumber }

/** The `i18n/app` key of each run mode's name. */
const MODE_KEYS: Record<RunMode, string> = {
  [RunMode.Read]: `RunName.read`,
  [RunMode.Write]: `RunName.write`,
  [RunMode.Lead]: `RunName.lead`,
  [RunMode.Plan]: `RunName.plan`,
}

/** "Lead run": a run mode's name, a lead's when it has none, "Agent run" for an unknown one. */
export const modeName = (mode: RunMode | undefined, t: Translator<string>): string =>
  t.t(MODE_KEYS[mode ?? RunMode.Lead] ?? `RunName.agent`)

/** "Run on #132", or for a run with no issue "Lead run, <when>". */
export function runName(
  run: { issue: string | null; mode?: RunMode },
  when: string,
  t: Translator<string>,
): string {
  return run.issue
    ? t.t(`RunName.onIssue`, { issue: issueNumber(run.issue) })
    : t.t(`RunName.at`, { name: modeName(run.mode, t), when })
}

/** "Run on #12, <when>": the start time tells two runs of one issue apart. */
export function runNameAt(
  run: { issue: string | null; mode?: RunMode },
  when: string,
  t: Translator<string>,
): string {
  return run.issue
    ? t.t(`RunName.at`, { name: runName(run, when, t), when })
    : runName(run, when, t)
}

/**
 * A status as preact-ui's `StatusMark` draws it: its words, the mark's shape and tone, and the line
 * that says what it means.
 */
export interface StatusLabel {
  text: string
  status: StatusMarkStatus
  title?: string
}

/** A kind of "Needs you" row as a badge. */
export interface KindLabel {
  text: string
  color: BadgeColor
}

/** Each known run status's mark, with the `i18n/app` keys of its words and its line. */
const RUN_STATUS: Record<string, { status: StatusMarkStatus; text: string; title: string }> = {
  running: { status: `running`, text: `RunStatus.running`, title: `RunStatus.runningLine` },
  done: { status: `done`, text: `RunStatus.done`, title: `RunStatus.doneLine` },
  parked: { status: `parked`, text: `RunStatus.parked`, title: `RunStatus.parkedLine` },
  blocked: { status: `blocked`, text: `RunStatus.blocked`, title: `RunStatus.blockedLine` },
  waiting: { status: `waiting`, text: `RunStatus.waiting`, title: `RunStatus.waitingLine` },
  failed: { status: `failed`, text: `RunStatus.failed`, title: `RunStatus.failedLine` },
  timeout: { status: `out-of-time`, text: `RunStatus.timeout`, title: `RunStatus.timeoutLine` },
  budget: { status: `out-of-budget`, text: `RunStatus.budget`, title: `RunStatus.budgetLine` },
  turns: { status: `out-of-turns`, text: `RunStatus.turns`, title: `RunStatus.turnsLine` },
  stopped: { status: `stopped`, text: `RunStatus.stopped`, title: `RunStatus.stoppedLine` },
  limited: { status: `paused`, text: `RunStatus.limited`, title: `RunStatus.limitedLine` },
}

/** A run status's mark; an unknown status shows its own word, marked failed when it is a failure. */
export function runStatus(status: string, t: Translator<string>): StatusLabel {
  if (!Object.hasOwn(RUN_STATUS, status)) {
    return { text: status, status: FAILED_STATUSES.includes(status) ? `failed` : `stopped` }
  }
  const known = RUN_STATUS[status]
  return { text: t.t(known.text), status: known.status, title: t.t(known.title) }
}

/** The order of the queue's counts; any other status follows. */
export const QUEUE_COUNT_ORDER = [`blocked`, `waiting`, `queued`, `claimed`, `done`, `dropped`]

/** "2 blocked · 5 queued · 30 done". */
export function queueCounts(counts: Record<string, number>): string {
  const known = QUEUE_COUNT_ORDER.filter((status) => counts[status])
  const other = Object.keys(counts).filter((status) => !QUEUE_COUNT_ORDER.includes(status))
  return [...known, ...other].map((status) => `${counts[status]} ${status}`).join(` · `)
}

/** A queue item's mark, with its one-line meaning as the project page shows it under the mark. */
const QUEUE_STATUS: Record<string, StatusLabel> = {
  blocked: {
    text: `Blocked`,
    status: `blocked`,
    title: `Failed twice. Needs you to look before it runs again.`,
  },
  waiting: {
    text: `Waiting`,
    status: `waiting`,
    title: `Waits on other work. Back in the queue once that closes or the issue changes.`,
  },
  claimed: { text: `Claimed`, status: `claimed`, title: `A run has taken it.` },
  queued: { text: `Queued`, status: `queued`, title: `Waits for a free lead slot.` },
}

const PARKED: StatusLabel = {
  text: `Parked`,
  status: `parked`,
  title: `Stopped early on purpose. The next run picks up from its handoff.`,
}

/** A queue item's mark: "Parked" for a claimed or queued item whose reason says it was parked. */
export function queueStatus(status: string, reason: string | null): StatusLabel {
  if (/^parked/i.test(reason ?? ``) && status !== `blocked` && status !== `waiting`) return PARKED
  return Object.hasOwn(QUEUE_STATUS, status)
    ? QUEUE_STATUS[status]
    : { text: status, status: `queued` }
}

const WAITING_BADGES: Record<string, KindLabel> = {
  decision: { text: `Decision`, color: `blue` },
  action: { text: `Action`, color: `blue` },
  injection: { text: `Injection attempt`, color: `red` },
  info: { text: `Info`, color: `gray` },
  manual: { text: `Manual step`, color: `blue` },
  question: { text: `Question`, color: `blue` },
  "gate-failed": { text: `Gate failed`, color: `red` },
  "no-green-check": { text: `No green check`, color: `orange` },
  outside: { text: `Outside author`, color: `red` },
  blocked: { text: `Blocked`, color: `orange` },
}

/** The badge of a "Needs you" row's kind; an unknown kind shows as it is. */
export function waitingBadge(kind: string): KindLabel {
  return Object.hasOwn(WAITING_BADGES, kind) ? WAITING_BADGES[kind] : { text: kind, color: `gray` }
}

/** The names of the kinds of session in the spend chart. */
export const KIND_NAMES: Record<string, string> = {
  interactive: `Interactive`,
  headless: `Headless`,
  subagent: `Subagents`,
}

/** Every fixed string of Now and of a project's page. */
export const TEXT = {
  title: `Now`,
  adminTitle: `Engine`,
  subtitle: `What runs now and what needs you`,
  loading: `Loading Now`,
  retry: `Try again`,
  error: `Couldn't load Now. Check your connection, then try again.`,
  noRunsTitle: `No runs yet.`,
  noRunsBody: `The database is ready. The lead starts a run on the next tick, every 30 minutes.`,
  nothingNeedsYou: `No alarms.`,
  needsYou: `Alarms`,
  pausedLead: `The lead is paused:`,
  pausedTail: `No new lead starts until the pause is lifted.`,
  failed: `failed`,
  and: ` and `,
  cost: (amount: string) => `cost ${amount}`,
  stalls: (count: number) =>
    `${plural(count, `session`)} stalled for 10 minutes or more in the last 24 hours.`,
  nothingImportedSince: `Nothing imported since`,
  noSessions: `No sessions imported yet.`,
  todayTitle: `Today's spend`,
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
  limitsLine: (amount: string) => `Group limits ${amount}`,
  queueTitle: `Queue`,
  queueTable: `Open queue items`,
  issueColumn: `Issue`,
  statusColumn: `Status`,
  noneOpen: `None open.`,
  attempts: (count: number) => `${count} of 2 failed`,
  prs: (count: number) => count > 1 ? `PRs` : `PR`,
  waitsOn: `Waits on`,
  waitingTitle: `Needs you`,
  waitingCount: (items: number, projects: number) =>
    `${plural(items, `item`)} in ${plural(projects, `project`)}.`,
  checkedGitHub: `Checked GitHub`,
  neverCheckedTitle: `Can't show what needs you`,
  neverCheckedBody: `The lead hasn't checked GitHub yet. This list fills in after its next tick.`,
  lastChecked: `Last checked`,
  staleTail: `The tick may have stopped, so this list may be out of date.`,
  couldNotRead: (repo: string) => `Couldn't read GitHub for ${repo}`,
  missingTail: `Its items may be missing.`,
  nothingWaiting: `Nothing needs you.`,
  items: (count: number) => plural(count, `item`),
  more: (count: number) => `${count} more`,
  moreOnPage: (count: number, project: string) => `${count} more on ${project}'s page`,
  nothingWaitingIn: (project: string) => `Nothing in ${project} needs you.`,
  projectSubtitle: (project: string) => `Runs, queue and spend for ${project}`,
  dailyLabelOf: (project: string) =>
    `Spend per day for the last 30 days, by kind of session, ${project} only`,
  projects: `Projects`,
  notFoundTitle: `Project not found`,
  notFoundBody: (name: string) => `No project is called "${name}".`,
  allProjects: `Go to all projects`,
  goToNow: `Go to Now`,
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
