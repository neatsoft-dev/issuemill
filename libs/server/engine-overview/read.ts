/**
 * Read-only queries over both engines' runs, the old engine's mirrored tables
 * (docs/engine-mirror.md) and the new engine's `runs` and `run_events`, for the MCP tools
 * (docs/mcp.md). Each ports what the old dashboard shows (spy4x/ringmaster-prototype
 * `src/dashboard/data.ts`), so both answer the same.
 *
 * Every function takes the API's `sql`, which maps column names to camelCase (`postgres.camel`).
 *
 * @module
 */
import type postgres from "postgres"
import { type Decision, failedJob, readRunResult, type RunMode } from "@domain/engine"
import { allRuns } from "./runs.ts"
import { leadingEvents, MAX_TEXT, TIMELINE, timelineDetail } from "@server/engine-run/+lib.ts"
import type { RunEventKind, RunTextOwner } from "@server/engine-runs/+lib.ts"
import { codeProject, engineTimeZone, type RunOwner } from "@server/engine-settings/+lib.ts"

const text = (value: string | null | undefined) => value?.trim() ? value : null

/** The parts of a run's result (`runs.result`) the tools show. */
export interface RunResult {
  summary: string | null
  needsOwner: string | null
  prs: string[]
  decision: Decision | null
}

/**
 * `runs.result` as a {@link RunResult}; `null` when it is not a JSON object. A malformed field
 * reads as empty and the rest is kept.
 */
export function parseResult(value: unknown): RunResult | null {
  const r = readRunResult(value)
  if (r === null) return null
  return {
    summary: text(r.summary),
    needsOwner: text(r.needs_owner),
    prs: r.prs ?? [],
    decision: r.decision ?? null,
  }
}

/**
 * A JSON column read as text: the API's `sql` would turn the keys of a parsed one to camelCase,
 * and the engine's own keys (`needs_owner`) must stay as they are.
 */
const fromJson = (value: string | null): unknown => value === null ? null : JSON.parse(value)

const iso = (at: Date | null) => at === null ? null : at.toISOString()

/** One run in a list. */
export interface RunRow {
  id: string
  name: string
  project: string
  mode: RunMode
  issue: string | null
  title: string | null
  status: string
  startedAt: string
  endedAt: string | null
  /** Micros, millionths of a dollar; `null` while the run has none. */
  costMicros: number | null
}

/** What {@link listRuns} filters on; every filter is optional but the limit. */
export interface RunFilter {
  project?: string
  status?: string
  since?: Date
  until?: Date
  limit: number
}

interface RunRecord extends RunOwner {
  id: string
  name: string
  mode: RunMode
  project: string | null
  title: string | null
  status: string
  startedAt: Date
  endedAt: Date | null
  costMicros: string | null
}

const runRow = (row: RunRecord, ownerOf: (name: string) => string = (name) => name): RunRow => ({
  id: row.id,
  name: row.name,
  project: ownerOf(row.project ?? codeProject(row.issue, row.cwd)),
  mode: row.mode,
  issue: row.issue,
  title: row.title,
  status: row.status,
  startedAt: row.startedAt.toISOString(),
  endedAt: iso(row.endedAt),
  costMicros: row.costMicros === null ? null : Number(row.costMicros),
})

/** How many rows {@link listRuns} fetches per cursor batch while filtering in code. */
const RUN_LIST_BATCH = 200

/**
 * Runs of both engines ({@link allRuns}) that `sees` lets through, newest first, at most
 * `filter.limit`. `since` and `until` bound the start, `until` excluded. A new run has no project
 * column, so the project filter runs in code on each row's project, and `sees` on each row, in
 * bounded cursor batches until `filter.limit` matching rows are collected.
 */
