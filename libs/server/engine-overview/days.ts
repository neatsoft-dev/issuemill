/**
 * The engine's calendar days. The old engine counts days in its own time zone, so every bound here
 * is computed in the installation's zone ({@link engineTimeZone}), whatever the server's zone is.
 *
 * @module
 */
import { addDays, isoDateInTz, zonedDateTime } from "@spy4x/time/tz"
import { engineTimeZone } from "@server/engine-settings/install.ts"

/** The `count` engine days that end today, oldest first, as `YYYY-MM-DD`. */
export function localDays(now: Date, count: number, tz = engineTimeZone()): string[] {
  const today = isoDateInTz(now, tz)
  return Array.from({ length: count }, (_, i) => addDays(today, i - (count - 1), tz))
}

/** The first instant of the engine day that holds `now`, and the first of the next one. */
export function localDayBounds(now: Date, tz = engineTimeZone()): { start: Date; end: Date } {
  const today = isoDateInTz(now, tz)
  return {
    start: zonedDateTime(today, `00:00`, tz),
    end: zonedDateTime(addDays(today, 1, tz), `00:00`, tz),
  }
}

/** `value`, a Postgres time, as an ISO string; `null` stays `null`. */
export function isoTime(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString()
}
