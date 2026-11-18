/**
 * Reads the releases the queue section's classifier needs (`classify.ts`): the mirror's copy of the
 * old engine's, with the first pass that saw each one `failed` or `done`, read only, in one snapshot.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { DecisionKind } from "@server/engine-queue/queue.ts"
import { checked } from "@server/engine-queue/shadow-report-cli.ts"
import type { ParityRelease } from "./classify.ts"

const Rows = type({
  issue: `string`,
  stage: `string`,
  created_at: `Date`,
  updated_at: `Date`,
  failed_seen_at: `Date | null`,
  done_seen_at: `Date | null`,
  after: `string | null`,
}).array()

/**
 * Every release, oldest first, without its recipe. A `reached failed` or `reached done` row names
 * the release's issue and repository, and one written before the release existed is about an older
 * release of the issue. Of `after` only whether it is set leaves here, tested as the old engine's `if (r.after)`
 * does, so an empty text is no after-steps. Throws when the query fails or a row is unreadable.
 */
export async function readReleases(sql: postgres.Sql): Promise<ParityRelease[]> {
  return await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    const rows = checked(
      `engine_releases`,
      Rows,
      await tx`
        SELECT r.issue, r.stage, r.created_at, r.updated_at, r.after,
               MIN(d.at) FILTER (WHERE d.reason = 'release of ' || r.repo || ' reached failed')
                 AS failed_seen_at,
               MIN(d.at) FILTER (WHERE d.reason = 'release of ' || r.repo || ' reached done')
                 AS done_seen_at
          FROM engine_releases r
          LEFT JOIN tick_decisions d
            ON d.kind = ${DecisionKind.WouldReleaseStep} AND d.issue = r.issue
           AND d.at >= r.created_at
         GROUP BY r.id ORDER BY r.id`,
    )
    return rows.map((row) => ({
      issue: row.issue,
      stage: row.stage,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      failedSeenAt: row.failed_seen_at,
      doneSeenAt: row.done_seen_at,
      hasAfterSteps: Boolean(row.after),
    }))
  })
}