export async function listRuns(
  sql: postgres.Sql,
  filter: RunFilter,
  sees: (run: RunOwner) => boolean,
  ownerOf: (name: string) => string = (name) => name,
): Promise<RunRow[]> {
  const { project, status = null, since = null, until = null, limit } = filter
  if (limit <= 0) return []
  const target = project === undefined ? undefined : ownerOf(project)
  const batchSize = Math.max(limit, RUN_LIST_BATCH)
  const kept: RunRow[] = []
  let after: { cursorAt: string; id: string } | null = null
  while (kept.length < limit) {
    const batch: (RunRecord & { cursorAt: string })[] = await sql<
      (RunRecord & { cursorAt: string })[]
    >`
      SELECT r.id, r.name, r.mode, r.cwd, r.project, r.issue, r.title, r.status, r.started_at,
        r.started_at::text AS cursor_at, r.ended_at, r.cost_micros::text AS cost_micros, r.account
      FROM ${allRuns(sql)}
      WHERE (${status}::text IS NULL OR r.status = ${status})
        AND (${since}::timestamptz IS NULL OR r.started_at >= ${since})
        AND (${until}::timestamptz IS NULL OR r.started_at < ${until})
        AND ${
      after === null
        ? sql`TRUE`
        : sql`(r.started_at, r.id) < (${after.cursorAt}::timestamptz, ${after.id}::uuid)`
    }
      ORDER BY r.started_at DESC, r.id DESC
      LIMIT ${batchSize}
    `
    for (const row of batch) {
      if (!sees(row)) continue
      const mapped = runRow(row, ownerOf)
      if (target === undefined || mapped.project === target) {
        kept.push(mapped)
        if (kept.length === limit) break
      }
    }
    if (batch.length < batchSize) break
    const last = batch[batch.length - 1]
    after = { cursorAt: last.cursorAt, id: last.id }
  }
  return kept
}

/**
 * Event kinds a run's timeline shows: the old run page's, plus `handoff-nudge`, which that page
 * leaves out. `start` and `tool` never.
 */
export const TIMELINE_KINDS = [
  `note`,
  `end`,
  `stop-request`,
  `handoff-nudge`,
  `stop`,
  `over100`,
  `plan`,
]

/** The most events {@link getRun} answers, oldest first. */
export const RUN_EVENTS_MAX = 200

/** One run with its timeline and its parsed result. */
export interface RunDetail extends RunRow {
  model: string
  parent: string | null
  turns: number | null
  result: RunResult | null
  events: { at: string; kind: string; detail: string }[]
}

/**
 * Run `id` of either engine with its first {@link RUN_EVENTS_MAX} timeline events, each detail cut
 * to {@link MAX_TEXT} and together at most what {@link leadingEvents} keeps; `null` when
 * there is none, or when `sees` does not let it through. A new run's events come from
 * `run_events`, named and worded as its run page shows them ({@link TIMELINE},
 * {@link timelineDetail}).
 */
export async function getRun(
  sql: postgres.Sql,
  id: string,
  sees: (run: RunTextOwner) => boolean = () => true,
  ownerOf: (name: string) => string = (name) => name,
): Promise<RunDetail | null> {
  const [row] = await sql<(RunRecord & {
    model: string
    parent: string | null
    turns: number | null
    result: string | null
    newEngine: boolean
  })[]>`
    SELECT r.id, r.name, r.mode, r.model, r.cwd, r.project, r.parent, r.issue, r.title, r.status,
      r.started_at, r.ended_at, r.cost_micros::text AS cost_micros, r.turns,
      r.result::text AS result, r.new_engine, r.account
    FROM ${allRuns(sql)}
    WHERE r.id = ${id}
  `
  if (!row || !sees(row)) return null
  const events = row.newEngine ? await readNewEvents(sql, id) : await sql<
    { at: Date; kind: string; detail: string }[]
  >`
    SELECT at, kind, left(detail, ${MAX_TEXT}) AS detail FROM engine_events
    WHERE run_id = ${id} AND kind IN ${sql(TIMELINE_KINDS)}
    ORDER BY at, source_rowid
    LIMIT ${RUN_EVENTS_MAX}
  `
  const timeline = leadingEvents(events.map((event) => ({ ...event, at: event.at.toISOString() })))
  return {
    ...runRow(row, ownerOf),
    model: row.model,
    parent: row.parent,
    turns: row.turns,
    result: parseResult(fromJson(row.result)),
    events: failedJob(row) ? timeline.filter((event) => event.kind !== `end`) : timeline,
  }
}

