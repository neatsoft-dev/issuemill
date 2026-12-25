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
import { scrubCommand } from "@spy4x/platform/universal/error-reporter"
import { readable } from "@server/engine-mirror/columns.ts"
import { quoted } from "@server/engine-report/digest.ts"

/** Lesson kinds a lead brief carries, most minutes first; the retro gets them all. */
export const BRIEF_LESSON_KINDS = 5
/** Days without a new lesson of its kind after which the retro closes a kind's open lessons. */
export const LESSON_EXPIRY_DAYS = 7
/**
 * How much of a refused command a `denied` lesson keeps, its secrets masked first
 * (`scrubCommand` from `@spy4x/platform`): a cap on size only, so a real command is kept whole.
 */
export const DENIED_COMMAND_MAX = 2000
/** How much of the reason a command was refused a `denied` lesson keeps: its first sentence. */
export const DENIED_REASON_MAX = 160
/** How much of a refused tool's name a `denied` lesson keeps. */
export const DENIED_TOOL_MAX = 200
/** The most `denied` lessons one run's result adds. */
export const DENIALS_MAX = 100

/**
 * The lesson kinds a run is told to use, each with its meaning, as the old engine's
 * `LESSON_KINDS`. One cause has one kind, so its minutes add up to the retro's bar. `denied` is
 * not here: only the code adds it, for a refused command.
 */
export const LESSON_KINDS: Readonly<Record<string, string>> = {
  "ci-wait": `waited on CI, a pipeline killed by its timeout included`,
  "ci-red": `CI failed on something the run could have caught locally, a missing secret included`,
  "flaky-test": `a test went red in CI or locally and passed on rerun`,
  "merge-conflict":
    `main moved while the work or CI ran, and the merge conflicted in text or behaviour`,
  "slow-implementer": `an implementer took much longer than the work needed`,
  "slow-review": `a review took much longer than the diff needed`,
  "slow-test": `a test, end-to-end or check run took too long`,
  "rejected-review": `a reviewer's needs-fix verdict, a false claim in the PR included`,
  "design-fix-round": `a design reviewer's needs-fix verdict`,
  "false-finding": `a reviewer flagged something that was not a defect`,
  "wrong-brief": `the issue or brief was wrong, too big or missing a fact`,
  "rework": `work redone for a reason no other kind names`,
  "stall": `a session or subagent stopped making progress`,
  "stale-queue-item": `the queue offered an issue already done, claimed, blocked or moot`,
  "duplicate-work": `two runs or PRs did the same work`,
  "library-chain": `waited on a library change and its release`,
  "tooling-bug": `a bug in ringmaster or other tooling cost time`,
}

/** {@link LESSON_KINDS} as brief lines, `` - `slug`: meaning ``. */
export const lessonKindLines = (): string =>
  Object.entries(LESSON_KINDS).map(([kind, meaning]) => `- \`${kind}\`: ${meaning}`).join(`\n`)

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
 * {@link LESSON_EXPIRY_DAYS} days before the window's end, with reason `expired`. Answers how many
 * it closed. The window ends a day after `lastRetro`, the previous retro's start, or at `now` when
 * that is earlier or there was none: days the machine was off, with no retro, count for nothing.
 */
