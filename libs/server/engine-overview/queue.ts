import type postgres from "postgres"
import type { EngineQueue } from "@domain/engine"
import { stringList } from "./json.ts"

/** How many open items the queue card lists at most. */
export const QUEUE_SHOWN = 200

/**
 * The queue: how many items have each status, and the blocked, waiting, claimed and queued items,
 * in that order and then by rank. An item's PRs are the strings of its last run's `result.prs`.
 */
export async function readQueue(sql: postgres.Sql): Promise<EngineQueue> {
  const counts = await sql<{ status: string; n: number }[]>`
    SELECT status, COUNT(*)::int4 AS n FROM engine_queue GROUP BY status ORDER BY status`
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
    LIMIT ${QUEUE_SHOWN}`
  return {
    counts: Object.fromEntries(counts.map((row) => [row.status, row.n])),
    open: open.map((row) => ({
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
