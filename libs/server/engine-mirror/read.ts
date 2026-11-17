/**
 * Read-only queries over the mirrored engine tables (docs/engine-mirror.md), for the MCP tools
 * (docs/mcp.md). Each ports what the old dashboard shows (spy4x/ringmaster
 * `src/dashboard/data.ts`), so both answer the same.
 *
 * Every function takes the API's `sql`, which maps column names to camelCase (`postgres.camel`).
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { ENGINE_TIME_ZONE } from "./compare.ts"

/** The name for work in `~/sync/code` itself, outside any repository. */
export const WORKSPACE = `workspace`

/** The name for a session outside `~/sync/code`. */
export const OTHER = `other`

/**
 * The short project name of a run, as the old engine names it: the repository of its issue
 * (`spy4x/financy#12` → `financy`), else the folder under `sync/code/` in `cwd`, where a worktree
 * under `worktrees/<repo>/` counts as `<repo>`.
 */
export function projectOf(issue: string | null, cwd: string): string {
  const repo = issue?.match(/^[\w.-]+\/([\w.-]+)#\d+$/)?.[1]
  if (repo) return repo
  const parts = cwd.split(`/`).filter(Boolean)
  const at = parts.findIndex((part, i) => part === `sync` && parts[i + 1] === `code`)
  if (at === -1) return OTHER
  const rest = parts.slice(at + 2)
  if (rest[0] === `worktrees`) return rest[1] ?? WORKSPACE
  return rest[0] ?? WORKSPACE
}

const filled = type(/\S/)
const DecisionOptionType = type({ "+": `delete`, label: filled, detail: `string` })

/** A run's question for the owner, as the old engine checks it; the first option is its pick. */
const DecisionType = type({
  "+": `delete`,
  question: filled,
  context: `string`,
  options: DecisionOptionType.array().atLeastLength(1),
})

/** A run's decision; `null` for anything malformed, since a run's answer is untrusted. */
export function parseDecision(value: unknown): typeof DecisionType.infer | null {
  try {
    const out = DecisionType(value)
    return out instanceof type.errors ? null : out
  } catch {
    return null
  }
}

const text = (value: unknown) => typeof value === `string` && value.trim() ? value : null
const texts = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === `string`) : []

/** The parts of a run's result (`runs.result`) the tools show. */
export interface RunResult {
  summary: string | null
  needsOwner: string | null
  prs: string[]
  decision: typeof DecisionType.infer | null
}

/** `runs.result` as a {@link RunResult}; `null` when it is not a JSON object. */
export function parseResult(value: unknown): RunResult | null {
  if (typeof value !== `object` || value === null || Array.isArray(value)) return null
  const r = value as Record<string, unknown>
  return {
    summary: text(r.summary),
    needsOwner: text(r.needs_owner),
    prs: texts(r.prs),
    decision: r.decision === undefined ? null : parseDecision(r.decision),
  }
}

/**
 * A JSON column read as text: the API's `sql` would turn the keys of a parsed one to camelCase,
 * and the engine's own keys (`needs_owner`) must stay as they are.
 */
const fromJson = (value: string | null): unknown => value === null ? null : JSON.parse(value)

const usd = (micros: number | string | bigint | null) =>
  micros === null ? null : Number(micros) / 1e6
const iso = (at: Date | null) => at === null ? null : at.toISOString()

/** One run in a list. */
export interface RunRow {
  id: string
  name: string
  project: string
  mode: number
  issue: string | null
  title: string | null
  status: string
  startedAt: string
  endedAt: string | null
  costUsd: number | null
}

/** What {@link listRuns} filters on; every filter is optional but the limit. */
export interface RunFilter {
  project?: string
  status?: string
  since?: Date
  until?: Date
  limit: number
}

interface RunRecord {
  id: string
  name: string
  mode: number
  cwd: string
  project: string | null
  issue: string | null
  title: string | null
  status: string
  startedAt: Date
  endedAt: Date | null
  costMicros: string | null
}

const runRow = (row: RunRecord): RunRow => ({
  id: row.id,
  name: row.name,
  project: row.project ?? projectOf(row.issue, row.cwd),
  mode: row.mode,
  issue: row.issue,
  title: row.title,
  status: row.status,
  startedAt: row.startedAt.toISOString(),
  endedAt: iso(row.endedAt),
  costUsd: usd(row.costMicros),
})

