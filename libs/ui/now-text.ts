/**
 * Now's words, from the SPA overhaul's spec (spy4x/ringmaster-prototype#58), and the rules that pick which
 * alarms and banners Now shows. English only, as the rest of Ringmaster's screens for now.
 *
 * @module
 */
import { isolate } from "@spy4x/preact-ui/bdi"
import type { Formatters } from "@spy4x/time/format"
import {
  type EngineOverview,
  FAILED_STATUSES,
  heldGroups,
  needsYouCount,
  type WaitingAnswer,
} from "@domain/engine"
import { plural } from "./engine-overview-text.ts"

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
 */
export function firstLine(overview: EngineOverview): string {
  const needs = needsYouCount(overview)
  const running = overview.running.length
  if (needs === 0) {
    return running === 0
      ? NOW_TEXT.nothingNeedsYou
      : `${NOW_TEXT.nothingNeedsYou} ${plural(running, `run`)} working.`
  }
  const things = `${plural(needs, `thing`)} ${needs === 1 ? `needs` : `need`} you`
  return running === 0 ? things : `${things} · ${running} running`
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

/** What happened to a failed run, by its status, as the run statuses table words it. */
export const FAILED_WHAT: Record<string, string> = {
  failed: `Couldn't finish the issue.`,
  timeout: `Ran past its time limit and was stopped.`,
  budget: `Reached its spending cap and was stopped.`,
  turns: `Used all its turns and was stopped.`,
}

/**
 * A failed run's second line (spec principle 3): what happened, then what the system already did.
 * The failure counts against its issue, which is blocked after two; a run with no issue counts
 * against none.
 */
export function failedBody(alarm: Extract<NowAlarm, { kind: `failed` }>): string {
  const what = FAILED_WHAT[alarm.status] ?? FAILED_WHAT.failed
  const done = alarm.issue === null
    ? NOW_TEXT.failedNoIssue
    : alarm.blocked
    ? NOW_TEXT.failedBlocked
    : NOW_TEXT.failedCounted
  return `${what} ${done}`
}

/** How many characters of a typed answer an answered row shows before "…". */
export const ANSWER_SHOWN_CHARS = 40

/**
 * What an answered row says it was answered with: the chosen option, a question's typed answer
 * (its first line, cut at {@link ANSWER_SHOWN_CHARS}), "Done" for Mark done, or "Own answer" for a
 * decision answered with a note alone. The engine stores a question's answer as Mark done with a
 * note, so the row's kind tells the two apart.
 */
export function answeredWith(kind: string, answer: WaitingAnswer): string {
  if (answer.option !== null) return answer.option
  if (kind === `question` && answer.note) {
    const line = answer.note.split(`\n`)[0].trim()
    return line.length > ANSWER_SHOWN_CHARS || line !== answer.note.trim()
      ? `${line.slice(0, ANSWER_SHOWN_CHARS).trimEnd()}…`
      : line
  }
  return answer.kind === `done` ? NOW_TEXT.answeredDone : NOW_TEXT.answeredOwn
}

/** What a saved answer to a row of `kind` is called: "Marked done." or "Answer saved.". */
export function savedTitle(kind: string, answer: WaitingAnswer): string {
  const typed = kind === `question` && answer.note !== null && answer.note !== ``
  return answer.kind === `done` && !typed ? NOW_TEXT.markedDone : NOW_TEXT.answerSaved
}

/** Every fixed string of Now. */
export const NOW_TEXT = {
  title: `Now`,
  subtitle: `What runs now and what needs you`,
  loading: `Loading Now`,
  retry: `Try again`,
  error: (what: string) => `Couldn't load ${what}. Check your connection, then try again.`,
  refused: `The server refused to show Now. Sign in again, or try again later.`,
  merged7: `Merged per $100, 7 days`,
  /** The Today strip's last item: the link to the daily digests' history. */
  digests: `Daily digests`,
  runFailed: (name: string) => `${name} failed`,
  failedCounted: `Counted as a failed attempt. Two failed attempts block the issue.`,
  failedBlocked: `Counted as a failed attempt, so the issue is now blocked. It waits in Needs you.`,
  failedNoIssue: `It worked on no issue, so no attempt was counted.`,
  openRun: `Open run`,
  // The sentence is isolated whole, so an Arabic page keeps it in English order, and the group's
  // name inside it too, so a name in any script cannot turn it around.
  groupHeld: (group: string, limit: string) =>
    isolate(`${isolate(group)} reached its ${limit} daily limit`),
  groupHeldBody:
    `Its runs already going finish; its projects start nothing new until midnight on the engine's clock.`,
  openLimits: `Open Limits`,
  paused: `The lead is paused`,
  pausedBody: `No new run starts while it is paused.`,
  resumesAt: `Resumes at`,
  stale: (time: string) =>
    `Last checked GitHub at ${time}. The lead may have stopped, so this list may be out of date.`,
  unread: (repo: string) => `Couldn't read GitHub for ${repo}. Its items may be missing.`,
  runningTitle: (count: number) => `Running now · ${count}`,
  runningEmptyTitle: `Running now`,
  todaySection: `today's spend`,
  runningSection: `the runs going now`,
  nowNote: (note: string) => `Now: ${note}`,
  needsYouTitle: (count: number) => `Needs you · ${count}`,
  answeredTitle: `Answered`,
  answered: (what: string, time: string) => `Answered: ${what} · ${time}`,
  answeredDone: `Done`,
  answeredOwn: `Own answer`,
  answerNext: `Answer next`,
  back: `Back`,
  previousAsk: `Previous ask`,
  nextAsk: `Next ask`,
  /** "Next ask (J or Alt+↓)": a Previous or Next button's tooltip with its keys. */
  withKeys: (label: string, keys: readonly string[]) => `${label} (${keys.join(` or `)})`,
  position: (index: number, total: number) => `${index} of ${total}`,
  runOn: (issue: string | null) => issue ? `run on ${issue}` : `its run`,
  ago: (time: string) => `${time} ago`,
  openOnGitHub: `Open on GitHub`,
  outsideNotice: `Kept here only. Nothing is posted on an outsider's item.`,
  answerSaved: `Answer saved.`,
  markedDone: `Marked done.`,
  undo: `Undo`,
  undoHint: (key: string) => `${key} undoes it.`,
  undone: `Undone. It needs you again.`,
  alreadyHandled: `This was already answered or closed. Nothing changed.`,
  answerFailed: `Couldn't save the answer. Check your connection, then try again.`,
  undoFailed: `Couldn't undo the answer. Check your connection, then try again.`,
  needsYouSection: `what needs you`,
  pushed: (time: string) => `Pushed ${time}`,
  showMore: (count: number) => `Show ${count} more`,
  nothingRunning: `Nothing is running. The lead checks the queue every 30 minutes.`,
  allLimitsZero: `Nothing is running. Every project's lead limit is 0, so the lead starts no runs.`,
  openProjects: `Open projects`,
  nothingNeedsYou: `Nothing needs you.`,
  noProjectsTitle: `No projects yet`,
  noProjectsBody: `Add a project so the lead can work on its issues.`,
  addProject: `Add project`,
  /** Over the device's copy, offline or online when the server did not answer: never "offline". */
  offline: (time: string) =>
    `Not live: showing what was running at ${time}. Live updates resume once the server answers.`,
  offlineEmpty: `You're offline. Now shows here once you're back online.`,
  reconnecting: `Live updates paused. Reconnecting…`,
  liveAgain: `Live again.`,
} as const
