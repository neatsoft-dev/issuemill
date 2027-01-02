/**
 * Calendar-day windows and catch-up scheduling in the engine's local time zone.
 * Consecutive days share exact `[start, end)` midnight instants so DST transitions
 * (23h spring-forward, 25h fall-back) leave zero gap and zero overlap.
 *
 * @module
 */
import { addDays, isoDateInTz, zonedDateTime } from "@spy4x/time/tz"
import { engineTimeZone } from "@server/engine-settings/install.ts"

/** Default cap on historical missed days caught up in one run. */
export const DEFAULT_CATCH_UP_DAYS = 30

/**
 * Exact `[start, end)` UTC instants for `engineDate` (`YYYY-MM-DD`) in `tz`:
 * local `00:00` on `engineDate` through local `00:00` on the next calendar day.
 */
export function calendarDayBounds(
  engineDate: string,
  tz = engineTimeZone(),
): { start: Date; end: Date } {
  return {
    start: zonedDateTime(engineDate, `00:00`, tz),
    end: zonedDateTime(addDays(engineDate, 1, tz), `00:00`, tz),
  }
}

/**
 * Completed engine dates (strictly before today in `tz`) to generate on a `--store` run.
 * - `lastStoredDate === null`: returns `[yesterday]`.
 * - `lastStoredDate >= yesterday`: returns `[yesterday]` so a rerun refreshes it idempotently.
 * - Otherwise: every missed date from `lastStoredDate + 1` through `yesterday`, oldest first,
 *   capped at the most recent `maxCatchUpDays`.
 */
export function missedEngineDates(
  now: Date,
  lastStoredDate: string | null,
  tz = engineTimeZone(),
  maxCatchUpDays = DEFAULT_CATCH_UP_DAYS,
): string[] {
  const yesterday = addDays(isoDateInTz(now, tz), -1, tz)
  if (lastStoredDate === null || lastStoredDate >= yesterday) return [yesterday]
  if (maxCatchUpDays <= 0) return []
  const dates: string[] = []
  let cursor = addDays(lastStoredDate, 1, tz)
  while (cursor <= yesterday) {
    dates.push(cursor)
    cursor = addDays(cursor, 1, tz)
  }
  return dates.length > maxCatchUpDays ? dates.slice(-maxCatchUpDays) : dates
}

/**
 * Whether `engineDate` is immediately before today in `tz` (live boundary capture).
 * Only at the live boundary are current open issue counts recorded; older backfills store `null`.
 */
export function isLiveBoundary(engineDate: string, now: Date, tz = engineTimeZone()): boolean {
  return engineDate === addDays(isoDateInTz(now, tz), -1, tz)
}
