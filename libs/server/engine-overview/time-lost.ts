import type postgres from "postgres"
import {
  categoryName,
  CI_WAIT,
  clip,
  lessonCategory,
  MAX_DETAIL,
  RANKED_SHOWN,
  type TimeLost,
} from "@domain/engine"
import { acrossSpan, before, type Span } from "./since.ts"

/** A lesson that cost minutes. `kind` and `detail` are agents' text, read clipped. */
export interface LessonRecord {
  kind: string
  detail: string
  minutes: number
  tokens: number | null
}

/**
 * The measured CI waits: how many, their seconds and what they cost in micros; sums are `null` for
 * none.
 */
export interface CiWaits {
  waits: number
  sec: number | null
  micros: number | null
}

/**
 * Time lost, one row per category: the lessons grouped by kind (the most minutes' detail first,
 * with how many more), and the measured CI waits. The CI-wait row is one row: its time is the
 * measured waits, a lesson's estimate only when none was measured, since both describe the same
 * waits; its cost is what those waits cost; its tokens stay the lessons'. The
 * {@link RANKED_SHOWN} longest, then by name.
 */
export function timeLostRows(lessons: readonly LessonRecord[], ci: CiWaits): TimeLost[] {
  const sorted = [...lessons].sort((a, b) => b.minutes - a.minutes)
  const groups = new Map<string, { minutes: number; tokens: number | null; details: string[] }>()
  for (const lesson of sorted) {
    const category = lessonCategory(lesson.kind)
    const group = groups.get(category) ?? { minutes: 0, tokens: null, details: [] }
    group.minutes += lesson.minutes
    if (lesson.tokens !== null) group.tokens = (group.tokens ?? 0) + lesson.tokens
    group.details.push(lesson.detail)
    groups.set(category, group)
  }
  const rows = new Map<string, TimeLost>()
  for (const [category, group] of groups) {
    const [first, ...more] = group.details
    const detail = clip(first, MAX_DETAIL)
    rows.set(category, {
      label: categoryName(category),
      note: more.length ? `${detail} (and ${more.length} more)` : detail,
      minutes: group.minutes,
      tokens: group.tokens,
      micros: null,
    })
  }
  if (ci.waits > 0) {
    const lesson = rows.get(CI_WAIT)
    rows.set(CI_WAIT, {
      label: categoryName(CI_WAIT),
      note: lesson?.note ?? `${ci.waits} ${ci.waits === 1 ? `wait` : `waits`}`,
      minutes: (ci.sec ?? 0) > 0 ? ci.sec! / 60 : lesson?.minutes ?? 0,
      tokens: lesson?.tokens ?? null,
      micros: ci.micros,
    })
  }
  return [...rows.values()]
    .sort((a, b) => b.minutes - a.minutes || a.label.localeCompare(b.label))
    .slice(0, RANKED_SHOWN)
}

/**
 * "Time lost, 7 days": the lessons recorded since {@link acrossSince} that cost minutes, open or
 * closed, and the CI waits of that time. A lesson's kind and detail are read clipped, so a huge one
 * costs no memory.
 */
export async function readTimeLost(sql: postgres.Sql, now: Date): Promise<TimeLost[]> {
  return await readTimeLostIn(sql, acrossSpan(now))
}

/**
 * Time lost in `span`: the lessons recorded in it that cost minutes, the old engine's and this
 * one's, and its CI waits, as {@link readTimeLost}.
 */
export async function readTimeLostIn(sql: postgres.Sql, span: Span): Promise<TimeLost[]> {
  const inSpan = sql`at >= ${span.since} AND ${before(sql, `at`, span.until)} AND minutes > 0`
  const lessons = await sql<LessonRecord[]>`
    SELECT left(kind, 100) AS kind, left(detail, ${MAX_DETAIL + 1}) AS detail, minutes,
      tokens::float8 AS tokens
    FROM (SELECT id, at, kind, detail, minutes, tokens FROM lessons WHERE ${inSpan}
      UNION ALL
      SELECT id, at, kind, detail, minutes, tokens FROM engine_lessons WHERE ${inSpan}
    ) AS recorded
    ORDER BY minutes DESC, at, id`
  return timeLostRows(lessons, await readCiWaitsIn(sql, span))
}

/**
 * The CI waits that started in `span`, summed as `v_ci_waits` sums them (spy4x/issuemill#1258).
 * The view filters every Bash call's command as JSON, one per session of all time (about 1.5 s
 * live); this read is the view's own query bounded to the span. Its raw-text pre-filter is the
 * predicate of the partial index `engine_tool_calls_ci_waits`, written out because the planner
 * uses that index only when the query repeats it. The pre-filter drops a call the view counts
 * only when a pattern appears in the command but not in the stored JSON text, which needs a
 * letter written as a `\u` escape; Claude Code never writes ASCII letters that way. The view's
 * join to `v_session_kind` is left out: its `kind` is not read here, and that view has exactly one
 * row per `engine_sessions` row (left joins on primary keys), so the join drops nothing.
 */
export async function readCiWaitsIn(sql: postgres.Sql, span: Span): Promise<CiWaits> {
  // Each wait's cost in dollars, as the view gives it, rounds back to its micros, summed as an
  // exact `int8`.
  const [ci] = await sql<(Omit<CiWaits, `micros`> & { micros: string | null })[]>`
    WITH waits AS (
      SELECT COALESCE(t.duration_ms::FLOAT8,
          (engine_julianday(s.ended_at) - engine_julianday(t.started_at)) * 86400000) AS ms,
        (SELECT a.message_id FROM engine_api_calls a
          WHERE a.session_id = t.session_id AND a.at >= t.ended_at
          ORDER BY a.at LIMIT 1) AS next_call
      FROM engine_tool_calls t JOIN engine_sessions s ON s.id = t.session_id
      WHERE t.started_at >= ${span.since} AND ${before(sql, `t.started_at`, span.until)}
        AND t.name = 'Bash'
        AND t.input ILIKE ANY (ARRAY[
          '%gh pr checks%', '%gh run watch%', '%--watch%', '%woodpecker%'])
        AND (t.input::json ->> 'command') ILIKE ANY (ARRAY[
          '%gh pr checks%', '%gh run watch%', '%--watch%', '%woodpecker%']))
    SELECT COUNT(*)::int4 AS waits, SUM(engine_round(w.ms / 1000, 1))::float8 AS sec,
      SUM(ROUND(CASE WHEN w.next_call IS NULL THEN 0
        ELSE a.cost_micros::FLOAT8 / 1e6 END * 1e6)::int8)::int8 AS micros
    FROM waits w LEFT JOIN engine_api_calls a ON a.message_id = w.next_call
    WHERE w.ms > 0`
  return { ...ci, micros: ci.micros === null ? null : Number(ci.micros) }
}
