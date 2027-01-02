import type postgres from "postgres"
import { addDays, isoDateInTz, zonedDateTime } from "@spy4x/time/tz"
import { DAILY_DAYS, type EngineDaily } from "@domain/engine"
import { engineTimeZone, slugProject } from "@server/engine-settings/+lib.ts"
import { localDays } from "./days.ts"
import { before, type Span } from "./since.ts"

/** One day's spend of one kind of session, in micros, as `v_daily_spend` sums it. */
export interface DailyRow {
  day: string
  kind: string
  micros: number
}

/**
 * One amount in micros per day for each kind of session. A kind that has a row gets a series even
 * when the row's day is not in `days`; such a row adds nothing.
 */
export function dailySeries(days: readonly string[], rows: readonly DailyRow[]): EngineDaily {
  // A Map, so a kind named `__proto__` is a series like any other.
  const kinds = new Map<string, number[]>()
  for (const row of rows) {
    const series = kinds.get(row.kind) ?? days.map(() => 0)
    kinds.set(row.kind, series)
    const index = days.indexOf(row.day)
    if (index >= 0) series[index] = row.micros
  }
  return { days: [...days], kinds: Object.fromEntries(kinds) }
}

/** One session of `v_sessions` as a project's spend card reads it. */
export interface SessionSpend {
  /** The Claude Code project folder slug; `null` reads as no project of `<code root>`. */
  project: string | null
  kind: string
  startedAt: Date
  /** Micros, millionths of a dollar. */
  micros: number
}

/**
 * The spend of the projects `counts` keeps per engine day and kind of session, from their
 * sessions: a session counts when `counts` keeps the project its slug names ({@link projectOfSlug}
 * with `known`) and it started on one of `days`. Only a kind with such a session gets a series.
 */
export function projectDailySeries(
  days: readonly string[],
  sessions: readonly SessionSpend[],
  counts: (project: string) => boolean,
  known: readonly string[],
  tz = engineTimeZone(),
  ownerOf: (name: string) => string = (name) => name,
): EngineDaily {
  const kinds = new Map<string, number[]>()
  for (const session of sessions) {
    if (!counts(ownerOf(slugProject(session.project, known)))) continue
    const index = days.indexOf(isoDateInTz(session.startedAt, tz))
    if (index < 0) continue
    const series = kinds.get(session.kind) ?? days.map(() => 0)
    kinds.set(session.kind, series)
    series[index] += session.micros
  }
  return { days: [...days], kinds: Object.fromEntries(kinds) }
}

/**
 * Spend per day by kind of session, for the last {@link DAILY_DAYS} engine days: of every session
 * (`v_daily_spend`), or of the projects `counts` keeps, whose slugs are read with `known` project
 * names.
 */
export async function readDaily(
  sql: postgres.Sql,
  now: Date,
  counts?: (project: string) => boolean,
  known: readonly string[] = [],
  ownerOf: (name: string) => string = (name) => name,
): Promise<EngineDaily> {
  const days = localDays(now, DAILY_DAYS)
  if (counts !== undefined) {
    const since = zonedDateTime(days[0], `00:00`, engineTimeZone())
    const spend = await readSessionSpend(sql, { since, until: null })
    return projectDailySeries(days, spend, counts, known, engineTimeZone(), ownerOf)
  }
  return await readDailyIn(sql, days, null)
}

/**
 * The kind a session `k` of `v_session_kind` has on the Spend page: a run of the nightly docs job
 * (`docs_runs d`, docs/engine-docs.md) is a kind of its own. Everywhere else it stays `headless`.
 */
const spendKind = (sql: postgres.Sql) => sql`CASE WHEN d.id IS NULL THEN k.kind ELSE 'docs' END`

/**
 * The sessions of `v_sessions` that started in `span`, oldest first, as {@link SessionSpend}. Their
 * cost is summed from `engine_api_call_bins`: the view sums every API call and tool call to answer.
 */
export async function readSessionSpend(sql: postgres.Sql, span: Span): Promise<SessionSpend[]> {
  const sessions = await sql<(Omit<SessionSpend, `micros`> & { micros: string })[]>`
    SELECT s.project, ${spendKind(sql)} AS kind, s.started_at AS "startedAt",
      COALESCE(SUM(b.micros), 0)::int8 AS micros
    FROM engine_sessions s JOIN v_session_kind k ON k.id = s.id
      LEFT JOIN docs_runs d ON d.id::text = k.id
      LEFT JOIN engine_api_call_bins b ON b.session_id = s.id
    WHERE s.started_at >= ${span.since} AND ${before(sql, `s.started_at`, span.until)}
    GROUP BY s.id, k.kind, d.id
    ORDER BY s.started_at, s.id`
  return sessions.map((row) => ({ ...row, micros: Number(row.micros) }))
}

/**
 * Wider than any gap between two zones' days (26 hours), so the time bound keeps every call of the
 * days even when the database counts them in another zone than {@link engineTimeZone}.
 */
const MARGIN_MS = 2 * 24 * 60 * 60 * 1000

/**
 * Spend per day by kind of session on `days`, from its first day to `last` included; a `null`
 * `last` has no end, as {@link readDaily} reads. The sums are `v_daily_spend`'s, with the docs runs
 * named apart ({@link spendKind}), read from `engine_api_call_bins`, the calls' micros per session
 * and 15-minute bin that triggers keep: the calls of 30 days are nearly every call there is, and
 * summing them took about a second (spy4x/issuemill#1265). A bin never straddles a midnight of any
 * zone, so `engine_local_day` of its start is the day of each of its calls, and a bound on `bin`
 * reads only these days' bins by index.
 */
export async function readDailyIn(
  sql: postgres.Sql,
  days: readonly string[],
  last: string | null = days.at(-1) ?? null,
): Promise<EngineDaily> {
  if (days.length === 0) return { days: [], kinds: {} }
  const tz = engineTimeZone()
  const from = new Date(zonedDateTime(days[0], `00:00`, tz).getTime() - MARGIN_MS)
  const to = last === null
    ? null
    : new Date(zonedDateTime(addDays(last, 1, tz), `00:00`, tz).getTime() + MARGIN_MS)
  // An exact `int8` sum of micros, where the view's `float8` dollars would drift.
  const rows = await sql<(Omit<DailyRow, `micros`> & { micros: string })[]>`
    SELECT engine_local_day(b.bin) AS day, ${spendKind(sql)} AS kind, SUM(b.micros)::int8 AS micros
    FROM engine_api_call_bins b JOIN v_session_kind k ON k.id = b.session_id
      LEFT JOIN docs_runs d ON d.id::text = k.id
    WHERE b.bin >= ${from} AND ${to === null ? sql`TRUE` : sql`b.bin < ${to}`}
      AND engine_local_day(b.bin) >= ${days[0]}
      AND ${last === null ? sql`TRUE` : sql`engine_local_day(b.bin) <= ${last}`}
    GROUP BY 1, 2 ORDER BY 1, 2`
  return dailySeries(days, rows.map((row) => ({ ...row, micros: Number(row.micros) })))
}
