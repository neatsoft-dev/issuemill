import type postgres from "postgres"
import {
  BLOCKED_REASON,
  type EngineWaiting,
  projectOf,
  type WaitingFailure,
  type WaitingRow,
} from "@domain/engine"
import { isoTime } from "./days.ts"
import { isDecision } from "./json.ts"

/** An open ask as read. */
export interface AskRecord {
  project: string
  issue: string | null
  runId: string | null
  kind: string
  question: string
  options: unknown
  context: string
  url: string | null
  createdAt: Date
}

/** A blocked queue item as read. */
export interface BlockedRecord {
  issue: string
  title: string
  reason: string | null
  runId: string | null
  updatedAt: Date
}

/**
 * Every open ask and every blocked queue item that no decision or action of its run covers,
 * oldest first; asks come before blocked items of the same moment. A decision whose options are
 * not valid is left out.
 */
export function waitingRows(
  asks: readonly AskRecord[],
  blocked: readonly BlockedRecord[],
): WaitingRow[] {
  const rows: WaitingRow[] = []
  const asked = new Set<string>()
  for (const ask of asks) {
    if (ask.kind === `decision` && !isDecision(ask.question, ask.options, ask.context)) continue
    if (ask.runId && (ask.kind === `decision` || ask.kind === `action`)) asked.add(ask.runId)
    rows.push({
      project: ask.project,
      kind: ask.kind,
      title: ask.question,
      url: ask.url,
      issue: ask.issue,
      runId: ask.runId,
      reason: ask.kind === `decision` ? `` : ask.context,
      since: ask.createdAt.toISOString(),
      ask: true,
    })
  }
  for (const item of blocked) {
    if (item.runId !== null && asked.has(item.runId)) continue
    rows.push({
      project: projectOf(item.issue, ``),
      kind: `blocked`,
      title: item.title,
      url: null,
      issue: item.issue,
      runId: item.runId,
      reason: item.reason ?? BLOCKED_REASON,
      since: item.updatedAt.toISOString(),
      ask: false,
    })
  }
  return rows.sort((a, b) => Date.parse(a.since) - Date.parse(b.since))
}

/**
 * What waits on the owner, of `project` when given, and how fresh the engine's last GitHub check
 * of those repositories is. An ask is open while it is not closed, except a run's decision whose
 * queue item is no longer blocked by that run: the old engine closes those on its next tick and
 * hides them until then. A project's asks are those of its `project` column, its blocked items
 * those of its issues' repository, and its checks those of a repository with its name; another
 * project's ask never hides this project's blocked item.
 */
export async function readWaiting(
  sql: postgres.Sql,
  project: string | null = null,
): Promise<EngineWaiting> {
  const mine = (name: string) => project === null || name === project
  const asks = await sql<AskRecord[]>`
    SELECT a.project, a.issue, a.run_id AS "runId", a.kind, a.question, a.options, a.context, a.url,
      a.created_at AS "createdAt"
    FROM engine_asks a
    WHERE a.closed_at IS NULL AND NOT (a.kind = 'decision' AND a.source = a.run_id::text
      AND NOT EXISTS (SELECT 1 FROM engine_queue q WHERE q.issue = a.issue
        AND q.run_id = a.run_id AND q.status = 'blocked'))
    ORDER BY a.created_at, a.id`.then((rows) => rows.filter((row) => mine(row.project)))
  const blocked = await sql<BlockedRecord[]>`
    SELECT issue, title, reason, run_id AS "runId", updated_at AS "updatedAt"
    FROM engine_queue
    WHERE status = 'blocked' ORDER BY updated_at, issue`
    .then((rows) => rows.filter((row) => mine(projectOf(row.issue, ``))))
  const checks = await sql<{ repo: string; checkedAt: Date; error: string | null }[]>`
    SELECT repo, checked_at AS "checkedAt", error FROM engine_waiting_checks ORDER BY repo`
    .then((rows) => rows.filter((row) => mine(row.repo.split(`/`)[1] ?? ``)))
  const failures: WaitingFailure[] = checks.flatMap((row) =>
    row.error ? [{ repo: row.repo, at: row.checkedAt.toISOString(), error: row.error }] : []
  )
  const newest = checks.reduce<Date | null>(
    (max, row) => max === null || row.checkedAt > max ? row.checkedAt : max,
    null,
  )
  return { rows: waitingRows(asks, blocked), checkedAt: isoTime(newest), failures }
}
