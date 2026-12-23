import type postgres from "postgres"
import type { EngineDaily } from "@domain/engine"
import { dailySeries } from "@server/engine-overview/daily.ts"

/**
 * The daily series `v_daily_spend` gives for `days` up to `last` included (`null`: no end): the
 * sums the overview's daily spend must equal, read the slow way, from every API call.
 */
export async function viewDaily(
  sql: postgres.Sql,
  days: readonly string[],
  last: string | null,
): Promise<EngineDaily> {
  const rows = await sql<{ day: string; kind: string; micros: string }[]>`
    SELECT day, kind, COALESCE(ROUND(cost_usd * 1e6), 0)::int8 AS micros FROM v_daily_spend
    WHERE day >= ${days[0]} AND (${last}::text IS NULL OR day <= ${last})`
  return dailySeries(days, rows.map((row) => ({ ...row, micros: Number(row.micros) })))
}
