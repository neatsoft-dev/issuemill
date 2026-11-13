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
import { readAnswers, rowKey } from "@server/engine-overview/waiting.ts"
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

/** One choice of a decision. */
export type DecisionOption = typeof DecisionOptionType.infer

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

/** One open queue item. */
export interface QueueItem {
  issue: string
  title: string
  status: string
  reason: string | null
  attempts: number
  prs: string[]
  waitsOn: string[]
}

/** The queue as the old dashboard's card: counts by status, and the open items in its order. */
export interface Queue {
  counts: Record<string, number>
  open: QueueItem[]
}

/**
 * The queue of every project or of `project` (the repository of each item's issue): counts of
 * every status, and the blocked, waiting, claimed and queued items, blocked first, then by rank.
 */
export async function readQueue(sql: postgres.Sql, project: string | null): Promise<Queue> {
  const mine = (issue: string) => project === null || projectOf(issue, ``) === project
  const counts: Record<string, number> = {}
  for (
    const row of await sql<{ issue: string; status: string }[]>`
    SELECT issue, status FROM engine_queue
  `
  ) {
    if (mine(row.issue)) counts[row.status] = (counts[row.status] ?? 0) + 1
  }
  const open = await sql<(Omit<QueueItem, `prs` | `waitsOn`> & {
    waitsOn: string | null
    result: string | null
  })[]>`
    SELECT q.issue, q.title, q.status, q.reason, q.attempts, q.waits_on::text AS waits_on,
      r.result::text AS result
    FROM engine_queue q LEFT JOIN engine_runs r ON r.id = q.run_id
    WHERE q.status IN ('blocked', 'waiting', 'claimed', 'queued')
    ORDER BY CASE q.status WHEN 'blocked' THEN 0 WHEN 'waiting' THEN 1 WHEN 'claimed' THEN 2
      ELSE 3 END, q.rank, q.issue
  `
  return {
    counts,
    open: open.filter((row) => mine(row.issue)).map(({ result, waitsOn, ...row }) => ({
      ...row,
      prs: parseResult(fromJson(result))?.prs ?? [],
      waitsOn: texts(fromJson(waitsOn)),
    })),
  }
}

/** One thing only the owner can move: an open ask, or a blocked queue item without one. */
export interface WaitingRow {
  project: string
  /** An ask's kind, or `blocked` for a queue item. */
  kind: string
  title: string
  url: string | null
  issue: string | null
  runId: string | null
  reason: string
  since: string
  /** The ask's id and a decision's choices and context; `null` for a queue item. */
  ask: { id: string; options: DecisionOption[]; context: string } | null
}

/** What waits on the owner, and how fresh the GitHub part is. */
export interface Waiting {
  rows: WaitingRow[]
  /** The newest GitHub check of the projects shown; `null` when none was made. */
  checkedAt: string | null
  failures: { repo: string; at: string; error: string }[]
}

/** The reason of a blocked queue item that has none. */
export const BLOCKED_REASON = `Failed twice and needs a look.`

/**
 * What waits on the owner, of every project or of `project`, oldest first, as the old dashboard's
 * "Waiting on you" card: every open ask, and the blocked queue items no open decision or action
 * of their run covers. An ask is open when it is not closed and is not a run's decision whose
 * queue item moved on. A decision whose options are not valid is left out, and so is a row with
 * a live answer in this instance's `ask_answers`, matched as Now matches it.
 */
export async function readWaiting(sql: postgres.Sql, project: string | null): Promise<Waiting> {
  const mine = (name: string) => project === null || name === project
  const checks = (await sql<{ repo: string; checkedAt: Date; error: string | null }[]>`
    SELECT repo, checked_at, error FROM engine_waiting_checks
  `).filter((row) => mine(row.repo.split(`/`)[1] ?? ``))
  const asks = await sql<{
    id: string
    project: string
    issue: string | null
    runId: string | null
    kind: string
    question: string
    options: string
    context: string
    url: string | null
    createdAt: Date
  }[]>`
    SELECT id, project, issue, run_id, kind, question, options::text AS options, context, url,
      created_at
    FROM engine_asks a
    WHERE a.closed_at IS NULL AND NOT (a.kind = 'decision' AND a.source = a.run_id::text
      AND NOT EXISTS (SELECT 1 FROM engine_queue q WHERE q.issue = a.issue
        AND q.run_id = a.run_id AND q.status = 'blocked'))
    ORDER BY created_at, id
  `
  const rows: WaitingRow[] = []
  const asked = new Set<string>()
  for (const row of asks) {
    if (!mine(row.project)) continue
    const kind = row.kind
    let options: DecisionOption[] = []
    let context = row.context
    if (kind === `decision` || kind === `question`) {
      const decision = parseDecision({
        question: row.question,
        options: fromJson(row.options),
        context,
      })
      // A decision needs its options; a GitHub question without valid ones asks for text.
      if (decision) options = decision.options
      else if (kind === `decision`) continue
    }
    if (row.runId && (kind === `decision` || kind === `action`)) asked.add(row.runId)
    const reason = kind === `decision` ? `` : context
    if (kind !== `decision`) context = ``
    rows.push({
      project: row.project,
      kind,
      title: row.question,
      url: row.url,
      issue: row.issue,
      runId: row.runId,
      reason,
      since: row.createdAt.toISOString(),
      ask: { id: row.id, options, context },
    })
  }
  for (
    const row of await sql<{
      issue: string
      title: string
      reason: string | null
      runId: string | null
      updatedAt: Date
    }[]>`
    SELECT issue, title, reason, run_id, updated_at FROM engine_queue WHERE status = 'blocked'
  `
  ) {
    const name = projectOf(row.issue, ``)
    if (!mine(name) || (row.runId !== null && asked.has(row.runId))) continue
    rows.push({
      project: name,
      kind: `blocked`,
      title: row.title,
      url: null,
      issue: row.issue,
      runId: row.runId,
      reason: row.reason ?? BLOCKED_REASON,
      since: row.updatedAt.toISOString(),
      ask: null,
    })
  }
  // A row the owner answered on Now waits no longer; Undo lists it again.
  const keyOf = (row: WaitingRow) =>
    row.ask ? rowKey(row.ask.id, null, null) : rowKey(null, row.issue, new Date(row.since))
  const answers = await readAnswers(
    sql,
    rows.flatMap((row) => row.ask ? [row.ask] : []),
    rows.flatMap((row) =>
      row.ask === null && row.issue ? [{ issue: row.issue, updatedAt: new Date(row.since) }] : []
    ),
  )
  const answered = new Set(answers.map((a) => rowKey(a.askId, a.issue, a.blockedSince)))
  const open = rows.filter((row) => !answered.has(keyOf(row)))
  open.sort((a, b) => Date.parse(a.since) - Date.parse(b.since))
  const times = checks.map((row) => row.checkedAt.toISOString()).sort()
  return {
    rows: open,
    checkedAt: times.at(-1) ?? null,
    failures: checks.flatMap((row) =>
      row.error ? [{ repo: row.repo, at: row.checkedAt.toISOString(), error: row.error }] : []
    ),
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
export interface Spend {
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
export async function readSpend(sql: postgres.Sql, since: string, until: string): Promise<Spend> {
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
