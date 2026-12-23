/**
 * The engine days with no retro that the daily digest names (docs/engine-report.md, "What the
 * report says").
 *
 * @module
 */
import type postgres from "postgres"
import { isoDateInTz } from "@spy4x/time/tz"
import { countedRetro } from "@server/engine-lessons/retro.ts"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { engineTimeZone } from "@server/engine-settings/install.ts"

/**
 * The engine days that ended after `since` and at or before `now` with no counted retro
 * ({@link countedRetro}) started in them, oldest first, as `YYYY-MM-DD`. A day with no counted
 * retro before it is left out, so an installation that never ran one is not told of it.
 */
export async function readMissedRetros(
  sql: postgres.Sql,
  since: Date,
  now: Date,
): Promise<string[]> {
  const tz = engineTimeZone()
  let day = localDayBounds(since, tz)
  const [{ first }] = await sql<{ first: Date | null }[]>`
    SELECT MIN(started_at) AS first FROM runs WHERE ${countedRetro(sql)}`
  if (!first) return []
  const rows = await sql<{ at: Date }[]>`
    SELECT started_at AS at FROM runs WHERE ${countedRetro(sql)} AND started_at >= ${day.start}`
  const ran = new Set(rows.map((row) => isoDateInTz(row.at, tz)))
  const missed: string[] = []
  for (; day.end <= now; day = localDayBounds(day.end, tz)) {
    const date = isoDateInTz(day.start, tz)
    if (first < day.start && !ran.has(date)) missed.push(date)
  }
  return missed
}
