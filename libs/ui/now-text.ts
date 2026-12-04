/**
 * The rules that pick which alarms and banners Now shows, from the SPA overhaul's spec
 * (spy4x/ringmaster-prototype#58), and the sentences Now builds from several messages. Every word
 * Now shows is in the `i18n/app` catalogs: Now's own under `Now.*`, the answer flow's (the panel,
 * its Undo and an answered row) under `AnswerPanel.*`.
 *
 * @module
 */
import type { Translator } from "@spy4x/platform/universal/i18n"
import type { Formatters } from "@spy4x/time/format"
import {
  type EngineOverview,
  FAILED_STATUSES,
  heldGroups,
  needsYouCount,
  type WaitingAnswer,
} from "@domain/engine"

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** How old the newest GitHub check may get before Now warns that its list may be out of date. */
export const STALE_CHECK_MS = 15 * MINUTE

/** How long a failed run stays an alarm on Now. */
export const FAILED_ALARM_MS = DAY

/** How many "Needs you" rows Now shows before "Show N more". */
export const NEEDS_YOU_SHOWN = 10

/** How long Now shows nothing while it loads, before the skeletons appear. */
export const SKELETON_DELAY_MS = 300

/** How long "Live again." stays after the live connection comes back. */
export const LIVE_AGAIN_MS = 4000

/** How long ago something happened, in the shortest words: "3 min", "2 h", "11 d". */
export function age(ms: number): string {
  if (ms < HOUR) return `${Math.max(1, Math.floor(ms / MINUTE))} min`
  if (ms < DAY) return `${Math.floor(ms / HOUR)} h`
  return `${Math.floor(ms / DAY)} d`
}

/**
 * Now's first line: whether anything needs the owner, and how many runs are going. With nothing
 * running it leaves that out, since the "Running now" section already says so, with its reason.
 * Each count picks its own plural form from the catalog.
 */
export function firstLine(overview: EngineOverview, t: Translator<string>): string {
  const needs = needsYouCount(overview)
  const count = overview.running.length
  if (needs === 0) {
    return count === 0 ? t.t(`Now.nothingNeedsYou`) : t.t(`Now.nothingNeedsYouRunning`, { count })
  }
  const things = t.t(`Now.needsYou`, { count: needs })
  return count === 0 ? things : t.t(`Now.needsYouRunning`, { needs: things, count })
}

/** One alarm: something the owner can act on, and the one action for it. */
export type NowAlarm =
  | {
    kind: `failed`
    id: string
    issue: string | null
    status: string
    startedAt: string
    /** True when the run's issue is blocked in the queue now. */
    blocked: boolean
  }
  /** A group held for the rest of the day by its daily limit (`BannerFacts.held`). */
  | { kind: `held`; id: string; name: string; limitUsd: number }

/**
 * Now's alarms: each group held by its daily limit, by name, then each run that started in the
 * last {@link FAILED_ALARM_MS} and ended badly, newest first. A costly run, the headless stalls and
 * a stale transcript import are information, not alarms, so Now leaves them out. The pause has no
 * action yet, so it is a banner ({@link nowBanners}). A failed run's issue counts as blocked when
 * the queue lists it as blocked.
 */
export function nowAlarms(overview: EngineOverview): NowAlarm[] {
  const { banner } = overview
  const alarms: NowAlarm[] = heldGroups(banner).map(({ id, name, limitUsd }) => ({
    kind: `held` as const,
    id,
    name,
    limitUsd,
  }))
  const since = Date.parse(banner.now) - FAILED_ALARM_MS
  for (const run of banner.runs) {
    if (!FAILED_STATUSES.includes(run.status) || Date.parse(run.startedAt) < since) continue
    const blocked = run.issue !== null &&
      overview.queue.open.some((item) => item.issue === run.issue && item.status === `blocked`)
    alarms.push({ kind: `failed`, ...run, blocked })
  }
  return alarms
}

/** One warning banner: the lead's pause, or how far the "Needs you" list can be trusted. */
export type NowBanner =
  | { kind: `paused`; reason: string; until: string | null }
  | { kind: `stale`; checkedAt: string }
  | { kind: `unread`; repo: string }

