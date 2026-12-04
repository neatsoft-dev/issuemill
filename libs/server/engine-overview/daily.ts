import type postgres from "postgres"
import { isoDateInTz, zonedDateTime } from "@spy4x/time/tz"
import { DAILY_DAYS, type EngineDaily, projectOfSlug } from "@domain/engine"
import { ENGINE_TIME_ZONE } from "@server/engine-mirror/compare.ts"
import { localDays } from "./days.ts"

/** One `v_daily_spend` sum, in micros. */
export interface DailyRow {
  day: string
  kind: string
  micros: number
}

/**
 * One amount in micros per day for each kind of session. A kind that has a row gets a series even
 * when the row's day is not in `days`; such a row adds nothing.
 */
export function dailySeries(days: readonly string[], rows: readonly DailyRow[]): EngineDaily {
  // A Map, so a kind named `__proto__` is a series like any other.
  const kinds = new Map<string, number[]>()
  for (const row of rows) {
    const series = kinds.get(row.kind) ?? days.map(() => 0)
    kinds.set(row.kind, series)
    const index = days.indexOf(row.day)
    if (index >= 0) series[index] = row.micros
  }
  return { days: [...days], kinds: Object.fromEntries(kinds) }
}

/** One session of `v_sessions` as a project's spend card reads it. */
export interface SessionSpend {
  /** The Claude Code project folder slug; `null` reads as no project of `<code root>`. */
  project: string | null
  kind: string
  startedAt: Date
  /** Micros, millionths of a dollar. */
  micros: number
}

/**
 * A project's spend per engine day and kind of session, from its sessions: a session counts when
 * its slug names `project` ({@link projectOfSlug} with `known`) and it started on one of `days`.
 * Only a kind with such a session gets a series.
 */
export function projectDailySeries(
  days: readonly string[],
  sessions: readonly SessionSpend[],
  project: string,
  known: readonly string[],
  tz = ENGINE_TIME_ZONE,
): EngineDaily {
  const kinds = new Map<string, number[]>()
  for (const session of sessions) {
    if (projectOfSlug(session.project, known) !== project) continue
    const index = days.indexOf(isoDateInTz(session.startedAt, tz))
    if (index < 0) continue
    const series = kinds.get(session.kind) ?? days.map(() => 0)
    kinds.set(session.kind, series)
    series[index] += session.micros
  }
  return { days: [...days], kinds: Object.fromEntries(kinds) }
}

/**
 * Spend per day by kind of session, for the last {@link DAILY_DAYS} engine days: of every session
 * (`v_daily_spend`), or of `project`'s, whose slugs are read with `known` project names.
 */
export async function readDaily(
  sql: postgres.Sql,
  now: Date,
  project: string | null = null,
  known: readonly string[] = [],
): Promise<EngineDaily> {
  const days = localDays(now, DAILY_DAYS)
  if (project !== null) {
    const sessions = await sql<(Omit<SessionSpend, `micros`> & { micros: string })[]>`
      SELECT project, kind, started_at AS "startedAt",
        COALESCE(ROUND(cost_usd * 1e6), 0)::int8 AS micros
      FROM v_sessions
      WHERE started_at >= ${zonedDateTime(days[0], `00:00`, ENGINE_TIME_ZONE)}
      ORDER BY started_at, id`
    const spend = sessions.map((row) => ({ ...row, micros: Number(row.micros) }))
    return projectDailySeries(days, spend, project, known)
  }
  return await readDailyIn(sql, days, null)
}

/**
 * Spend per day by kind of session (`v_daily_spend`) on `days`, from its first day to `last`
 * included; a `null` `last` has no end, as {@link readDaily} reads.
 */
export async function readDailyIn(
  sql: postgres.Sql,
  days: readonly string[],
  last: string | null = days.at(-1) ?? null,
): Promise<EngineDaily> {
  if (days.length === 0) return { days: [], kinds: {} }
  // The view's `cost_usd` is its micros over 1e6 as `float8`: rounding gives the micros back, and
  // their `int8` sum is exact where a sum of dollars would drift.
  const rows = await sql<(Omit<DailyRow, `micros`> & { micros: string })[]>`
    SELECT day, kind, COALESCE(SUM(ROUND(cost_usd * 1e6)::int8), 0)::int8 AS micros
    FROM v_daily_spend
    WHERE day >= ${days[0]} AND ${last === null ? sql`TRUE` : sql`day <= ${last}`}
    GROUP BY day, kind ORDER BY day, kind`
  return dailySeries(days, rows.map((row) => ({ ...row, micros: Number(row.micros) })))
}
