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

/** An open lesson that cost minutes. `kind` and `detail` are agents' text, read clipped. */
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
 * "Time lost, 7 days": the open lessons since {@link acrossSince} that cost minutes, and the CI
 * waits of that time. A lesson's kind and detail are read clipped, so a huge one costs no memory.
 */
export async function readTimeLost(sql: postgres.Sql, now: Date): Promise<TimeLost[]> {
  return await readTimeLostIn(sql, acrossSpan(now))
}

/** Time lost in `span`: its open lessons that cost minutes and its CI waits, as {@link readTimeLost}. */
export async function readTimeLostIn(sql: postgres.Sql, span: Span): Promise<TimeLost[]> {
  const lessons = await sql<LessonRecord[]>`
    SELECT left(kind, 100) AS kind, left(detail, ${MAX_DETAIL + 1}) AS detail, minutes,
      tokens::float8 AS tokens
    FROM engine_lessons WHERE status = 'open' AND at >= ${span.since}
      AND ${before(sql, `at`, span.until)} AND minutes > 0
    ORDER BY minutes DESC, at, id`
  // Each wait's `cost_usd` rounds back to its micros, summed as an exact `int8`.
  const [ci] = await sql<(Omit<CiWaits, `micros`> & { micros: string | null })[]>`
    SELECT COUNT(*)::int4 AS waits, SUM(sec)::float8 AS sec,
      SUM(ROUND(cost_usd * 1e6)::int8)::int8 AS micros
    FROM v_ci_waits WHERE at >= ${span.since} AND ${before(sql, `at`, span.until)}`
  return timeLostRows(lessons, { ...ci, micros: ci.micros === null ? null : Number(ci.micros) })
}
