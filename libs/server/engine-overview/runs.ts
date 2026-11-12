import type postgres from "postgres"
import { type BannerRun, type EngineRun, projectOf, RUNS_SHOWN } from "@domain/engine"
import { isoTime } from "./days.ts"

interface RunRecord {
  id: string
  name: string
  mode: number
  cwd: string
  parent: string | null
  parentIssue: string | null
  issue: string | null
  startedAt: Date
  endedAt: Date | null
  status: string
  costMicros: string | number | null
  title: string | null
}

/** Review rounds and CI wait of a run, from its transcript (`v_sessions`). */
export interface RunStats {
  id: string
  reviewRounds: number | null
  ciWaitSec: number | null
}

const usd = (micros: string | number | null) => Number(micros ?? 0) / 1e6

/** A run row and its transcript numbers as the runs card shows them. */
export function toEngineRun(row: RunRecord, stats: RunStats | undefined): EngineRun {
  return {
    id: row.id,
    name: row.name,
    project: projectOf(row.issue, row.cwd),
    mode: row.mode,
    title: row.title,
    parent: row.parent,
    parentIssue: row.parentIssue,
    issue: row.issue,
    status: row.status,
    startedAt: row.startedAt.toISOString(),
    endedAt: isoTime(row.endedAt),
    costUsd: usd(row.costMicros),
    reviewRounds: stats ? Number(stats.reviewRounds ?? 0) : null,
    ciWaitSec: stats ? Number(stats.ciWaitSec ?? 0) : null,
  }
}

/** The last {@link RUNS_SHOWN} runs, newest first, with their queue title and parent's issue. */
export async function readRuns(sql: postgres.Sql): Promise<EngineRun[]> {
  const rows = await sql<RunRecord[]>`
    SELECT r.id, r.name, r.mode, r.cwd, r.parent, p.issue AS "parentIssue", r.issue,
      r.started_at AS "startedAt", r.ended_at AS "endedAt", r.status,
      r.cost_micros AS "costMicros", q.title
    FROM engine_runs r LEFT JOIN engine_queue q ON q.issue = r.issue
      LEFT JOIN engine_runs p ON p.id = r.parent
    ORDER BY r.started_at DESC, r.id DESC LIMIT ${RUNS_SHOWN}`
  if (rows.length === 0) return []
  const stats = await sql<RunStats[]>`
    SELECT id, review_rounds AS "reviewRounds", ci_wait_sec AS "ciWaitSec" FROM v_sessions
    WHERE id = ANY(${rows.map((row) => row.id)}::text[])`
  const byId = new Map(stats.map((row) => [row.id, row]))
  return rows.map((row) => toEngineRun(row, byId.get(row.id)))
}

/** The runs that started in the last 24 hours, for the banner. */
export async function readRecentRuns(sql: postgres.Sql, now: Date): Promise<BannerRun[]> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const rows = await sql<
    Pick<RunRecord, `id` | `issue` | `status` | `startedAt` | `costMicros`>[]
  >`
    SELECT id, issue, status, started_at AS "startedAt", cost_micros AS "costMicros"
    FROM engine_runs
    WHERE started_at >= ${since} ORDER BY started_at DESC, id DESC`
  return rows.map((row) => ({
    id: row.id,
    issue: row.issue,
    status: row.status,
    startedAt: row.startedAt.toISOString(),
    costUsd: usd(row.costMicros),
  }))
}
