import type postgres from "postgres"
import type { RunOutcome } from "@domain/engine"
import { acrossSince } from "./since.ts"

/**
 * "Run outcomes, 7 days": the runs that started since {@link acrossSince} and have ended, counted
 * per status, most first, then by status.
 */
export async function readOutcomes(sql: postgres.Sql, now: Date): Promise<RunOutcome[]> {
  const rows = await sql<RunOutcome[]>`
    SELECT status, COUNT(*)::int4 AS runs FROM engine_runs
    WHERE started_at >= ${acrossSince(now)} AND status != 'running'
    GROUP BY status ORDER BY runs DESC, status`
  return rows.map(({ status, runs }) => ({ status, runs }))
}
