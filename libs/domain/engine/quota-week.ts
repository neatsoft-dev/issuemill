/**
 * One subscription's weekly allowance in one model pool, as the dispatcher compares it with the week
 * (docs/queue-dispatch.md, "Reading the history"). Pure, so a page can update the comparison as time
 * passes with the same code the dispatcher runs.
 *
 * @module
 */
import type { Provider } from "./provider.ts"
import { WEEK_MS } from "./limit-hold.ts"
import { weekCharge, weeklyPace } from "./pace.ts"

/**
 * How long a weekly reading counts as current. Equal readings further apart also stay two stretches
 * of the history, so the gap stays visible.
 */
export const QUOTA_GAP_MS = 15 * 60_000

/** How far a weekly reading can be trusted now. */
export enum WeekState {
  /** Read within {@link QUOTA_GAP_MS}, with a reset within the next week: the dispatcher uses it. */
  Current = 1,
  /** Read longer ago, dated in the future, or of a week whose reset has passed. */
  Stale = 2,
  /** Just read, but the reset is unknown or more than a week ahead. */
  ResetUnknown = 3,
  /** No reading in the last seven days, which is not the same as 0% used. */
  Missing = 4,
}

/** One promotion interval of the current week, as ISO times. */
export interface WeekPromotion {
  start: string
  end: string
  multiplier: number
}

/** The last accepted reading of a pool and what adjusts its week. Times are ISO. */
export interface WeekReading {
  /** When the provider was last seen at this percent. */
  at: string
  /** Percent used, with its fraction. */
  percent: number
  /** When the provider said the week resets: an expected deadline, never proof of a refill. */
  resetsAt: string | null
  /** The latest confirmed refill of this week; `null` for none. */
  refillAt: string | null
  /** The week's promotions that started by the read; `null` when their terms conflict. */
  promotions: WeekPromotion[] | null
}

/** A reading compared with its week at one moment. */
export interface WeekComparison {
  state: WeekState
  /** Percent of the plain seven days gone; `null` without a plausible reset ahead. */
  elapsed: number | null
  /**
   * Percent an even pace would have used by now, counted from the confirmed refill and with
   * promotions; `null` when the dispatcher ignores the reading.
   */
  expected: number | null
  /** The dispatcher's `weeklyPace`: 0 on or ahead of pace, `null` whenever `expected` is. */
  pace: number | null
}

/** Compares `reading` (`null`: none) with its week at `now`, as the dispatcher does. */
export function compareWeek(reading: WeekReading | null, now: Date): WeekComparison {
  if (reading === null) {
    return { state: WeekState.Missing, elapsed: null, expected: null, pace: null }
  }
  const resetsAt = reading.resetsAt === null ? null : new Date(reading.resetsAt)
  const age = now.getTime() - Date.parse(reading.at)
  const left = resetsAt === null ? null : resetsAt.getTime() - now.getTime()
  const state = !(age >= 0 && age <= QUOTA_GAP_MS) || (left !== null && left <= 0)
    ? WeekState.Stale
    : left === null || left > WEEK_MS
    ? WeekState.ResetUnknown
    : WeekState.Current
  const elapsed = weekCharge(resetsAt, now)?.expected ?? null
  if (state !== WeekState.Current || reading.promotions === null) {
    return { state, elapsed, expected: null, pace: null }
  }
  const options = {
    refillAt: reading.refillAt === null ? null : new Date(reading.refillAt),
    promotions: reading.promotions.map(({ start, end, multiplier }) => ({
      start: new Date(start),
      end: new Date(end),
      multiplier,
    })),
  }
  const expected = weekCharge(resetsAt, now, options)?.expected ?? null
  return {
    state,
    elapsed,
    expected,
    pace: expected === null ? null : weeklyPace(reading.percent, resetsAt, now, options),
  }
}

/** One stretch of equal readings: seen first at `firstAt` and last at `lastAt`, ISO times. */
export interface QuotaStretch {
  firstAt: string
  lastAt: string
  /** Percent used, with its fraction. */
  percent: number
  resetsAt: string | null
  /** The provider confirmed a refill at `firstAt`. */
  refill: boolean
  /**
   * Exact last accepted observation times of completed earlier 15-minute UTC buckets in the
   * stretch. Omitted when empty or from a pre-migration stretch (`quarter_ends IS NULL`).
   */
  quarterEnds?: string[]
}

/** One subscription's allowance in one model pool, under the names the viewer may see. */
export interface QuotaPool extends WeekComparison {
  /** The visible accounts that share it, by name. Other accounts may share it unseen. */
  accounts: string[]
  provider: Provider
  /** The model pool: `all`, or Antigravity's `gemini` and `3p`. */
  pool: string
  /** What the comparison is made of, for {@link compareWeek} at a later time; `null`: missing. */
  reading: WeekReading | null
  /** The last seven days, oldest first; a gap between two stretches had no reading. */
  history: QuotaStretch[]
}

/** What `GET /api/engine/quota` answers. */
export interface QuotaPools {
  /** The server's time of every comparison, as an ISO time. */
  now: string
  pools: QuotaPool[]
}
