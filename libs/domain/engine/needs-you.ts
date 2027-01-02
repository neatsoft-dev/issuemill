import { type GroupLimit, usdToMicros } from "./budget.ts"
import type { BannerFacts, BannerRun, EngineOverview, WaitingRow } from "./overview.ts"

/** Which section of the Needs you page a row belongs to. */
export type NeedsYouGroup = `do-first` | `when-you-can`

const DO_FIRST_KINDS: ReadonlySet<string> = new Set([
  `decision`,
  `question`,
  `blocked`,
  `gate-failed`,
  `no-green-check`,
  `injection`,
])

/**
 * Classifies a waiting row as `"do-first"` (stops work or needs a judgment) or `"when-you-can"`
 * (everything else: `action`, `manual`, `outside`, `info`).
 */
export function needsYouGroup(row: Pick<WaitingRow, `kind`>): NeedsYouGroup {
  return DO_FIRST_KINDS.has(row.kind) ? `do-first` : `when-you-can`
}

/** How many unanswered rows belong to "Do first". */
export function doFirstCount(rows: readonly Pick<WaitingRow, `kind` | `answer`>[]): number {
  return rows.filter((row) => row.answer === null && needsYouGroup(row) === `do-first`).length
}

/** How many unanswered rows belong to "When you can". */
export function whenYouCanCount(rows: readonly Pick<WaitingRow, `kind` | `answer`>[]): number {
  return rows.filter((row) => row.answer === null && needsYouGroup(row) === `when-you-can`).length
}

/** How many alarms belong on Now's badge: held groups plus sign-in jobs. `0` before a read. */
export function nowAlarmCount(overview: EngineOverview | null): number {
  if (!overview) return 0
  return heldGroups(overview.banner).length + (overview.signIns?.length ?? 0)
}

/**
 * Splits `rows` into "Do first" then "When you can", oldest first within each group
 * (`Date.parse(a.since) - Date.parse(b.since)`).
 */
export function needsYouOrder<T extends Pick<WaitingRow, `kind` | `since`>>(
  rows: readonly T[],
): { doFirst: T[]; whenYouCan: T[] } {
  const byAge = (a: T, b: T) => Date.parse(a.since) - Date.parse(b.since)
  const doFirst: T[] = []
  const whenYouCan: T[] = []
  for (const row of rows) {
    if (needsYouGroup(row) === `do-first`) doFirst.push(row)
    else whenYouCan.push(row)
  }
  doFirst.sort(byAge)
  whenYouCan.sort(byAge)
  return { doFirst, whenYouCan }
}

/**
 * How many things only the owner can move: the rows of Now's "Needs you" that have no answer yet,
 * plus each sign-in and each group held by its daily limit (`BannerFacts.held`). The rail's count and Now's first
 * line both read it, so they never disagree; Now's "Needs you" title counts only its own rows
 * ({@link unansweredCount}), since a held group is none of them. `0` before a read.
 */
export function needsYouCount(overview: EngineOverview | null): number {
  if (!overview) return 0
  return unansweredCount(overview.waiting.rows) + nowAlarmCount(overview)
}

/**
 * The groups held by their daily limit in `facts` (`BannerFacts.held`, `EngineSpend.held`). A
 * device's copy saved before the field existed has none, rather than breaking the page it shows.
 */
export const heldGroups = (facts: { held?: GroupLimit[] } | null): GroupLimit[] => facts?.held ?? []

/** How many of `rows` have no live answer: an answered row stays listed but needs nobody. */
export function unansweredCount(rows: readonly { answer: unknown }[]): number {
  return rows.filter((row) => row.answer === null).length
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Run statuses that mean the run ended badly. */
export const FAILED_STATUSES: readonly string[] = [`failed`, `timeout`, `budget`, `turns`]

/** A provider refusal also stops an issue-less job, without counting an issue attempt. */
export const failedJob = (run: { issue: string | null; status: string }): boolean =>
  run.issue === null && (run.status === `limited` || FAILED_STATUSES.includes(run.status))

/** A single run past this many dollars is worth a look. */
export const RUN_ALERT_USD = 100

/** True when a run's cost, in micros, is past {@link RUN_ALERT_USD}; exactly the limit is not. */
export const expensiveRun = (costMicros: number): boolean => costMicros > usdToMicros(RUN_ALERT_USD)

/** One line of the banner. */
export type BannerItem =
  | { kind: `paused`; reason: string }
  /** A recent run that failed, cost over {@link RUN_ALERT_USD}, or both: one line per run. */
  | { kind: `run`; run: BannerRun; failed: boolean; expensive: boolean }
  | { kind: `stalls`; count: number }
  | { kind: `stale-import`; lastImport: string | null }

/** The banner: `danger` when an item stops the lead or wastes money, `warning` otherwise. */
export interface Banner {
  tone: `danger` | `warning`
  items: BannerItem[]
}

const URGENT = new Set<BannerItem[`kind`]>([`paused`, `run`])

/**
 * What needs the owner, most urgent first; `null` when nothing does. Runs count when they started
 * in the last 24 hours, stalls when they ended in the last 24 hours. An import older than a day, or
 * none at all, is stale.
 */
export function needsYou(facts: BannerFacts): Banner | null {
  const since = Date.parse(facts.now) - DAY_MS
  const recent = (iso: string) => Date.parse(iso) >= since
  const items: BannerItem[] = []
  if (facts.paused !== null) items.push({ kind: `paused`, reason: facts.paused })
  for (const run of facts.runs.filter((run) => recent(run.startedAt))) {
    const failed = run.issue !== null && FAILED_STATUSES.includes(run.status)
    const expensive = expensiveRun(run.costMicros)
    if (failed || expensive) items.push({ kind: `run`, run, failed, expensive })
  }
  const stalls = facts.stalls.filter(recent).length
  if (stalls > 0) items.push({ kind: `stalls`, count: stalls })
  if (facts.lastImport === null || !recent(facts.lastImport)) {
    items.push({ kind: `stale-import`, lastImport: facts.lastImport })
  }
  if (items.length === 0) return null
  return { tone: items.some((item) => URGENT.has(item.kind)) ? `danger` : `warning`, items }
}
