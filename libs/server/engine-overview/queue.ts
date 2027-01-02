import type postgres from "postgres"
import { type EngineQueue, projectOf, type QueueBlocker } from "@domain/engine"
import { liveProjects, QueueStatus } from "@server/engine-queue/+lib.ts"
import { stringList } from "./json.ts"
import { EMPTY_PROJECT_ALIASES, type ProjectAliases } from "./project-aliases.ts"

/** How many open items the queue card lists at most. */
export const QUEUE_SHOWN = 200

/** How many "blocked by" links one queue read takes at most. */
export const BLOCKERS_READ = 1000

/** Each new-engine queue status by its number, named as the old engine's `engine_queue` names it. */
const STATUS_NAMES: Record<QueueStatus, string> = {
  [QueueStatus.Queued]: `queued`,
  [QueueStatus.Waiting]: `waiting`,
  [QueueStatus.Dropped]: `dropped`,
  [QueueStatus.Claimed]: `claimed`,
  [QueueStatus.Blocked]: `blocked`,
  [QueueStatus.Done]: `done`,
}

/** An issue's repository name, as {@link projectOf} reads it from the issue alone. */
const REPO_OF_ISSUE = String.raw`^[\w.-]+/([\w.-]+)#\d+$`

/**
 * Every queue item of the engine that plans its project, as a subquery `q` with the old engine's
 * columns and status names: the new engine's `queue_items` of the live projects (`queue_projects`
 * off shadow mode), and the mirrored `engine_queue` of every other project. Each item's `prs` is
 * its last run's `result.prs`.
 */
export function queueRows(sql: postgres.Sql): postgres.PendingQuery<postgres.Row[]> {
  return sql`(
    SELECT q.issue, q.title, q.status, q.source, q.reason, NULL::text AS skip_reason, q.attempts,
      q.waits_on, q.rank, r.result -> 'prs' AS prs, FALSE AS own
    FROM engine_queue q LEFT JOIN engine_runs r ON r.id = q.run_id
    WHERE NOT EXISTS (SELECT 1 FROM queue_projects p
      WHERE NOT p.shadow AND p.project = substring(q.issue FROM ${REPO_OF_ISSUE}))
    UNION ALL
    SELECT i.issue, i.title, ${sql.json(STATUS_NAMES)} ->> i.status::text, i.source, i.reason,
      i.skip_reason, i.attempts, to_jsonb(i.waits_on), i.rank, r.result -> 'prs', TRUE AS own
    FROM queue_items i JOIN queue_projects p ON p.project = i.project AND NOT p.shadow
      LEFT JOIN runs r ON r.id = i.run_id) q`
}

/**
 * The queue ({@link queueRows}), of `project` when given: how many items have each status, and
 * the blocked, waiting, claimed and queued items, in that order and then by rank, at most `shown`
 * ({@link QUEUE_SHOWN} for the queue card, `null` for every open item), and, when `sees` is given,
 * of the projects it lets through only, counts included.
 * An item's project is its issue's repository; its PRs are the strings of its last run's
 * `result.prs`; its blockers are its open "blocked by" links ({@link readBlockers}).
 */
export async function readQueue(
  sql: postgres.Sql,
  project: string | null = null,
  shown: number | null = QUEUE_SHOWN,
  sees?: (project: string) => boolean,
  aliases: ProjectAliases = EMPTY_PROJECT_ALIASES,
): Promise<EngineQueue> {
  const live = await liveProjects(sql)
  const target = project === null ? null : aliases.ownerOf(project)
  const mine = (issue: string, own: boolean) => {
    const of = aliases.ownerOf(projectOf(issue, ``, ``))
    return (own || !live.has(of)) && (target === null || of === target) &&
      (sees === undefined || sees(of))
  }
  const counts = (await sql<{ issue: string; status: string; own: boolean }[]>`
    SELECT issue, status, own FROM ${queueRows(sql)} ORDER BY status, issue`)
    .filter((row) => mine(row.issue, row.own))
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
      skipReason: string | null
      attempts: number
      waitsOn: unknown
      prs: unknown
      own: boolean
    }[]
  >`
    SELECT q.issue, q.title, q.status, q.source, q.reason, q.skip_reason AS "skipReason", q.attempts,
      q.waits_on AS "waitsOn", q.prs, q.own
    FROM ${queueRows(sql)}
    WHERE q.status IN ('blocked', 'waiting', 'claimed', 'queued')
    ORDER BY CASE q.status WHEN 'blocked' THEN 0 WHEN 'waiting' THEN 1 WHEN 'claimed' THEN 2
      ELSE 3 END, q.rank, q.issue`
  const listed = open.filter((row) => mine(row.issue, row.own)).slice(0, shown ?? undefined)
  const blockers = await readBlockers(sql, listed.map((row) => row.issue), aliases)
  return {
    counts: Object.fromEntries(counts),
    open: listed.map((row) => ({
      issue: row.issue,
      title: row.title,
      status: row.status,
      source: row.source,
      reason: row.reason,
      skipped: row.skipReason,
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
  aliases: ProjectAliases = EMPTY_PROJECT_ALIASES,
): Promise<Map<string, QueueBlocker[]>> {
  const out = new Map<string, QueueBlocker[]>()
  if (issues.length === 0) return out
  const canonical = new Map<string, string[]>()
  const addKey = (key: string, target: string) => {
    const list = canonical.get(key) ?? []
    if (!list.includes(target)) list.push(target)
    canonical.set(key, list)
  }
  for (const issue of issues) {
    const target = issue.toLowerCase()
    addKey(target, target)
    const match = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(issue)
    if (!match) continue
    const [, org, repo, num] = match
    const owner = aliases.ownerOf(repo)
    for (const name of [owner, ...aliases.aliasesOf(owner)]) {
      addKey(`${org}/${name}#${num}`.toLowerCase(), target)
    }
  }
  const keys = [...canonical.keys()]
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
    const targets = canonical.get(row.from.toLowerCase()) ?? []
    for (const from of targets) {
      const pair = `${from} ${row.to.toLowerCase()}`
      if (seen.has(pair)) continue
      seen.add(pair)
      out.set(from, [...out.get(from) ?? [], { issue: row.to, title: row.title }])
    }
  }
  return out
}
