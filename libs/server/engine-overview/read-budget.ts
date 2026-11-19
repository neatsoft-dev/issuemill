/**
 * The daily budget every page shows. The owner sets it with `engine.budget.set`
 * (`@server/engine-settings/budget.ts`, docs/engine-budget.md). A tick with a live project stops at
 * this same budget; a tick with none stops at the mirrored one.
 *
 * @module
 */
import type postgres from "postgres"
import { DAILY_BUDGET_USD, dailyBudget } from "@domain/engine"

/**
 * The daily budget every page shows, in whole dollars: the one set here; else
 * {@link DAILY_BUDGET_USD} while a project is live, because the engine then ignores the mirror;
 * else the old engine's mirrored `engine_meta.daily_budget_usd` as {@link dailyBudget} reads it.
 */
export async function readBudget(sql: postgres.Sql): Promise<number> {
  const [row] = await sql<{ own: number | null; live: boolean; mirrored: string | null }[]>`
    SELECT (SELECT usd FROM daily_budget) AS own,
      EXISTS (SELECT 1 FROM queue_projects WHERE NOT shadow) AS live,
      (SELECT value FROM engine_meta WHERE key = 'daily_budget_usd') AS mirrored`
  return row.own ?? (row.live ? DAILY_BUDGET_USD : dailyBudget(row.mirrored))
}
