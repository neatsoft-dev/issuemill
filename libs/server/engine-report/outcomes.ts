/**
 * How the report counts lead runs and follow-up runs, ported from the old engine's `src/outcomes.ts`
 * and `src/follow-ups.ts`: the same facts give the same text. Pure: no I/O.
 *
 * @module
 */

/** A lead run's outcomes, in the order every count shows them. */
export const OUTCOMES = [`done`, `handed`, `parked`, `waiting`, `blocked`] as const

/** One of {@link OUTCOMES}. */
export type OutcomeKey = typeof OUTCOMES[number]

/** How many lead runs ended in each outcome. */
export type OutcomeCounts = Record<OutcomeKey, number>

/** Each outcome as a count line names it. */
export const OUTCOME_WORDS: Record<OutcomeKey, string> = {
  done: `done`,
  handed: `handed to merge`,
  parked: `parked with work left`,
  waiting: `waiting`,
  blocked: `blocked`,
}

/**
 * True when a run ended parked and the raw `merge` of its answer is a non-empty array, whatever
 * its elements are: the old rule and `v_goal` count malformed entries too.
 */
export function isHanded(status: string, result: unknown): boolean {
  if (status !== `parked` || typeof result !== `object` || result === null) return false
  const merge = (result as { merge?: unknown }).merge
  return Array.isArray(merge) && merge.length > 0
}

/** Counts of each outcome among `outcomes`; any other status counts in none. */
export function countOutcomes(outcomes: Iterable<string>): OutcomeCounts {
  const counts: OutcomeCounts = { done: 0, handed: 0, parked: 0, waiting: 0, blocked: 0 }
  for (const outcome of outcomes) {
    if (Object.hasOwn(counts, outcome)) counts[outcome as OutcomeKey]++
  }
  return counts
}

/** "3 done, 12 handed to merge, 1 parked with work left, 0 waiting, 0 blocked": every outcome. */
export const outcomesLine = (counts: OutcomeCounts): string =>
  OUTCOMES.map((key) => `${counts[key]} ${OUTCOME_WORDS[key]}`).join(`, `)

/** One follow-up run of a report's window. */
export interface FollowUpRun {
  cause: string
  costMicros: number | null
  /** Minutes from the end of the issue's previous top-level lead run; null when it had none. */
  waitMinutes: number | null
}

/** The follow-up runs of one cause. */
export interface FollowUpGroup {
  cause: string
  count: number
  costMicros: number
  /** The median wait in whole minutes over the runs that have one; null when none has. */
  waitMinutes: number | null
}

/** `runs` grouped by cause, most expensive first. */
export function followUpGroups(runs: FollowUpRun[]): FollowUpGroup[] {
  const by = Map.groupBy(runs, (run) => run.cause)
  return [...by].map(([cause, group]) => {
    const waits = group.flatMap((run) => run.waitMinutes ?? []).sort((a, b) => a - b)
    const mid = waits.length / 2
    const median = waits.length % 2 ? waits[Math.floor(mid)] : (waits[mid - 1] + waits[mid]) / 2
    return {
      cause,
      count: group.length,
      costMicros: group.reduce((sum, run) => sum + (run.costMicros ?? 0), 0),
      waitMinutes: waits.length ? Math.round(median) : null,
    }
  }).sort((a, b) => b.costMicros - a.costMicros)
}

/** "merge 4 ($3.10, median wait 12 min), conflict 2 ($1.05)": each group in its order. */
export const followUpsLine = (groups: FollowUpGroup[]): string =>
  groups.map((group) => {
    const wait = group.waitMinutes === null ? `` : `, median wait ${group.waitMinutes} min`
    return `${group.cause} ${group.count} ($${(group.costMicros / 1e6).toFixed(2)}${wait})`
  }).join(`, `)
