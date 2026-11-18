/**
 * The report's facts, read from the mirror's `engine_*` tables and `v_slow_steps`
 * (docs/engine-mirror.md), and the daily budget set here when there is one (`daily_budget`), read only, in one snapshot: the old `report` command's queries rewritten
 * for Postgres. Text is ordered by bytes (`COLLATE "C"`), as SQLite orders it.
 *
 * Every row is checked with arktype. A JSON column the report cannot read (a run's `result`, a
 * queue item's `waits_on`) reads as empty, a run's `result` field by field, so one bad row never
 * stops the report; any other row that differs from its table throws, naming the table.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { readRunResult } from "@domain/engine"
import { readBudget } from "@server/engine-overview/read-budget.ts"
import { spentToday } from "@server/engine-queue/mirror.ts"
import type { Digest, LessonKind, ReportRun, RunAnswer, SlowStep } from "./digest.ts"

/** Lesson kinds the report shows, most minutes first, as in the old engine's brief. */
export const LESSON_KINDS = 5
/** Slow steps the report shows, the slowest first. */
export const SLOW_STEPS = 5

const Refs = type(`string[]`)

const RunRows = type({
  id: `string`,
  name: `string`,
  issue: `string | null`,
  status: `string`,
  activity: `string | null`,
  cost_micros: `number | null`,
  result: `unknown`,
}).array()

const NoteRows = type({ run_id: `string`, detail: `string` }).array()

const DoneRows = type({
  issue: `string`,
  title: `string`,
  result: `unknown`,
  step_of: `string | null`,
  steps: `string[]`,
  dependents: `string[]`,
}).array()

const QueueRows = type({
  issue: `string`,
  reason: `string | null`,
  run_id: `string | null`,
  waits_on: `unknown`,
  result: `unknown`,
}).array()

const LessonRows = type({
  kind: `string`,
  open: `number`,
  minutes: `number`,
  tokens: `number`,
  detail: `string`,
  run_id: `string | null`,
}).array()

const SlowRows = type({ tool: `string`, summary: `string | null`, sec: `number` }).array()

const LoadRows = type({
  signal: `string`,
  value: `number`,
  limit: `number | null`,
  letThrough: `number`,
}).array()

const MetaRows = type({ key: `string`, value: `string` }).array()

/** The rows `table` gave, checked against `schema`; throws naming the table when they differ. */
function checked<T>(table: string, schema: (rows: unknown) => T | type.errors, rows: unknown): T {
  const out = schema(rows)
  if (out instanceof type.errors) throw new Error(`${table} rows are unreadable: ${out.summary}`)
  return out
}

/**
 * A run's answer from its `result` column; `null` for none, or for one that is no JSON object.
 * A field of another shape reads as missing, and the rest of the answer is kept.
 */
export function answerOf(result: unknown): RunAnswer | null {
  const answer = readRunResult(result)
  if (answer === null) return null
  return {
    summary: answer.summary ?? null,
    prs: answer.prs ?? [],
    goodNews: answer.good_news ?? null,
    needsOwner: answer.needs_owner ?? null,
    injection: answer.injection ?? null,
  }
}

/** A queue item's `waits_on` column as a list; `[]` for none, or for anything but strings. */
export function waitsOnOf(value: unknown): string[] {
  const refs = Refs(value)
  return refs instanceof type.errors ? [] : refs
}

/**
 * Every fact of the window from `since` until `now`, but the obstacles, which come from `gh`.
 * The window's runs are those that started or ended in it, and every run still running that
 * started before `now`. A fact at or after `now` is left out, so a past `now` reads the window as
 * it was then (the parity report's "Report" section), but for open lessons, the paused flag, the
 * budget and run statuses, which are read as they are now.
 */
