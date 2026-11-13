/**
 * Now's words, from the SPA overhaul's spec (spy4x/ringmaster#58), and the rules that pick which
 * alarms and banners Now shows. English only, as the rest of Ringmaster's screens for now.
 *
 * @module
 */
import { type EngineOverview, FAILED_STATUSES, needsYouCount } from "@domain/engine"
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

/** The share of the daily budget from which the "Today" bar turns from neutral to a warning. */
export const BUDGET_WARN_PERCENT = 90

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

/** Now's first line: whether anything needs the owner, and how many runs are going. */
export function firstLine(overview: EngineOverview): string {
  const needs = needsYouCount(overview)
  const running = overview.running.length
  if (needs === 0) {
    return running === 0
      ? `Nothing needs you. Nothing is running.`
      : `Nothing needs you. ${plural(running, `run`)} working.`
  }
  const things = `${plural(needs, `thing`)} ${needs === 1 ? `needs` : `need`} you`
  return running === 0 ? things : `${things} · ${running} running`
}

/** One alarm: something the owner can act on, and the one action for it. */
export type NowAlarm =
  | { kind: `budget`; todayUsd: number; budgetUsd: number }
  | { kind: `failed`; id: string; issue: string | null; status: string; startedAt: string }

/**
 * Now's alarms, in this order: the spent budget, then each run that started in the last
 * {@link FAILED_ALARM_MS} and ended badly, newest first. A costly run, the headless stalls and a
 * stale transcript import are information, not alarms, so Now leaves them out. The pause has no
 * action yet, so it is a banner ({@link nowBanners}).
 */
export function nowAlarms(overview: EngineOverview): NowAlarm[] {
  const { banner } = overview
  const alarms: NowAlarm[] = []
  if (banner.todayUsd >= banner.budgetUsd) {
    alarms.push({ kind: `budget`, todayUsd: banner.todayUsd, budgetUsd: banner.budgetUsd })
  }
  const since = Date.parse(banner.now) - FAILED_ALARM_MS
  for (const run of banner.runs) {
    if (!FAILED_STATUSES.includes(run.status) || Date.parse(run.startedAt) < since) continue
    alarms.push({ kind: `failed`, ...run })
  }
  return alarms
}

/** One warning banner: the lead's pause, or how far the "Needs you" list can be trusted. */
export type NowBanner =
  | { kind: `paused`; reason: string }
  | { kind: `stale`; checkedAt: string }
  | { kind: `unread`; repo: string }

/**
 * The warnings under the alarms: the lead's pause with its reason (no button: nothing resumes the
 * lead yet), the newest GitHub check older than {@link STALE_CHECK_MS}, then one per repository
 * the last check could not read. A list never checked has no stale banner.
 */
export function nowBanners(overview: EngineOverview): NowBanner[] {
  const { checkedAt, failures } = overview.waiting
  const { paused } = overview.banner
  const stale = checkedAt !== null &&
    Date.parse(overview.now) - Date.parse(checkedAt) > STALE_CHECK_MS
  return [
    ...(paused !== null ? [{ kind: `paused` as const, reason: paused }] : []),
    ...(stale ? [{ kind: `stale` as const, checkedAt: checkedAt! }] : []),
    ...failures.map((failure) => ({ kind: `unread` as const, repo: failure.repo })),
  ]
}

/** What a failed run's status means, as the run statuses table words it. */
export const FAILED_MEANING: Record<string, string> = {
  failed: `Couldn't finish the issue. 2 failed attempts block the issue.`,
  timeout: `Ran past its time limit and was stopped. Counts as a failed attempt.`,
  budget: `Reached its spending cap and was stopped. Counts as a failed attempt.`,
  turns: `Used all its turns and was stopped. Counts as a failed attempt.`,
}

/** Every fixed string of Now. */
export const NOW_TEXT = {
  title: `Now`,
  subtitle: `What runs now and what needs you`,
  loading: `Loading Now`,
  retry: `Try again`,
  error: (what: string) => `Couldn't load ${what}. Check your connection, then try again.`,
  spentToday: `Spent today`,
  merged7: `Merged per $100, 7 days`,
  budgetSpent: (used: string, cap: string) => `Today's budget is spent: ${used} of ${cap}.`,
  budgetSpentBody: `Runs already going finish. No new run starts until midnight.`,
  changeBudget: `Change budget`,
  runFailed: (name: string) => `${name} failed`,
  openRun: `Open run`,
  paused: `The lead is paused`,
  pausedBody: `No new run starts while it is paused.`,
  stale: (time: string) =>
    `Last checked GitHub at ${time}. The lead may have stopped, so this list may be out of date.`,
  unread: (repo: string) => `Couldn't read GitHub for ${repo}. Its items may be missing.`,
  runningTitle: (count: number) => `Running now · ${count}`,
  runningEmptyTitle: `Running now`,
  todaySection: `today's spend`,
  runningSection: `the runs going now`,
  nowNote: (note: string) => `Now: ${note}`,
  needsYouTitle: (count: number) => `Needs you · ${count}`,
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
  offline: (time: string) =>
    `You're offline. Showing what was running at ${time}. Live updates resume when you're back online.`,
  offlineEmpty: `You're offline. Now shows here once you're back online.`,
  reconnecting: `Live updates paused. Reconnecting…`,
  liveAgain: `Live again.`,
} as const
