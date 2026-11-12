/**
 * One run's page, read from the mirrored `engine_*` tables and `v_sessions`
 * (docs/engine-run-page.md).
 *
 * @module
 */
import type postgres from "postgres"
import {
  type EngineRunPage,
  projectOf,
  type RunEvent,
  type RunLesson,
  type RunLink,
  TIMELINE_KINDS,
} from "@domain/engine"
import { isoTime } from "@server/engine-overview/days.ts"
import { MAX_TEXT, parseReport } from "./report.ts"

/** The timeline keeps the newest this many events. */
export const MAX_EVENTS = 500

/** At most this many lessons and this many relations are read. */
export const MAX_LESSONS = 100
export const MAX_LINKS = 100

/** The run's row as the query reads it, every snake_case column under a camelCase alias. */
export interface RunPageRow {
  id: string
  name: string
  mode: number
  model: string | null
  cwd: string
  parent: string | null
  issue: string | null
  startedAt: Date
  endedAt: Date | null
  status: string
  activity: string | null
  costMicros: string | number | null
  turns: number | null
  resultJson: string | null
  title: string | null
  parentIssue: string | null
  parentStartedAt: Date | null
  parentMode: number | null
}

/** Review rounds and CI wait of a run, from its transcript; absent while it has none. */
export interface RunPageStats {
  reviewRounds: number | string | null
  ciWaitSec: number | string | null
}

/** What the page's lists read beside the row. */
export interface RunPageLists {
  events: RunEvent[]
  lessons: RunLesson[]
  links: RunLink[]
}

const numberOrNull = (value: number | string | null | undefined) =>
  value === null || value === undefined ? null : Number(value)

/** A run's row, its transcript numbers and its lists as the run page shows them. */
export function toRunPage(
  row: RunPageRow,
  stats: RunPageStats | undefined,
  lists: RunPageLists,
  now: Date,
): EngineRunPage {
  const startedAt = row.startedAt.toISOString()
  return {
    now: now.toISOString(),
    id: row.id,
    name: row.name,
    mode: row.mode,
    model: row.model,
    issue: row.issue,
    title: row.title,
    project: projectOf(row.issue, row.cwd),
    status: row.status,
    activity: row.activity,
    startedAt,
    endedAt: isoTime(row.endedAt),
    costUsd: row.costMicros === null ? null : Number(row.costMicros) / 1e6,
    turns: row.turns,
    report: parseReport(row.resultJson),
    parent: row.parent === null ? null : {
      id: row.parent,
      issue: row.parentIssue,
      startedAt: isoTime(row.parentStartedAt) ?? startedAt,
      mode: row.parentMode,
    },
    reviewRounds: numberOrNull(stats?.reviewRounds),
    ciWaitSec: numberOrNull(stats?.ciWaitSec),
    ...lists,
  }
}

/**
 * The run `id` as of `now`, or `null` when the mirror holds no such run. Every part is read in one
 * read-only snapshot, so the facts and the timeline agree while a mirror pass commits; a failed
 * read fails the whole page. `id` must be a UUID: the route checks it before it calls this.
 * Texts the run wrote are cut to {@link MAX_TEXT} characters in the query.
 */
export async function readEngineRun(
  sql: postgres.Sql,
  id: string,
  now: Date,
): Promise<EngineRunPage | null> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const [row] = await db<RunPageRow[]>`
      SELECT r.id, r.name, r.mode, left(r.model, ${MAX_TEXT}) AS model, r.cwd, r.parent, r.issue,
        r.started_at AS "startedAt", r.ended_at AS "endedAt", r.status,
        left(r.activity, ${MAX_TEXT}) AS activity, r.cost_micros AS "costMicros", r.turns,
        r.result::text AS "resultJson", left(q.title, ${MAX_TEXT}) AS title,
        p.issue AS "parentIssue", p.started_at AS "parentStartedAt", p.mode AS "parentMode"
      FROM engine_runs r LEFT JOIN engine_queue q ON q.issue = r.issue
        LEFT JOIN engine_runs p ON p.id = r.parent
      WHERE r.id = ${id}`
    if (!row) return null
    const [stats] = await db<RunPageStats[]>`
      SELECT review_rounds AS "reviewRounds", ci_wait_sec AS "ciWaitSec" FROM v_sessions
      WHERE id = ${id}::text`
    const events = await db<{ at: Date; kind: string; detail: string }[]>`
      SELECT at, kind, detail FROM (
        SELECT at, kind, left(detail, ${MAX_TEXT}) AS detail, source_rowid FROM engine_events
        WHERE run_id = ${id} AND kind = ANY(${[...TIMELINE_KINDS]}::text[])
        ORDER BY at DESC, source_rowid DESC LIMIT ${MAX_EVENTS}
      ) newest ORDER BY at, source_rowid`
    const lessons = await db<{ at: Date; kind: string; detail: string; minutes: number | null }[]>`
      SELECT at, left(kind, ${MAX_TEXT}) AS kind, left(detail, ${MAX_TEXT}) AS detail, minutes
      FROM engine_lessons WHERE run_id = ${id} ORDER BY at, id LIMIT ${MAX_LESSONS}`
    const links = row.issue === null ? [] : await db<RunLink[]>`
      SELECT kind, to_issue AS issue, open FROM engine_issue_links WHERE from_issue = ${row.issue}
      ORDER BY kind COLLATE "C", to_issue COLLATE "C" LIMIT ${MAX_LINKS}`
    return toRunPage(row, stats, {
      events: events.map((e) => ({ at: e.at.toISOString(), kind: e.kind, detail: e.detail })),
      lessons: lessons.map((l) => ({
        at: l.at.toISOString(),
        kind: l.kind,
        detail: l.detail,
        minutes: l.minutes,
      })),
      links: links.map((l) => ({ kind: l.kind, issue: l.issue, open: l.open })),
    }, now)
  })
}