/**
 * Runs newest first, at most `filter.limit`. `since` and `until` bound the start, `until`
 * excluded. The project is the column the engine fills on every run (`projectOf` at its start).
 */
export async function listRuns(sql: postgres.Sql, filter: RunFilter): Promise<RunRow[]> {
  const rows = await sql<RunRecord[]>`
    SELECT r.id, r.name, r.mode, r.cwd, r.project, r.issue, q.title, r.status, r.started_at,
      r.ended_at, r.cost_micros::text AS cost_micros
    FROM engine_runs r LEFT JOIN engine_queue q ON q.issue = r.issue
    WHERE (${filter.project ?? null}::text IS NULL OR r.project = ${filter.project ?? null})
      AND (${filter.status ?? null}::text IS NULL OR r.status = ${filter.status ?? null})
      AND (${filter.since ?? null}::timestamptz IS NULL OR r.started_at >= ${filter.since ?? null})
      AND (${filter.until ?? null}::timestamptz IS NULL OR r.started_at < ${filter.until ?? null})
    ORDER BY r.started_at DESC, r.id DESC
    LIMIT ${filter.limit}
  `
  return rows.map(runRow)
}

/** Event kinds a run's timeline shows, as the old run page: `start` and `tool` never. */
export const TIMELINE_KINDS = [`note`, `end`, `stop-request`, `stop`, `over100`, `plan`]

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

/** Run `id` with its first {@link RUN_EVENTS_MAX} timeline events; `null` when there is none. */
export async function getRun(sql: postgres.Sql, id: string): Promise<RunDetail | null> {
  const [row] = await sql<(RunRecord & {
    model: string
    parent: string | null
    turns: number | null
    result: string | null
  })[]>`
    SELECT r.id, r.name, r.mode, r.model, r.cwd, r.project, r.parent, r.issue, q.title, r.status,
      r.started_at, r.ended_at, r.cost_micros::text AS cost_micros, r.turns, r.result::text AS result
    FROM engine_runs r LEFT JOIN engine_queue q ON q.issue = r.issue
    WHERE r.id = ${id}
  `
  if (!row) return null
  const events = await sql<{ at: Date; kind: string; detail: string }[]>`
    SELECT at, kind, detail FROM engine_events
    WHERE run_id = ${id} AND kind IN ${sql(TIMELINE_KINDS)}
    ORDER BY at, source_rowid
    LIMIT ${RUN_EVENTS_MAX}
  `
  return {
    ...runRow(row),
    model: row.model,
    parent: row.parent,
    turns: row.turns,
    result: parseResult(fromJson(row.result)),
    events: events.map((event) => ({ ...event, at: event.at.toISOString() })),
  }
}

/** The local day, `YYYY-MM-DD` in {@link ENGINE_TIME_ZONE}, of `now`, as `engine_local_day`. */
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
 * local midnight to local midnight in {@link ENGINE_TIME_ZONE}, as the old dashboard's
 * `readTodayUsd` and `engine_local_day` count it; a run without a cost counts as 0.
 */
export async function readRunSpend(
  sql: postgres.Sql,
  since: string,
  until: string,
): Promise<RunSpend> {
  const rows = await sql<{ day: string; project: string | null; runs: number; micros: string }[]>`
    SELECT engine_local_day(started_at) AS day, project, count(*)::int AS runs,
      COALESCE(sum(cost_micros), 0)::text AS micros
    FROM engine_runs
    WHERE started_at >= (${since}::date)::timestamp AT TIME ZONE ${ENGINE_TIME_ZONE}
      AND started_at < (${until}::date + 1)::timestamp AT TIME ZONE ${ENGINE_TIME_ZONE}
    GROUP BY 1, 2
  `
  const days = new Map<string, SpendRow>()
  const projects = new Map<string, SpendRow>()
  const add = (map: Map<string, SpendRow>, key: string, runs: number, micros: number) => {
    const row = map.get(key) ?? { runs: 0, micros: 0 }
    map.set(key, { runs: row.runs + runs, micros: row.micros + micros })
  }
  let totalMicros = 0
  for (const row of rows) {
    const micros = Number(row.micros)
    totalMicros += micros
    add(days, row.day, row.runs, micros)
    add(projects, row.project ?? OTHER, row.runs, micros)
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
