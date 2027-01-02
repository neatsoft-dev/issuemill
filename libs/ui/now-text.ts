/**
 * The rules that pick which alarms and banners Now shows, from the SPA overhaul's spec
 * (spy4x/ringmaster-prototype#58), and the sentences Now builds from several messages. Every word
 * Now shows is in the `i18n/app` catalogs: Now's own under `Now.*`, the answer flow's (the dock,
 * its Undo and an answered row) under `AnswerPanel.*`.
 *
 * @module
 */
import type { Translator } from "@spy4x/platform/universal/i18n"
import type { Formatters } from "@spy4x/time/format"
import { type EngineOverview, heldGroups, needsYouCount, type WaitingAnswer } from "@domain/engine"

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** How old the newest GitHub check may get before Now warns that its list may be out of date. */
export const STALE_CHECK_MS = 15 * MINUTE

/** How many "Needs you" rows Now previews before linking to the Needs you page. */
export const NEEDS_YOU_SHOWN = 3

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
  | { kind: `signIn`; id: string; account: string; name: string }
  /** A group held for the rest of the day by its daily limit (`BannerFacts.held`). */
  | { kind: `held`; id: string; name: string; limitUsd: number }

/** Only current holds ask for action. A failed run alone belongs in Runs. */
export function nowAlarms(overview: EngineOverview): NowAlarm[] {
  return [
    ...heldGroups(overview.banner).map(({ id, name, limitUsd }) => ({
      kind: `held` as const,
      id,
      name,
      limitUsd,
    })),
    ...(overview.signIns ?? []).map((job) => ({ kind: `signIn` as const, ...job })),
  ]
}

/** One warning banner: the lead's pause, GitHub's used-up requests, or how far the "Needs you" list can be trusted. */
export type NowBanner =
  | { kind: `paused`; reason: string; until: string | null }
  | { kind: `github`; until: string }
  | { kind: `stale`; checkedAt: string }
  | { kind: `unread`; repo: string }

/**
 * A moment as a screen shows it: the time alone when `at` falls on the same calendar day as
 * `now` in the person's time zone, else the date and time.
 */
export function dayAwareTime(
  format: Pick<Formatters, `date` | `time` | `dateTime`>,
  at: string,
  now: Date | string,
): string {
  return format.date(at) === format.date(now) ? format.time(at) : format.dateTime(at)
}

/**
 * The warnings under the alarms: the lead's pause with its reason (no button: this page cannot
 * resume it), GitHub's requests used up until a time, the newest GitHub check older than {@link STALE_CHECK_MS}, then
 * one per repository the last check could not read. A list never checked has no stale banner.
 */
export function nowBanners(overview: EngineOverview): NowBanner[] {
  const { checkedAt, failures } = overview.waiting
  const { paused, pausedUntil } = overview.banner ?? { paused: null, pausedUntil: null }
  const github = overview.banner?.githubUntil ?? null
  const stale = checkedAt !== null &&
    Date.parse(overview.now) - Date.parse(checkedAt) > STALE_CHECK_MS
  return [
    ...(paused !== null
      ? [{ kind: `paused` as const, reason: paused, until: pausedUntil ?? null }]
      : []),
    ...(github !== null ? [{ kind: `github` as const, until: github }] : []),
    ...(stale ? [{ kind: `stale` as const, checkedAt: checkedAt! }] : []),
    ...failures.map((failure) => ({ kind: `unread` as const, repo: failure.repo })),
  ]
}

/** How many characters of a typed answer an answered row shows before "…". */
export const ANSWER_SHOWN_CHARS = 40

/**
 * What an answered row says it was answered with: the chosen option, a question's typed answer
 * (its first line, cut at {@link ANSWER_SHOWN_CHARS}), "Done" for Mark done, or "Own answer" for a
 * decision answered with a note alone. Older typed replies were stored as Mark done with a note.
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
