/**
 * The dashboard's number formats, kept as the old engine's dashboard wrote them, so the two read
 * the same during the handover, and the labels it builds from the `i18n/app` catalog: a run's and
 * a queue item's status (`RunStatus.*`, `QueueStatus.*`) and why it is queued (`QueueSource.*`),
 * the queue's counts (`QueueCount.*`), the
 * kinds of session (`SessionKind.*`) and the run names (`RunName.*`). The screens read the
 * dashboard's own words from the catalog too (`EngineOverview.*`). Money is in `en-US` unless the
 * caller passes the person's region format, as Spend does; counts and percents stay in `en-US`;
 * {@link duration} takes the interface language.
 *
 * @module
 */
import type { Translator } from "@spy4x/platform/universal/i18n"
import type { BadgeColor } from "@spy4x/preact-ui/badge"
import { isolate } from "@spy4x/preact-ui/bdi"
import type { StatusMarkStatus } from "@spy4x/preact-ui/status-mark"
import {
  FAILED_STATUSES,
  issueNumber,
  MICROS_PER_USD,
  modeName,
  type RunMode,
  runName,
} from "@domain/engine"

const usdFormats = new Map<string, { whole: Intl.NumberFormat; cents: Intl.NumberFormat }>()

/** The two dollar formats of `locale`, made once each. */
function usdFormat(locale: string) {
  let format = usdFormats.get(locale)
  if (!format) {
    format = {
      whole: new Intl.NumberFormat(locale, {
        style: `currency`,
        currency: `USD`,
        maximumFractionDigits: 0,
      }),
      cents: new Intl.NumberFormat(locale, { style: `currency`, currency: `USD` }),
    }
    usdFormats.set(locale, format)
  }
  return format
}

/**
 * Dollars, with cents below $10: "$4.20", "$142"; zero is "$0". `locale` is the person's region
 * format, such as `de` for "4,20 $"; without one it is `en-US`.
 */
export const usd = (value: number, locale = `en-US`): string => {
  const format = usdFormat(locale)
  return (value !== 0 && Math.abs(value) < 10 ? format.cents : format.whole).format(value)
}

/**
 * Dollars, always with cents: "$0.42", "$12.00". Now and a project's page write every cost and
 * budget this way, because a run often costs less than a dollar. `locale` as in {@link usd}.
 */
export const cents = (value: number, locale = `en-US`): string =>
  usdFormat(locale).cents.format(value)

/** {@link usd} for micros, millionths of a dollar: 4_200_000 is "$4.20". */
export const usdMicros = (micros: number, locale = `en-US`): string =>
  usd(micros / MICROS_PER_USD, locale)

/** {@link cents} for micros, millionths of a dollar: 420_000 is "$0.42". */
export const centsMicros = (micros: number, locale = `en-US`): string =>
  cents(micros / MICROS_PER_USD, locale)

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

// A run's names live in the domain, because the server's search matches them in the reader's
// language (spy4x/ringmaster#600).
export { issueNumber, modeName, runName }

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

const JOB_FAILURES: Record<string, string> = {
  failed: `Job.unknown`,
  timeout: `Now.failedTimeout`,
  budget: `Now.failedBudget`,
  turns: `Now.failedTurns`,
  limited: `Job.refused`,
}

/** Job outcomes use only recorded status and sign-in evidence, never the agent's answer. */
export function runLabel(
  run: { issue: string | null; status: string; signInAccount?: string },
  t: Translator<string>,
): StatusLabel {
  const label = runStatus(run.status, t)
  if (run.issue !== null) return label
  if (run.status === `done`) return { ...label, title: t.t(`RunStatus.doneNoIssueLine`) }
  if (!Object.hasOwn(JOB_FAILURES, run.status)) return label
  const cause = run.signInAccount
    ? t.t(`Job.signIn`, { account: isolate(run.signInAccount) })
    : t.t(JOB_FAILURES[run.status])
  return {
    ...runStatus(run.status === `limited` ? `failed` : run.status, t),
    title: t.t(`Job.outcome`, { cause }),
  }
}

/** The order of the queue's counts; any other status follows. */
export const QUEUE_COUNT_ORDER = [`blocked`, `waiting`, `queued`, `claimed`, `done`, `dropped`]

/** The `i18n/app` key of each known status's count, such as "2 blocked". */
const QUEUE_COUNTS: Record<string, string> = {
  blocked: `QueueCount.blocked`,
  waiting: `QueueCount.waiting`,
  queued: `QueueCount.queued`,
  claimed: `QueueCount.claimed`,
  done: `QueueCount.done`,
  dropped: `QueueCount.dropped`,
}

/** "2 blocked · 5 queued · 30 done"; an unknown status keeps its own word. */
export function queueCounts(counts: Record<string, number>, t: Translator<string>): string {
  const known = QUEUE_COUNT_ORDER.filter((status) => counts[status])
  const other = Object.keys(counts).filter((status) => !QUEUE_COUNT_ORDER.includes(status))
  return [...known, ...other].map((status) =>
    Object.hasOwn(QUEUE_COUNTS, status)
      ? t.t(QUEUE_COUNTS[status], { count: counts[status] })
      : t.t(`QueueCount.other`, { count: counts[status], status })
  ).join(` · `)
}

