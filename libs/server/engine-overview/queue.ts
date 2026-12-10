import type postgres from "postgres"
import { type EngineQueue, projectOf, type QueueBlocker } from "@domain/engine"
import { stringList } from "./json.ts"

/** How many open items the queue card lists at most. */
export const QUEUE_SHOWN = 200

/** How many "blocked by" links one queue read takes at most. */
export const BLOCKERS_READ = 1000

/**
 * The queue, of `project` when given: how many items have each status, and the blocked, waiting,
 * claimed and queued items, in that order and then by rank, at most `shown` ({@link QUEUE_SHOWN}
 * for the queue card; `null` lists every one, as the MCP `queue` tool does). An item's project is
 * its issue's repository; its PRs are the strings of its last run's `result.prs`; its blockers
 * are its open "blocked by" links ({@link readBlockers}).
 */
export async function readQueue(
  sql: postgres.Sql,
  project: string | null = null,
  shown: number | null = QUEUE_SHOWN,
): Promise<EngineQueue> {
  const mine = (issue: string) => project === null || projectOf(issue, ``, ``) === project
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
      source: string
      reason: string | null
      attempts: number
      waitsOn: unknown
      prs: unknown
    }[]
  >`
    SELECT q.issue, q.title, q.status, q.source, q.reason, q.attempts, q.waits_on AS "waitsOn",
      r.result -> 'prs' AS prs
    FROM engine_queue q LEFT JOIN engine_runs r ON r.id = q.run_id
    WHERE q.status IN ('blocked', 'waiting', 'claimed', 'queued')
    ORDER BY CASE q.status WHEN 'blocked' THEN 0 WHEN 'waiting' THEN 1 WHEN 'claimed' THEN 2
      ELSE 3 END, q.rank, q.issue
    LIMIT ${project === null ? shown : null}`
  const listed = open.filter((row) => mine(row.issue)).slice(0, shown ?? undefined)
  const blockers = await readBlockers(sql, listed.map((row) => row.issue))
  return {
    counts: Object.fromEntries(counts),
    open: listed.map((row) => ({
      issue: row.issue,
      title: row.title,
      status: row.status,
      source: row.source,
      reason: row.reason,
      attempts: row.attempts,
      prs: stringList(row.prs),
      waitsOn: stringList(row.waitsOn),
      blockers: blockers.get(row.issue.toLowerCase()) ?? [],
    })),
  }
}

/**
 * The open "blocked by" links of `issues`, keyed by the lower-cased issue, each list by issue: the
 * mirror's `engine_issue_links` (an unknown `open` counts as open) and the new engine's
 * `issue_links`, at most {@link BLOCKERS_READ} rows. Issues compare without letter case, so a pair
 * in both tables or in two cases is one blocker, with a title when either row has one.
 */
async function readBlockers(
  sql: postgres.Sql,
  issues: string[],
): Promise<Map<string, QueueBlocker[]>> {
  const out = new Map<string, QueueBlocker[]>()
  if (issues.length === 0) return out
  const keys = sql.array([...new Set(issues.map((issue) => issue.toLowerCase()))])
  const rows = await sql<{ from: string; to: string; title: string | null }[]>`
    SELECT "from", "to", title FROM (
      SELECT from_issue AS "from", to_issue AS "to", title FROM engine_issue_links
       WHERE kind = 'blocked_by' AND open IS NOT FALSE AND lower(from_issue) = ANY(${keys}::text[])
      UNION ALL
      SELECT from_issue, to_issue, title FROM issue_links
       WHERE kind = 'blocked_by' AND open AND lower(from_issue) = ANY(${keys}::text[])
    ) u ORDER BY lower("from"), lower("to"), title IS NULL, "to" COLLATE "C"
    LIMIT ${BLOCKERS_READ}`
  const seen = new Set<string>()
  for (const row of rows) {
    const from = row.from.toLowerCase()
    const pair = `${from} ${row.to.toLowerCase()}`
    if (seen.has(pair)) continue
    seen.add(pair)
    out.set(from, [...out.get(from) ?? [], { issue: row.to, title: row.title }])
  }
  return out
}
