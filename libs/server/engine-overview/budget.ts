/**
 * The daily budget set from the API (docs/engine-budget.md): stored in
 * this instance's own one-row `daily_budget`, never in the mirrored `engine_meta`, which the mirror
 * overwrites, and never in the old engine's file. Pages read the effective budget through
 * {@link readBudget}; the dispatcher and the tick do not.
 *
 * @module
 */
import type postgres from "postgres"
import { BUDGET_SET_EVENT, type BudgetChange, dailyBudget } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import type { ProjectActor } from "./add-project.ts"
import { readTodayMicros } from "./kpis.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetBudgetOutcome =
  | { outcome: `set` | `unchanged`; change: BudgetChange }
  | { outcome: `changed`; current: number }

/** The audit row's `entity_type`. */
export const BUDGET_ENTITY = `engine`

/** Any number, so two sets run one after the other. */
const BUDGET_LOCK = 4_900_204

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

/**
 * Sets the daily budget to `value` when the budget now is `expected`, in one transaction with its
 * `engine.budget_set` audit row (`{ old, new }`) and a change notice that refreshes open
 * dashboards. A budget that is not `expected` any more is `changed` with the budget now; a `value`
 * equal to the budget now is `unchanged`. Neither writes anything, so a retried set logs once. Two
 * sets take one lock, so the second reads the first's value. `value` must be a valid budget
 * already.
 */
export async function setBudget(
  sql: postgres.Sql,
  value: number,
  expected: number,
  actor: ProjectActor,
  now: Date,
): Promise<SetBudgetOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${BUDGET_LOCK})`
    const current = await readBudget(db)
    if (current !== expected) return { outcome: `changed`, current }
    const change = {
      budgetUsd: value,
      previous: current,
      todayMicros: await readTodayMicros(db, now),
    }
    if (value === current) return { outcome: `unchanged`, change }
    await db`
      INSERT INTO daily_budget (usd, updated_by) VALUES (${value}, ${actor.userId})
      ON CONFLICT (id) DO UPDATE
        SET usd = EXCLUDED.usd, updated_by = EXCLUDED.updated_by, updated_at = now()`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${BUDGET_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${BUDGET_ENTITY},
        ${db.json({ old: current, new: value })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetBudgetOutcome
}