/**
 * Each known queue status's mark, with the `i18n/app` keys of its words and of its one-line
 * meaning, which the project page shows under the mark.
 */
const QUEUE_STATUS: Record<string, { status: StatusMarkStatus; text: string; title: string }> = {
  blocked: { status: `blocked`, text: `QueueStatus.blocked`, title: `QueueStatus.blockedLine` },
  waiting: { status: `waiting`, text: `QueueStatus.waiting`, title: `QueueStatus.waitingLine` },
  claimed: { status: `claimed`, text: `QueueStatus.claimed`, title: `QueueStatus.claimedLine` },
  queued: { status: `queued`, text: `QueueStatus.queued`, title: `QueueStatus.queuedLine` },
}

/**
 * A queue item's mark: "Parked" for a claimed or queued item whose reason says it was parked, with
 * the parked run's words and line; an unknown status shows its own word.
 */
export function queueStatus(
  status: string,
  reason: string | null,
  t: Translator<string>,
): StatusLabel {
  if (/^parked/i.test(reason ?? ``) && status !== `blocked` && status !== `waiting`) {
    return { text: t.t(`RunStatus.parked`), status: `parked`, title: t.t(`RunStatus.parkedLine`) }
  }
  if (!Object.hasOwn(QUEUE_STATUS, status)) return { text: status, status: `queued` }
  const known = QUEUE_STATUS[status]
  return { text: t.t(known.text), status: known.status, title: t.t(known.title) }
}

/** The `i18n/app` key of each source the planner writes without a value (`plan.ts`). */
const QUEUE_SOURCES: Record<string, string> = {
  p1: `QueueSource.p1`,
  "p1-tooling": `QueueSource.p1Tooling`,
  tooling: `QueueSource.tooling`,
  backlog: `QueueSource.backlog`,
  "backlog:p4-low": `QueueSource.backlogLow`,
  "backlog:p5-someday": `QueueSource.backlogSomeday`,
}

/**
 * Why a queue item sits where it does, in one line, from its `source`: a fixed source, a milestone
 * (`milestone:<title>`) or the issue an unblock item frees (`unblock:<issue>`). An empty, unknown
 * or half-written source has no line, so the row shows none.
 */
export function queueSource(source: string, t: Translator<string>): string | null {
  if (Object.hasOwn(QUEUE_SOURCES, source)) return t.t(QUEUE_SOURCES[source])
  const [, kind, value] = source.match(/^(milestone|unblock):(.*\S.*)$/s) ?? []
  if (kind === `milestone`) return t.t(`QueueSource.milestone`, { milestone: isolate(value) })
  if (kind === `unblock`) return t.t(`QueueSource.unblock`, { issue: isolate(value) })
  return null
}

/** Each known kind's badge, with the `i18n/app` key of its word. */
const WAITING_BADGES: Record<string, KindLabel> = {
  decision: { text: `WaitingKind.decision`, color: `blue` },
  action: { text: `WaitingKind.action`, color: `blue` },
  injection: { text: `WaitingKind.injection`, color: `red` },
  info: { text: `WaitingKind.info`, color: `gray` },
  manual: { text: `WaitingKind.manual`, color: `blue` },
  question: { text: `WaitingKind.question`, color: `blue` },
  "gate-failed": { text: `WaitingKind.gateFailed`, color: `red` },
  "no-green-check": { text: `WaitingKind.noGreenCheck`, color: `orange` },
  outside: { text: `WaitingKind.outside`, color: `red` },
  blocked: { text: `WaitingKind.blocked`, color: `orange` },
}

/** The known kinds of "Needs you" row, in the order of their badges. */
export const WAITING_KIND_ORDER: readonly string[] = Object.keys(WAITING_BADGES)

/** The badge of a "Needs you" row's kind; an unknown kind shows as it is. */
export function waitingBadge(kind: string, t: Translator<string>): KindLabel {
  if (!Object.hasOwn(WAITING_BADGES, kind)) return { text: kind, color: `gray` }
  const known = WAITING_BADGES[kind]
  return { text: t.t(known.text), color: known.color }
}

/** The `i18n/app` key of each known kind of session's name, in the spend charts' order. */
const KIND_NAMES: Record<string, string> = {
  interactive: `SessionKind.interactive`,
  headless: `SessionKind.headless`,
  subagent: `SessionKind.subagent`,
  docs: `SessionKind.docs`,
}

/** The known kinds of session, in the order the spend charts list them. */
export const KIND_ORDER: readonly string[] = Object.keys(KIND_NAMES)

/** A kind of session's name in the spend charts; an unknown kind shows as it is. */
export function kindName(kind: string, t: Translator<string>): string {
  return Object.hasOwn(KIND_NAMES, kind) ? t.t(KIND_NAMES[kind]) : kind
}
