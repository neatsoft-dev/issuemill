/**
 * The daily budget every page shows. The owner sets it with `engine.budget.set`
 * (`@server/engine-settings/budget.ts`, docs/engine-budget.md); the dispatcher and the tick do not
 * read it.
 *
 * @module
 */
import type postgres from "postgres"
import { dailyBudget } from "@domain/engine"

/**
 * The daily budget every page shows, in whole dollars: the one set here, else the old engine's
 * mirrored `engine_meta.daily_budget_usd` as {@link dailyBudget} reads it.
 */
export async function readBudget(sql: postgres.Sql): Promise<number> {
  const [row] = await sql<{ own: number | null; mirrored: string | null }[]>`
    SELECT (SELECT usd FROM daily_budget) AS own,
      (SELECT value FROM engine_meta WHERE key = 'daily_budget_usd') AS mirrored`
  return row.own ?? dailyBudget(row.mirrored)
}
