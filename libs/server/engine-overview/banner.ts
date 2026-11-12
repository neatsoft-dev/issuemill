import type postgres from "postgres"
import { type BannerFacts, dailyBudget } from "@domain/engine"
import { isoTime } from "./days.ts"
import { readRecentRuns } from "./runs.ts"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The facts the "Needs you" banner decides from: the pause, the budget, the runs and headless
 * stalls of the last 24 hours, and the newest imported session. On a project's page the runs are
 * that project's; everything else is the engine's, as on the old dashboard.
 */
export async function readBanner(
  sql: postgres.Sql,
  now: Date,
  todayUsd: number,
  project: string | null = null,
): Promise<BannerFacts> {
  const meta = await sql<{ key: string; value: string }[]>`
    SELECT key, value FROM engine_meta WHERE key IN ('paused', 'daily_budget_usd')`
  const value = (key: string) => meta.find((row) => row.key === key)?.value ?? null
  const since = new Date(now.getTime() - DAY_MS)
  // Headless runs only: a pause in the owner's own session is not the loop stalling.
  const stalls = await sql<{ toAt: Date }[]>`
    SELECT to_at AS "toAt" FROM v_stalls
    WHERE to_at >= ${since} AND kind = 'headless' ORDER BY to_at`
  // The sessions table, not v_sessions: the view sums every API call to answer.
  const [last] = await sql<{ at: Date | null }[]>`
    SELECT MAX(COALESCE(ended_at, started_at)) AS at FROM engine_sessions`
  return {
    now: now.toISOString(),
    paused: value(`paused`),
    todayUsd,
    budgetUsd: dailyBudget(value(`daily_budget_usd`)),
    runs: await readRecentRuns(sql, now, project),
    stalls: stalls.map((row) => row.toAt.toISOString()),
    lastImport: isoTime(last?.at ?? null),
  }
}
