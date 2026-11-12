import type postgres from "postgres"
import { DAILY_DAYS, type EngineDaily } from "@domain/engine"
import { localDays } from "./days.ts"

/** One `v_daily_spend` sum. */
export interface DailyRow {
  day: string
  kind: string
  usd: number
}

/**
 * One dollar amount per day for each kind of session. A kind that has a row gets a series even
 * when the row's day is not in `days`; such a row adds nothing.
 */
export function dailySeries(days: readonly string[], rows: readonly DailyRow[]): EngineDaily {
  // A Map, so a kind named `__proto__` is a series like any other.
  const kinds = new Map<string, number[]>()
  for (const row of rows) {
    const series = kinds.get(row.kind) ?? days.map(() => 0)
    kinds.set(row.kind, series)
    const index = days.indexOf(row.day)
    if (index >= 0) series[index] = row.usd
  }
  return { days: [...days], kinds: Object.fromEntries(kinds) }
}

/** Spend per day by kind of session, for the last {@link DAILY_DAYS} engine days. */
export async function readDaily(sql: postgres.Sql, now: Date): Promise<EngineDaily> {
  const days = localDays(now, DAILY_DAYS)
  const rows = await sql<DailyRow[]>`
    SELECT day, kind, SUM(cost_usd)::float8 AS usd FROM v_daily_spend
    WHERE day >= ${days[0]} GROUP BY day, kind ORDER BY day, kind`
  return dailySeries(days, rows)
}
