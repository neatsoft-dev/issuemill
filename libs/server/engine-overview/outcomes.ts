import type postgres from "postgres"
import type { RunOutcome } from "@domain/engine"
import { RunStatus, STATUS_NAMES } from "@server/engine-runs/+lib.ts"
import { acrossSince } from "./since.ts"

/**
 * "Run outcomes, 7 days": both engines' runs that started since {@link acrossSince} and have
 * ended, counted per status name, most first, then by status.
 */
export async function readOutcomes(sql: postgres.Sql, now: Date): Promise<RunOutcome[]> {
  const since = acrossSince(now)
  const rows = await sql<RunOutcome[]>`
    SELECT status, COUNT(*)::int4 AS runs FROM (
      SELECT status FROM engine_runs WHERE started_at >= ${since} AND status != 'running'
      UNION ALL
      SELECT ${sql.json(STATUS_NAMES)} ->> status::text FROM runs
      WHERE started_at >= ${since} AND status != ${RunStatus.Running}
    ) u
    GROUP BY status ORDER BY runs DESC, status`
  return rows.map(({ status, runs }) => ({ status, runs }))
}
