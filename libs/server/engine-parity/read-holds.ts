/**
 * Reads the load holds the queue section's classifier needs (`classify.ts`): the shadow tick's own
 * and the mirror's copy of the old engine's, read only, in one snapshot.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { dayEnd, dayStart } from "@server/engine-queue/shadow-report.ts"
import { checked } from "@server/engine-queue/shadow-report-cli.ts"
import { HOLD_MOMENT_MS, type LoadHolds } from "./classify.ts"

const NewRows = type({ tick_id: `string` }).array()

const OldRows = type({ at: `Date`, let_through: `string[] | null` }).array()

/**
 * The new engine's held passes of the UTC day `day`, and the old engine's holds from
 * {@link HOLD_MOMENT_MS} before that day to as long after it, so a hold just across midnight still
 * counts. Every signal counts as a hold. Throws when a query fails or a row is unreadable.
 */
export async function readLoadHolds(sql: postgres.Sql, day: string): Promise<LoadHolds> {
  const from = new Date(dayStart(day).getTime() - HOLD_MOMENT_MS)
  const to = new Date(dayEnd(day).getTime() + HOLD_MOMENT_MS)
  return await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    const ticks = checked(
      `tick_load_holds`,
      NewRows,
      await tx`
        SELECT tick_id::text FROM tick_load_holds
         WHERE at >= ${dayStart(day)} AND at < ${dayEnd(day)}`,
    )
    const old = checked(
      `engine_load_holds`,
      OldRows,
      await tx`
        SELECT at, let_through FROM engine_load_holds
         WHERE at >= ${from} AND at < ${to} ORDER BY at, source_rowid`,
    )
    return {
      newTicks: new Set(ticks.map((row) => row.tick_id)),
      old: old.map((row) => ({ at: row.at, letThrough: row.let_through ?? [] })),
    }
  })
}