export async function expireLessons(
  sql: postgres.Sql,
  now: Date,
  lastRetro: Date | null,
): Promise<number> {
  const day = 86_400_000
  const end = lastRetro === null
    ? now.getTime()
    : Math.min(now.getTime(), lastRetro.getTime() + day)
  const since = new Date(end - LESSON_EXPIRY_DAYS * day)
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
 * `text` with its secrets masked by `scrubCommand`, then on one line, at most `max` characters.
 * Masking comes first: a header is masked to the end of its line, and the cut then falls only on
 * text already masked, so no token is split by it.
 */
function oneLine(text: string, max: number): string {
  return scrubCommand(text).replace(/\s+/g, ` `).trim().slice(0, max)
}

/** One refused tool call: its `tool_use_id`, to find why it was refused, and its lesson detail. */
export interface DeniedCall {
  id: string | null
  detail: string
}

/**
 * The refused calls of a result event's `permission_denials`, one per distinct detail: the tool's
 * name and its command (or its file path), secrets masked (`scrubCommand`), on one line, at
 * most {@link DENIED_COMMAND_MAX} characters; nothing else of the tool's input. At most
 * {@link DENIALS_MAX}; anything that is no list gives none.
 */
export function deniedCalls(denials: unknown): DeniedCall[] {
  const calls = new Map<string, DeniedCall>()
  for (const denial of Array.isArray(denials) ? denials : []) {
    if (calls.size >= DENIALS_MAX) break
    const { tool_name: tool, tool_use_id: id, tool_input: input } = (denial ?? {}) as Record<
      string,
      unknown
    >
    const fields = (input ?? {}) as Record<string, unknown>
    const target = typeof fields.command === `string` ? fields.command : fields.file_path
    const what = typeof target === `string` ? `: ${oneLine(target, DENIED_COMMAND_MAX)}` : ``
    const detail = `${String(tool ?? `?`).slice(0, DENIED_TOOL_MAX)}${what}`
    if (calls.has(detail)) continue
    calls.set(detail, {
      id: typeof id === `string` && /^[\w-]{1,100}$/.test(id) ? id : null,
      detail,
    })
  }
  return [...calls.values()]
}

/**
 * Why a call was refused, from its error result's text: its first sentence (cut after the first
 * period followed by whitespace, at a newline or at the CLI's advice that starts at `IMPORTANT:`),
 * secrets masked, at most {@link DENIED_REASON_MAX} characters; null when nothing is left.
 */
export function refusalReason(text: string): string | null {
  const first = text.split(/\n|\bIMPORTANT:|(?<=\.)\s/)[0]
  return oneLine(first, DENIED_REASON_MAX) || null
}

/** What the run's events say about one refused call: the guard that refused it, and why. */
export interface Refusal {
  /** Claude Code's `decision_reason_type`, such as `mode` or `safetyCheck`. */
  guard?: string
  /** From {@link refusalReason}. */
  reason?: string
}

/**
 * A `denied` lesson's detail: the call's tool, then the guard and the reason it was refused when
 * they are known, then its command or file path, so a short quote of the lesson still says why:
 * `Bash (refused by safetyCheck: <reason>): <command>`. The tool ends at the detail's first `: `.
 */
export function deniedLesson(call: DeniedCall, refusal: Refusal | undefined): string {
  const { guard, reason } = refusal ?? {}
  if (!guard && !reason) return call.detail
  const cut = call.detail.indexOf(`: `)
  const tool = cut < 0 ? call.detail : call.detail.slice(0, cut)
  const target = cut < 0 ? `` : call.detail.slice(cut)
  return `${tool} (refused${guard ? ` by ${guard}` : ``}${reason ? `: ${reason}` : ``})${target}`
}

/**
 * Adds one `denied` lesson of run `runId` per detail it has none of yet, so a second call adds
 * none. A detail's NULs and lone surrogates are replaced (`readable`): a refusal's reason comes
 * raw from the run's events. Answers how many it added.
 */
export async function recordDenials(
  sql: postgres.Sql,
  runId: string,
  details: readonly string[],
  at: Date,
): Promise<number> {
  let added = 0
  for (const raw of details) {
    const detail = readable(raw)
    const done = await sql`INSERT INTO lessons (id, run_id, at, kind, detail)
      SELECT ${uuidV7()}::uuid, ${runId}::uuid, ${at}::timestamptz, 'denied', ${detail}::text
       WHERE NOT EXISTS (SELECT 1 FROM lessons
         WHERE run_id = ${runId}::uuid AND kind = 'denied' AND detail = ${detail}::text)`
    added += done.count
  }
  return added
}
