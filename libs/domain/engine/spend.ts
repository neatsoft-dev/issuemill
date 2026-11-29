import { type } from "arktype"
import { type DateRange, isValidDateRange, parseIsoDate } from "@spy4x/time/date"
import { addDays } from "@spy4x/time/tz"
import type { GroupLimit } from "./budget.ts"
import type { EngineDaily, EngineKpis, ProjectSpend, SlowStep, TimeLost } from "./overview.ts"

/**
 * The zone whose calendar days the engine counts in, the homelab's: `engine_local_day` in the
 * migrations, and the months the Spend page steps through.
 */
export const ENGINE_TIME_ZONE = `Asia/Ho_Chi_Minh`

/** The longest range `GET /api/engine/spend` reads, in days: two months and a little more. */
export const SPEND_RANGE_DAYS_MAX = 62

/**
 * The Spend page, as `GET /api/engine/spend` answers it. Today, the group limits' sum and the key figures are
 * anchored to `now`; the daily chart, spend by project, the slowest steps and time lost cover
 * `days`. Times are ISO strings, costs dollars except `todayMicros`.
 */
export interface EngineSpend {
  /** The moment it was read. */
  now: string
  /** The range asked for, or the current month when none was: inclusive engine days. */
  range: DateRange
  /** True when the mirror holds no run and no imported session yet. */
  empty: boolean
  /** What the lead's runs that started on today's engine day cost, in micros (millionths of a dollar). */
  todayMicros: number
  /** The sum of the daily limits of the groups that own a Claude account, in whole dollars. */
  limitsUsd: number
  /** The groups held by their daily limit, as `BannerFacts.held`. */
  held: GroupLimit[]
  /** The newest imported session time; `null` when nothing was ever imported. */
  lastImport: string | null
  /** Merged and cost over 7 and 30 days, and failed runs over 7 days, as Now reads them. */
  kpis: EngineKpis
  /** Spend per day by kind of session, for the days of `range` up to today. */
  daily: EngineDaily
  /** The {@link SPEND_SHOWN} projects whose sessions in the range cost most, most first. */
  byProject: ProjectSpend[]
  /** The {@link RANKED_SHOWN} slowest tool calls in the range, slowest first. */
  slowSteps: SlowStep[]
  /** The {@link RANKED_SHOWN} kinds of lost time in the range, most minutes first. */
  timeLost: TimeLost[]
}

/** Why a Spend read was refused: its range is not one the page can ask for. */
export type SpendErrorCode = `SPEND_RANGE_INVALID`

/** How many days `range` holds, both ends included; 0 when `to` is before `from`. */
export function dayCount(range: DateRange): number {
  return Math.max(0, (parseIsoDate(range.to) - parseIsoDate(range.from)) / 86_400_000 + 1)
}

/** Every day of `range`, oldest first. */
export function rangeDays(range: DateRange): string[] {
  return Array.from({ length: dayCount(range) }, (_, i) => addDays(range.from, i))
}

/** A real calendar day, `YYYY-MM-DD`: `2026-02-30` has the shape but is no day. */
export const Day = type(/^\d{4}-\d{2}-\d{2}$/).narrow((day, ctx) =>
  isValidDateRange({ from: day, to: day }) || ctx.mustBe(`a real day`)
)

/**
 * A range of real days, `from` not after `to`, at most `max` days with both ends included. Its
 * refusals name no field, so a caller whose fields have other names can quote them.
 */
export function dayRange(max: number) {
  return type({ from: Day, to: Day }).narrow((range, ctx) => {
    if (range.from > range.to) {
      return ctx.reject({ expected: `in order, the start not after the end`, actual: `` })
    }
    // Counted, never listed: the widest range a query can name is millions of days.
    return dayCount(range) <= max || ctx.reject({ expected: `at most ${max} days`, actual: `` })
  })
}

/**
 * The query of `GET /api/engine/spend`: `from` and `to` together, real `YYYY-MM-DD` days, `from`
 * not after `to`, at most {@link SPEND_RANGE_DAYS_MAX} days; or neither, for the current month.
 * Other keys are ignored.
 */
export const SpendQuery = type({ "from?": `never`, "to?": `never` })
  .or(dayRange(SPEND_RANGE_DAYS_MAX))

/** The range a valid {@link SpendQuery} asks for; `null` when it asks for the current month. */
export function spendRange(query: typeof SpendQuery.infer): DateRange | null {
  return query.from && query.to ? { from: query.from, to: query.to } : null
}