/** The first {@link RUN_EVENTS_MAX} timeline events of the new engine's run `id`, oldest first. */
async function readNewEvents(
  sql: postgres.Sql,
  id: string,
): Promise<{ at: Date; kind: string; detail: string }[]> {
  const rows = await sql<{ at: Date; kind: RunEventKind; detail: string }[]>`
    SELECT at, kind, left(detail, ${MAX_TEXT}) AS detail FROM run_events
    WHERE run_id = ${id} AND kind = ANY(${Object.keys(TIMELINE).map(Number)}::int2[])
    ORDER BY at, id
    LIMIT ${RUN_EVENTS_MAX}
  `
  return rows.map((e) => ({
    at: e.at,
    kind: TIMELINE[e.kind]!,
    detail: timelineDetail(e.kind, e.detail),
  }))
}

/** The local day, `YYYY-MM-DD` in {@link engineTimeZone}, of `now`, as `engine_local_day`. */
export async function localDayOf(sql: postgres.Sql, now: Date): Promise<string> {
  const [{ day }] = await sql<{ day: string }[]>`SELECT engine_local_day(${now}) AS day`
  return day
}

/** Spend of one local day or one project, in micros. */
export interface SpendRow {
  runs: number
  micros: number
}

/** What the runs that started from local day `since` to `until`, both included, cost. */
export interface RunSpend {
  since: string
  until: string
  totalMicros: number
  days: (SpendRow & { day: string })[]
  projects: (SpendRow & { project: string })[]
}

/**
 * The cost of the runs that started on the local days from `since` to `until` (`YYYY-MM-DD`, both
 * included), by day and by project, days oldest first and projects costliest first. A day is
 * local midnight to local midnight in {@link engineTimeZone}, as the old dashboard's
 * today's spend and `engine_local_day` count it. Both engines' runs count ({@link allRuns}): an
 * old run without a cost counts as 0, a new one as its estimate. Only the runs of the projects
 * `sees` lets through count.
 */
export async function readRunSpend(
  sql: postgres.Sql,
  since: string,
  until: string,
  sees: (project: string) => boolean,
  ownerOf: (name: string) => string = (name) => name,
): Promise<RunSpend> {
  // Grouped by issue and folder too, because a new run's project is read from them in code.
  const rows = await sql<
    {
      day: string
      project: string | null
      issue: string | null
      cwd: string
      runs: number
      micros: string
    }[]
  >`
    SELECT engine_local_day(r.started_at) AS day, r.project, r.issue, r.cwd, count(*)::int AS runs,
      COALESCE(sum(r.cost_micros), 0)::text AS micros
    FROM ${allRuns(sql)}
    WHERE r.started_at >= (${since}::date)::timestamp AT TIME ZONE ${engineTimeZone()}
      AND r.started_at < (${until}::date + 1)::timestamp AT TIME ZONE ${engineTimeZone()}
    GROUP BY 1, 2, 3, 4
  `
  const days = new Map<string, SpendRow>()
  const projects = new Map<string, SpendRow>()
  const add = (map: Map<string, SpendRow>, key: string, runs: number, micros: number) => {
    const row = map.get(key) ?? { runs: 0, micros: 0 }
    map.set(key, { runs: row.runs + runs, micros: row.micros + micros })
  }
  let totalMicros = 0
  for (const row of rows) {
    const project = ownerOf(row.project ?? codeProject(row.issue, row.cwd))
    if (!sees(project)) continue
    const micros = Number(row.micros)
    totalMicros += micros
    add(days, row.day, row.runs, micros)
    add(projects, project, row.runs, micros)
  }
  return {
    since,
    until,
    totalMicros,
    days: [...days].map(([day, row]) => ({ day, ...row })).sort((a, b) => a.day < b.day ? -1 : 1),
    projects: [...projects].map(([project, row]) => ({ project, ...row })).sort((a, b) =>
      b.micros - a.micros || (a.project < b.project ? -1 : 1)
    ),
  }
}
