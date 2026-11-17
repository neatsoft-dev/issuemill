import { overBudget, usdToMicros } from "./budget.ts"
import type { BannerFacts, BannerRun, EngineOverview } from "./overview.ts"

/**
 * How many things only the owner can move: the rows of Now's "Needs you" that have no answer yet.
 * The rail's count, Now's first line and its "Needs you" title all read it, so they never
 * disagree. `0` before a read.
 */
export function needsYouCount(overview: EngineOverview | null): number {
  return overview ? unansweredCount(overview.waiting.rows) : 0
}

/** How many of `rows` have no live answer: an answered row stays listed but needs nobody. */
export function unansweredCount(rows: readonly { answer: unknown }[]): number {
  return rows.filter((row) => row.answer === null).length
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Run statuses that mean the run ended badly. */
export const FAILED_STATUSES: readonly string[] = [`failed`, `timeout`, `budget`, `turns`]

/** A single run past this many dollars is worth a look. */
export const RUN_ALERT_USD = 100

/** True when a run's cost, in micros, is past {@link RUN_ALERT_USD}; exactly the limit is not. */
export const expensiveRun = (costMicros: number): boolean => costMicros > usdToMicros(RUN_ALERT_USD)

/** One line of the banner. */
export type BannerItem =
  | { kind: `paused`; reason: string }
  | { kind: `over-budget`; todayMicros: number; budgetUsd: number }
  /** A recent run that failed, cost over {@link RUN_ALERT_USD}, or both: one line per run. */
  | { kind: `run`; run: BannerRun; failed: boolean; expensive: boolean }
  | { kind: `stalls`; count: number }
  | { kind: `stale-import`; lastImport: string | null }

/** The banner: `danger` when an item stops the lead or wastes money, `warning` otherwise. */
export interface Banner {
  tone: `danger` | `warning`
  items: BannerItem[]
}

const URGENT = new Set<BannerItem[`kind`]>([`paused`, `over-budget`, `run`])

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
  if (overBudget(facts.todayMicros, facts.budgetUsd)) {
    items.push({ kind: `over-budget`, todayMicros: facts.todayMicros, budgetUsd: facts.budgetUsd })
  }
  for (const run of facts.runs.filter((run) => recent(run.startedAt))) {
    const failed = FAILED_STATUSES.includes(run.status)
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