/**
 * A pause's end as a screen shows it: the time alone when it falls on the same calendar day as
 * `now` in the person's time zone, else the date and time.
 */
export function pauseEndLabel(
  format: Pick<Formatters, `date` | `time` | `dateTime`>,
  until: string,
  now: Date | string,
): string {
  return format.date(until) === format.date(now) ? format.time(until) : format.dateTime(until)
}

/**
 * The warnings under the alarms: the lead's pause with its reason (no button: this page cannot
 * resume it), the newest GitHub check older than {@link STALE_CHECK_MS}, then
 * one per repository the last check could not read. A list never checked has no stale banner.
 */
export function nowBanners(overview: EngineOverview): NowBanner[] {
  const { checkedAt, failures } = overview.waiting
  const { paused, pausedUntil } = overview.banner
  const stale = checkedAt !== null &&
    Date.parse(overview.now) - Date.parse(checkedAt) > STALE_CHECK_MS
  return [
    ...(paused !== null
      ? [{ kind: `paused` as const, reason: paused, until: pausedUntil ?? null }]
      : []),
    ...(stale ? [{ kind: `stale` as const, checkedAt: checkedAt! }] : []),
    ...failures.map((failure) => ({ kind: `unread` as const, repo: failure.repo })),
  ]
}

/** The catalog key of what happened to a failed run, by its status, as the run statuses table words it. */
export const FAILED_WHAT: Record<string, string> = {
  failed: `Now.failedFailed`,
  timeout: `Now.failedTimeout`,
  budget: `Now.failedBudget`,
  turns: `Now.failedTurns`,
}

/**
 * A failed run's second line (spec principle 3): what happened, then what the system already did.
 * The failure counts against its issue, which is blocked after two; a run with no issue counts
 * against none.
 */
export function failedBody(
  alarm: Extract<NowAlarm, { kind: `failed` }>,
  t: Translator<string>,
): string {
  const what = FAILED_WHAT[alarm.status] ?? FAILED_WHAT.failed
  const done = alarm.issue === null
    ? `Now.failedNoIssue`
    : alarm.blocked
    ? `Now.failedBlocked`
    : `Now.failedCounted`
  return t.t(`Now.failedBody`, { what: t.t(what), done: t.t(done) })
}

/** How many characters of a typed answer an answered row shows before "…". */
export const ANSWER_SHOWN_CHARS = 40

/**
 * What an answered row says it was answered with: the chosen option, a question's typed answer
 * (its first line, cut at {@link ANSWER_SHOWN_CHARS}), "Done" for Mark done, or "Own answer" for a
 * decision answered with a note alone. The engine stores a question's answer as Mark done with a
 * note, so the row's kind tells the two apart.
 */
export function answeredWith(kind: string, answer: WaitingAnswer, t: Translator<string>): string {
  if (answer.option !== null) return answer.option
  if (kind === `question` && answer.note) {
    const line = answer.note.split(`\n`)[0].trim()
    return line.length > ANSWER_SHOWN_CHARS || line !== answer.note.trim()
      ? `${line.slice(0, ANSWER_SHOWN_CHARS).trimEnd()}…`
      : line
  }
  return answer.kind === `done` ? t.t(`AnswerPanel.answeredDone`) : t.t(`AnswerPanel.answeredOwn`)
}

/** An answered row's line: "Answered: Ship today · 10:30", with `time` as the screen writes it. */
export function answeredLine(
  kind: string,
  answer: WaitingAnswer,
  time: string,
  t: Translator<string>,
): string {
  return t.t(`AnswerPanel.answered`, { answer: answeredWith(kind, answer, t), time })
}

/** What a saved answer to a row of `kind` is called: "Marked done." or "Answer saved.". */
export function savedTitle(kind: string, answer: WaitingAnswer, t: Translator<string>): string {
  const typed = kind === `question` && answer.note !== null && answer.note !== ``
  return answer.kind === `done` && !typed
    ? t.t(`AnswerPanel.markedDone`)
    : t.t(`AnswerPanel.answerSaved`)
}