export async function readDigest(
  sql: postgres.Sql,
  since: Date,
  now: Date,
): Promise<Omit<Digest, `obstacles`>> {
  return await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    const runs = checked(
      `engine_runs`,
      RunRows,
      await tx`
        SELECT id::text, name, issue, status, activity, cost_micros::float8 AS cost_micros, result
          FROM engine_runs
         WHERE (started_at >= ${since} AND started_at < ${now})
            OR (ended_at >= ${since} AND ended_at < ${now})
            OR (status = 'running' AND started_at < ${now})
         ORDER BY started_at, id`,
    )
    const notes = checked(
      `engine_events`,
      NoteRows,
      await tx`
        SELECT run_id::text, detail FROM engine_events WHERE kind = 'note' AND at >= ${since}
           AND at < ${now}
         ORDER BY at, source_rowid`,
    )
    const done = checked(
      `engine_queue`,
      DoneRows,
      await tx`
        SELECT q.issue, q.title, r.result,
          (SELECT l.to_issue FROM engine_issue_links l
            WHERE l.from_issue = q.issue AND l.kind = 'step_of'
            ORDER BY l.to_issue COLLATE "C" LIMIT 1) AS step_of,
          ARRAY(SELECT l.from_issue FROM engine_issue_links l
            WHERE l.to_issue = q.issue AND l.kind = 'step_of'
            ORDER BY l.from_issue COLLATE "C") AS steps,
          ARRAY(SELECT l.from_issue FROM engine_issue_links l
            JOIN engine_queue d ON d.issue = l.from_issue
            WHERE l.to_issue = q.issue AND l.kind = 'blocked_by' AND d.status <> 'dropped'
            ORDER BY l.from_issue COLLATE "C") AS dependents
          FROM engine_queue q LEFT JOIN engine_runs r ON r.id = q.run_id
         WHERE q.status = 'done' AND q.updated_at >= ${since} AND q.updated_at < ${now}
         ORDER BY q.updated_at, q.issue COLLATE "C"`,
    )
    const held = (status: string) =>
      tx`
        SELECT q.issue, q.reason, q.run_id::text, q.waits_on, r.result
          FROM engine_queue q LEFT JOIN engine_runs r ON r.id = q.run_id
         WHERE q.status = ${status} AND q.updated_at >= ${since}
           AND q.updated_at < ${now}
         ORDER BY q.updated_at, q.issue COLLATE "C"`
    const blocked = checked(`engine_queue`, QueueRows, await held(`blocked`))
    const waiting = checked(`engine_queue`, QueueRows, await held(`waiting`))
    const lessons = checked(
      `engine_lessons`,
      LessonRows,
      await tx`
        SELECT g.kind, g.open, g.minutes, g.tokens, n.detail, n.run_id::text FROM (
          SELECT kind, COUNT(*)::int4 AS open, COALESCE(SUM(minutes), 0)::float8 AS minutes,
            COALESCE(SUM(tokens), 0)::float8 AS tokens
            FROM engine_lessons WHERE status = 'open' GROUP BY kind
           ORDER BY 3 DESC, 2 DESC, kind COLLATE "C" LIMIT ${LESSON_KINDS}) g
        CROSS JOIN LATERAL (SELECT detail, run_id FROM engine_lessons
          WHERE kind = g.kind AND status = 'open' ORDER BY at DESC, id DESC LIMIT 1) n
         ORDER BY g.minutes DESC, g.open DESC, g.kind COLLATE "C"`,
    )
    const slow = checked(
      `v_slow_steps`,
      SlowRows,
      await tx`
        SELECT tool, summary, sec::float8 AS sec FROM v_slow_steps
         WHERE at >= ${since} AND at < ${now}
         ORDER BY sec DESC, at DESC, session_id COLLATE "C" LIMIT ${SLOW_STEPS}`,
    )
    const loadHolds = checked(
      `engine_load_holds`,
      LoadRows,
      await tx`
        SELECT signal, value, lim AS "limit",
               COALESCE(jsonb_array_length(let_through), 0)::int4 AS "letThrough"
          FROM engine_load_holds WHERE at >= ${since} AND at < ${now}
         ORDER BY at, source_rowid`,
    )
    const meta = checked(
      `engine_meta`,
      MetaRows,
      await tx`
        SELECT key, value FROM engine_meta WHERE key = 'paused'`,
    )
    const value = (key: string) => meta.find((row) => row.key === key)?.value
    const byRun = new Map<string, string[]>()
    for (const note of notes) byRun.set(note.run_id, [...byRun.get(note.run_id) ?? [], note.detail])
    return {
      since,
      runs: runs.map((row): ReportRun => ({
        id: row.id,
        name: row.name,
        issue: row.issue,
        status: row.status,
        activity: row.activity,
        costMicros: row.cost_micros,
        answer: answerOf(row.result),
      })),
      notes: byRun,
      done: done.map((row) => ({
        issue: row.issue,
        title: row.title,
        prs: answerOf(row.result)?.prs ?? [],
        summary: answerOf(row.result)?.summary ?? null,
        stepOf: row.step_of,
        steps: row.steps,
        dependents: row.dependents,
      })),
      blocked: blocked.map((row) => ({ issue: row.issue, reason: row.reason, runId: row.run_id })),
      waiting: waiting.map((row) => ({
        issue: row.issue,
        reason: row.reason,
        runId: row.run_id,
        waitsOn: waitsOnOf(row.waits_on),
        prs: answerOf(row.result)?.prs ?? [],
      })),
      lessons: lessons.map((row): LessonKind => ({
        kind: row.kind,
        open: row.open,
        minutes: Math.round(row.minutes),
        tokens: row.tokens,
        detail: row.detail,
        runId: row.run_id,
      })),
      slow: slow.map((row): SlowStep => ({
        tool: row.tool,
        summary: row.summary ?? ``,
        sec: Math.round(row.sec),
      })),
      todayMicros: await spentToday(tx, now),
      // The budget set here wins over the mirrored one, as on every page.
      budgetUsd: await readBudget(tx as unknown as postgres.Sql),
      paused: value(`paused`) || null,
      loadHolds,
    }
  })
}
