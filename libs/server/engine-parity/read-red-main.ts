/**
 * Reads the red-main section's inputs (`red-main.ts`): the shadow tick's holds and releases and the
 * mirror's merge times, read only, in one snapshot.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { DecisionKind } from "@server/engine-queue/queue.ts"
import { dayEnd, dayStart } from "@server/engine-queue/shadow-report.ts"
import { checked } from "@server/engine-queue/shadow-report-cli.ts"
import {
  heldPrs,
  HOLD_LAG_MS,
  LOOKBACK_MS,
  prUrl,
  type RedMainInputs,
  releases,
} from "./red-main.ts"

const ReasonRows = type({ at: `Date`, reason: `string` }).array()

const MergeRows = type({ url: `string`, merged_at: `Date` }).array()

/**
 * The holds and releases from {@link LOOKBACK_MS} before the UTC day `day` to {@link HOLD_LAG_MS}
 * after it, and when each held PR was merged. A reason that does not read as the tick writes it is
 * skipped. Throws when a query fails or a row is unreadable.
 */
export async function readRedMain(sql: postgres.Sql, day: string): Promise<RedMainInputs> {
  const from = new Date(dayStart(day).getTime() - LOOKBACK_MS)
  const to = new Date(dayEnd(day).getTime() + HOLD_LAG_MS)
  return await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    const reasons = async (kind: DecisionKind) =>
      checked(
        `tick_decisions`,
        ReasonRows,
        await tx`
          SELECT at, reason FROM tick_decisions
           WHERE kind = ${kind} AND at >= ${from} AND at < ${to} ORDER BY at, id`,
      )
    const held = heldPrs(await reasons(DecisionKind.WouldHoldMerge))
    const released = releases(await reasons(DecisionKind.WouldRelease))
    const urls = held.map(({ pr }) => prUrl(pr))
    const rows = checked(
      `engine_pr_stats`,
      MergeRows,
      await tx`
        SELECT url, merged_at FROM engine_pr_stats
         WHERE url = ANY(${tx.array(urls)}::text[]) AND merged_at IS NOT NULL`,
    )
    const mergedAt = new Map(rows.map((row) => [row.url, row.merged_at]))
    const merges = held.flatMap(({ pr }) => {
      const at = mergedAt.get(prUrl(pr))
      return at ? [{ pr, at }] : []
    })
    return { day, held, releases: released, merges }
  })
}
