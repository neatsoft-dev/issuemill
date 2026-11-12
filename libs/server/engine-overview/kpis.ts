import type postgres from "postgres"
import type { EngineKpis } from "@domain/engine"
import { localDayBounds, localDays } from "./days.ts"

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/**
 * What the lead's runs that started on today's engine day cost, in dollars: the sum the old
 * engine stops the loop on. Interactive sessions do not count.
 */
export async function readTodayUsd(sql: postgres.Sql, now: Date): Promise<number> {
  const { start, end } = localDayBounds(now)
  const [row] = await sql<{ usd: number | null }[]>`
    SELECT SUM(cost_micros)::float8 / 1e6 AS usd FROM engine_runs
    WHERE started_at >= ${start} AND started_at < ${end}`
  return row?.usd ?? 0
}

/**
 * The key figures: merged issues and spend over 7 and 30 engine days (`v_goal`), runs started
 * today, runs running now, and runs that ended badly in the last 7 × 24 hours.
 */
export async function readKpis(sql: postgres.Sql, now: Date): Promise<EngineKpis> {
  const days = localDays(now, 30)
  const [goal] = await sql<{ merged7: number; cost7: number; merged30: number; cost30: number }[]>`
    SELECT
      COALESCE(SUM(merged_issues) FILTER (WHERE day >= ${days[23]}), 0)::float8 AS merged7,
      COALESCE(SUM(cost_usd) FILTER (WHERE day >= ${days[23]}), 0)::float8 AS cost7,
      COALESCE(SUM(merged_issues), 0)::float8 AS merged30,
      COALESCE(SUM(cost_usd), 0)::float8 AS cost30
    FROM v_goal WHERE day >= ${days[0]}`
  const [runs] = await sql<{ today: number; running: number; failed: number }[]>`
    SELECT
      COUNT(*) FILTER (WHERE started_at >= ${localDayBounds(now).start})::int4 AS today,
      COUNT(*) FILTER (WHERE status = 'running')::int4 AS running,
      COUNT(*) FILTER (WHERE started_at >= ${new Date(now.getTime() - WEEK_MS)}
        AND status IN ('failed', 'timeout', 'budget', 'turns'))::int4 AS failed
    FROM engine_runs`
  return {
    merged7: goal.merged7,
    cost7: goal.cost7,
    merged30: goal.merged30,
    cost30: goal.cost30,
    runsToday: runs.today,
    runningNow: runs.running,
    failed7: runs.failed,
  }
}
