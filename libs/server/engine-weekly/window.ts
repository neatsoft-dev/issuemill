/**
 * Computes the previous calendar week's bounds (Monday through Sunday) in the installation's
 * time zone, returning both the ISO dates and the exact UTC timestamps for database queries.
 *
 * @module
 */
import { addDays, isoDateInTz, zonedDateTime } from "@spy4x/time/tz"
import { engineTimeZone } from "@server/engine-settings/install.ts"

/** Calendar dates and exact UTC instants covering one Monday–Sunday week. */
export interface WeekBounds {
  /** Monday of the covered week (`YYYY-MM-DD`, in `tz`). */
  weekStart: string
  /** Sunday of the covered week (`YYYY-MM-DD`, in `tz`). */
  weekEnd: string
  /** Exact UTC start instant (Monday `00:00` in `tz`, inclusive). */
  since: Date
  /** Exact UTC end instant (following Monday `00:00` in `tz`, exclusive). */
  until: Date
}

/**
 * Returns the previous full Monday–Sunday week before `now` in `tz` (defaults to
 * {@link engineTimeZone}). Calling on any day from Monday through Sunday returns the week that
 * ended on the most recent Sunday before that Monday.
 */
export function previousWeekBounds(now: Date, tz = engineTimeZone()): WeekBounds {
  const today = isoDateInTz(now, tz)
  const [y, m, d] = today.split(`-`).map(Number)
  // UTC day-of-week of the calendar date: 0 = Sun, 1 = Mon, ..., 6 = Sat.
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  const daysSinceMonday = (dow + 6) % 7
  const thisMonday = addDays(today, -daysSinceMonday, tz)
  const weekStart = addDays(thisMonday, -7, tz)
  const weekEnd = addDays(thisMonday, -1, tz)
  return {
    weekStart,
    weekEnd,
    since: zonedDateTime(weekStart, `00:00`, tz),
    until: zonedDateTime(thisMonday, `00:00`, tz),
  }
}
