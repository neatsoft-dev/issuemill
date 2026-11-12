/**
 * The new engine's lessons (docs/engine-lessons.md) in its own `lessons` table: adding and closing
 * them, the retro's expiry, the `denied` lessons a run's refused commands leave, and the open
 * lessons by kind as a brief shows them. The old engine's queries, rewritten for Postgres; text is
 * ordered by bytes (`COLLATE "C"`), as SQLite orders it.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { quoted } from "@server/engine-report/digest.ts"

/** Lesson kinds a lead brief carries, most minutes first; the retro gets them all. */
export const BRIEF_LESSON_KINDS = 5
/** Days without a new lesson of its kind after which the retro closes a kind's open lessons. */
export const LESSON_EXPIRY_DAYS = 7
/** How much of a refused command a `denied` lesson keeps: the rest can hold a secret. */
export const DENIED_COMMAND_MAX = 120
/** How much of a refused tool's name a `denied` lesson keeps. */
export const DENIED_TOOL_MAX = 200
/** The most `denied` lessons one run's result adds. */
export const DENIALS_MAX = 100

/** One kind of open lesson: how many, their total cost, and the newest two details. */
export interface LessonGroup {
  kind: string
  open: number
  /** Rounded to whole minutes. */
  minutes: number
  tokens: number
  /** The newest lesson's date in UTC, `YYYY-MM-DD`. */
  newest: string
  /** The newest first, at most two. */
  details: string[]
}

/** A new lesson. */
export interface NewLesson {
  kind: string
  minutes: number | null
  tokens: number | null
  detail: string
  /** The run that records it; one that names no run of this engine is kept as null. */
  runId: string | null
}

/** Adds `lesson` at `at` and answers its id. */
export async function addLesson(sql: postgres.Sql, at: Date, lesson: NewLesson): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO lessons (id, run_id, at, kind, minutes, tokens, detail)
    VALUES (${id}, (SELECT id FROM runs WHERE id = ${lesson.runId}::uuid), ${at}, ${lesson.kind},
      ${lesson.minutes}, ${lesson.tokens}, ${lesson.detail})`
  return id
}

/** Closes open lesson `id` with `reason`; answers whether one was open. */
export async function closeLesson(
  sql: postgres.Sql,
  id: string,
  reason: string,
): Promise<boolean> {
  const done = await sql`UPDATE lessons SET status = 'closed', closed_reason = ${reason}
    WHERE id = ${id}::uuid AND status = 'open'`
  return done.count === 1
}

/** Closes every open lesson of `kind` with `reason`; answers how many it closed. */
export async function closeKind(sql: postgres.Sql, kind: string, reason: string): Promise<number> {
  const done = await sql`UPDATE lessons SET status = 'closed', closed_reason = ${reason}
    WHERE kind = ${kind} AND status = 'open'`
  return done.count
}

/**
 * Closes every open lesson of a kind with no lesson, open or closed, in the
 * {@link LESSON_EXPIRY_DAYS} days before `now`, with reason `expired`. Answers how many it closed.
 */
export async function expireLessons(sql: postgres.Sql, now: Date): Promise<number> {
  const since = new Date(now.getTime() - LESSON_EXPIRY_DAYS * 86_400_000)
  const done = await sql`UPDATE lessons SET status = 'closed', closed_reason = 'expired'
    WHERE status = 'open' AND kind NOT IN (SELECT kind FROM lessons WHERE at >= ${since})`
  return done.count
}

/**
 * Open lessons grouped by kind: most minutes first, then most open, then kind; at most `limit`
 * kinds (`null`: all). Each carries its newest two details, by time and then id.
 */
export async function lessonKinds(
  sql: postgres.Sql,
  limit: number | null,
): Promise<LessonGroup[]> {
  const rows = await sql<
    {
      kind: string
      open: number
      minutes: number
      tokens: number
      newest: string
      details: string[]
    }[]
  >`
    SELECT g.kind, g.open, g.minutes, g.tokens, g.newest,
      ARRAY(SELECT detail FROM lessons WHERE kind = g.kind AND status = 'open'
        ORDER BY at DESC, id DESC LIMIT 2) AS details
      FROM (SELECT kind, COUNT(*)::int4 AS open, COALESCE(SUM(minutes), 0)::float8 AS minutes,
          COALESCE(SUM(tokens), 0)::float8 AS tokens,
          to_char(MAX(at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS newest
          FROM lessons WHERE status = 'open' GROUP BY kind
         ORDER BY 3 DESC, 2 DESC, kind COLLATE "C" LIMIT ${limit}) g
     ORDER BY g.minutes DESC, g.open DESC, g.kind COLLATE "C"`
  return rows.map((row) => ({
    kind: row.kind,
    open: row.open,
    minutes: Math.round(row.minutes),
    tokens: row.tokens,
    newest: row.newest,
    details: row.details,
  }))
}

/** A lesson kind's count and cost, as `3 open, 40 min, 5000 tokens`. */
export function lessonCost(kind: LessonGroup): string {
  return [
    `${kind.open} open`,
    kind.minutes ? `${kind.minutes} min` : null,
    kind.tokens ? `${kind.tokens} tokens` : null,
  ].filter(Boolean).join(`, `)
}

/** The open lessons by kind as brief lines, each detail quoted; `None yet.` when there are none. */
export function lessonLines(kinds: readonly LessonGroup[]): string {
  if (kinds.length === 0) return `None yet.`
  return kinds.map((kind) =>
    `- ${kind.kind}: ${lessonCost(kind)}, newest ${kind.newest}. Newest: ${
      kind.details.map((detail) => quoted(null, detail)).join(`; `)
    }`
  ).join(`\n`)
}

/**
 * The `denied` lesson details of a result event's `permission_denials`: one per distinct command,
 * the tool's name and the first {@link DENIED_COMMAND_MAX} characters of its command on one line,
 * nothing else of the tool's input, which can hold a secret. At most {@link DENIALS_MAX}; anything
 * that is no list gives none.
 */
export function deniedDetails(denials: unknown): string[] {
  const details = new Set<string>()
  for (const denial of Array.isArray(denials) ? denials : []) {
    if (details.size >= DENIALS_MAX) break
    const { tool_name: tool, tool_input: input } = (denial ?? {}) as Record<string, unknown>
    const command = (input as Record<string, unknown> | null | undefined)?.command
    const what = typeof command === `string`
      ? `: ${command.replace(/\s+/g, ` `).trim().slice(0, DENIED_COMMAND_MAX)}`
      : ``
    details.add(`${String(tool ?? `?`).slice(0, DENIED_TOOL_MAX)}${what}`)
  }
  return [...details]
}

/**
 * Adds one `denied` lesson of run `runId` per detail it has none of yet, so a second call adds
 * none. Answers how many it added.
 */
export async function recordDenials(
  sql: postgres.Sql,
  runId: string,
  details: readonly string[],
  at: Date,
): Promise<number> {
  let added = 0
  for (const detail of details) {
    const done = await sql`INSERT INTO lessons (id, run_id, at, kind, detail)
      SELECT ${uuidV7()}::uuid, ${runId}::uuid, ${at}::timestamptz, 'denied', ${detail}::text
       WHERE NOT EXISTS (SELECT 1 FROM lessons
         WHERE run_id = ${runId}::uuid AND kind = 'denied' AND detail = ${detail}::text)`
    added += done.count
  }
  return added
}
