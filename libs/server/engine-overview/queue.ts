import type postgres from "postgres"
import { type EngineQueue, projectOf } from "@domain/engine"
import { stringList } from "./json.ts"

/** How many open items the queue card lists at most. */
export const QUEUE_SHOWN = 200

/**
 * The queue, of `project` when given: how many items have each status, and the blocked, waiting,
 * claimed and queued items, in that order and then by rank, at most `shown` ({@link QUEUE_SHOWN}
 * for the queue card; `null` lists every one, as the MCP `queue` tool does). An item's project is
 * its issue's repository; its PRs are the strings of its last run's `result.prs`.
 */
export async function readQueue(
  sql: postgres.Sql,
  project: string | null = null,
  shown: number | null = QUEUE_SHOWN,
): Promise<EngineQueue> {
  const mine = (issue: string) => project === null || projectOf(issue, ``) === project
  const counts = (await sql<{ issue: string; status: string }[]>`
    SELECT issue, status FROM engine_queue ORDER BY status, issue`).filter((row) => mine(row.issue))
    .reduce<Map<string, number>>(
      (sums, row) => sums.set(row.status, (sums.get(row.status) ?? 0) + 1),
      new Map(),
    )
  const open = await sql<
    {
      issue: string
      title: string
      status: string
      reason: string | null
      attempts: number
      waitsOn: unknown
      prs: unknown
    }[]
  >`
    SELECT q.issue, q.title, q.status, q.reason, q.attempts, q.waits_on AS "waitsOn",
      r.result -> 'prs' AS prs
    FROM engine_queue q LEFT JOIN engine_runs r ON r.id = q.run_id
    WHERE q.status IN ('blocked', 'waiting', 'claimed', 'queued')
    ORDER BY CASE q.status WHEN 'blocked' THEN 0 WHEN 'waiting' THEN 1 WHEN 'claimed' THEN 2
      ELSE 3 END, q.rank, q.issue
    LIMIT ${project === null ? shown : null}`
  return {
    counts: Object.fromEntries(counts),
    open: open.filter((row) => mine(row.issue)).slice(0, shown ?? undefined).map((row) => ({
      issue: row.issue,
      title: row.title,
      status: row.status,
      reason: row.reason,
      attempts: row.attempts,
      prs: stringList(row.prs),
      waitsOn: stringList(row.waitsOn),
    })),
  }
}
