/**
 * The red mains the daily digest names (docs/engine-report.md, "What the report says"): each
 * repository whose `tick_red_mains` streak has held merges for over {@link RED_MAIN_REPORT_MS},
 * with how its fix issue stands in the queue.
 *
 * @module
 */
import type postgres from "postgres"
import { fixLine } from "@server/engine-queue/standstill.ts"
import { queueItem } from "@server/engine-queue/store.ts"

/** How long a red main holds merges before the digest names it: 3 hours. */
export const RED_MAIN_REPORT_MS = 3 * 3_600_000

/**
 * The red mains that began over {@link RED_MAIN_REPORT_MS} before `now`, oldest first, each with
 * its start and `fixLine`'s text, read from its fix issue's queue row: a claimed fix reads as
 * running.
 */
export async function readRedMains(
  sql: postgres.Sql,
  now: Date,
): Promise<{ since: Date; line: string }[]> {
  const rows = await sql<{ repo: string; issue: string | null; since: Date }[]>`
    SELECT repo, issue, since FROM tick_red_mains
    WHERE since < ${new Date(now.getTime() - RED_MAIN_REPORT_MS)} ORDER BY since, repo`
  const issues = rows.flatMap((row) => row.issue ? [row.issue.toLowerCase()] : [])
  const items = issues.length === 0 ? [] : (await sql`
    SELECT * FROM queue_items WHERE lower(issue) IN ${sql(issues)}`).map(queueItem)
  return rows.map(({ repo, issue, since }) => ({
    since,
    line: fixLine({ repo, issue }, items, [], []),
  }))
}
