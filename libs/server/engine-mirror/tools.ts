/**
 * The MCP tools over the engine mirror (docs/mcp.md): their names, their input as JSON Schema
 * built from arktype types, and the call that checks the arguments and reads the answer. The
 * protocol itself is the API's (`apps/api/routes/mcp.ts`); this module holds no transport.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import {
  getRun,
  listRuns,
  localDayOf,
  type Queue,
  readQueue,
  readSpend,
  readWaiting,
  type RunDetail,
  type RunFilter,
  type RunRow,
  type Spend,
  type Waiting,
} from "./read.ts"
import { ENGINE_TIME_ZONE } from "./compare.ts"

/** What the tools read; {@link engineReader} over Postgres, a fake in tests. */
export interface EngineReader {
  listRuns(filter: RunFilter): Promise<RunRow[]>
  getRun(id: string): Promise<RunDetail | null>
  queue(project: string | null): Promise<Queue>
  waiting(project: string | null): Promise<Waiting>
  /** Today's local day, `YYYY-MM-DD`, as `engine_local_day` names it. */
  today(): Promise<string>
  spend(since: string, until: string): Promise<Spend>
}

/** The reader over the API's `sql` (camelCase columns), with `now` for today. */
export function engineReader(sql: postgres.Sql, now: () => Date = () => new Date()): EngineReader {
  return {
    listRuns: (filter) => listRuns(sql, filter),
    getRun: (id) => getRun(sql, id),
    queue: (project) => readQueue(sql, project),
    waiting: (project) => readWaiting(sql, project),
    today: () => localDayOf(sql, now()),
    spend: (since, until) => readSpend(sql, since, until),
  }
}

/** Arguments a tool refused, or a tool that does not exist: the caller's mistake, never a crash. */
export class ToolInputError extends Error {
  override name = `ToolInputError`
}

/** How many runs `list_runs` answers without a `limit`. */
export const RUN_LIST_DEFAULT = 20

/** The longest range `spend` reads, in days. */
export const SPEND_DAYS_MAX = 366

const project = `0 < string <= 100`
const instant = type(`string <= 40`).and(`string.date.iso`)
const day = type(/^\d{4}-\d{2}-\d{2}$/)

const ProjectInput = type({ "+": `reject`, "project?": project })

/** Each tool's input, by name. Unknown keys are refused, so a misspelt filter is not ignored. */
const INPUTS = {
  list_runs: type({
    "+": `reject`,
    "project?": project,
    "status?": `0 < string <= 40`,
    "since?": instant,
    "until?": instant,
    "limit?": `1 <= number.integer <= 100`,
  }),
  get_run: type({ "+": `reject`, id: `string.uuid` }),
  queue: ProjectInput,
  needs_me: ProjectInput,
  spend: type({ "+": `reject`, "since?": day, "until?": day }),
}

/** A tool's name. */
export type ToolName = keyof typeof INPUTS

const DESCRIPTIONS: Record<ToolName, string> = {
  list_runs: `Ringmaster's runs, newest first. Filters: project, status, since and until (ISO ` +
    `times bounding the start, until excluded), limit 1 to 100 (default ${RUN_LIST_DEFAULT}).`,
  get_run: `One run by id, with its timeline events and its result: summary, needs_owner, ` +
    `decision and prs.`,
  queue: `The work queue: counts by status, and the blocked, waiting, claimed and queued ` +
    `items, blocked first, then by rank. Optional project.`,
  needs_me: `What waits on the owner, oldest first: open asks, and blocked queue items no ` +
    `open ask of their run covers, without the ones answered on Now. Optional project.`,
  spend: `What runs cost, by local day and by project (Asia/Ho_Chi_Minh), from since to until ` +
    `(YYYY-MM-DD, both included, default today, at most ${SPEND_DAYS_MAX} days), and today's ` +
    `total. In USD.`,
}

/** Every tool as `tools/list` answers it. */
export const TOOLS: {
  name: ToolName
  description: string
  inputSchema: Record<string, unknown>
}[] = (Object.keys(INPUTS) as ToolName[]).map((name) => ({
  name,
  description: DESCRIPTIONS[name],
  inputSchema: INPUTS[name].toJsonSchema() as Record<string, unknown>,
}))

const isToolName = (name: string): name is ToolName => Object.hasOwn(INPUTS, name)

/** `value` as a real calendar day, or a refusal: `2026-02-30` matches the pattern but is none. */
function realDay(value: string, field: string): string {
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new ToolInputError(`${field} must be a real day`)
  }
  return value
}

/** `value` as a time, or a refusal: the ISO pattern also takes forms `Date` cannot read. */
function realInstant(value: string, field: string): Date {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) throw new ToolInputError(`${field} must be an ISO time`)
  return parsed
}

const dayNumber = (value: string) => Date.parse(`${value}T00:00:00Z`) / 86_400_000
const usd = (micros: number) => micros / 1e6

/**
 * Calls tool `name` with `args` and answers its result, ready to be sent as JSON. Throws
 * {@link ToolInputError} for an unknown tool or arguments its input refuses; `get_run` of an id
 * that has no run answers `{ run: null }`.
 */
export async function callTool(
  reader: EngineReader,
  name: string,
  args: unknown,
): Promise<unknown> {
  if (!isToolName(name)) throw new ToolInputError(`Unknown tool`)
  const input = INPUTS[name](args ?? {})
  if (input instanceof type.errors) throw new ToolInputError(input.summary)
  switch (name) {
    case `list_runs`: {
      const { since, until, limit, ...filter } = input as typeof INPUTS.list_runs.infer
      const runs = await reader.listRuns({
        ...filter,
        since: since === undefined ? undefined : realInstant(since, `since`),
        until: until === undefined ? undefined : realInstant(until, `until`),
        limit: limit ?? RUN_LIST_DEFAULT,
      })
      return { runs }
    }
    case `get_run`:
      return { run: await reader.getRun((input as typeof INPUTS.get_run.infer).id) }
    case `queue`:
      return await reader.queue((input as typeof ProjectInput.infer).project ?? null)
    case `needs_me`:
      return await reader.waiting((input as typeof ProjectInput.infer).project ?? null)
    case `spend`: {
      const range = input as typeof INPUTS.spend.infer
      const today = await reader.today()
      const since = realDay(range.since ?? today, `since`)
      const until = realDay(range.until ?? today, `until`)
      const days = dayNumber(until) - dayNumber(since) + 1
      if (days < 1) throw new ToolInputError(`until must not be before since`)
      if (days > SPEND_DAYS_MAX) throw new ToolInputError(`At most ${SPEND_DAYS_MAX} days`)
      const spend = await reader.spend(since, until)
      const todayMicros = since === today && until === today
        ? spend.totalMicros
        : (await reader.spend(today, today)).totalMicros
      return {
        zone: ENGINE_TIME_ZONE,
        today: { day: today, usd: usd(todayMicros) },
        since,
        until,
        totalUsd: usd(spend.totalMicros),
        days: spend.days.map(({ micros, ...row }) => ({ ...row, usd: usd(micros) })),
        projects: spend.projects.map(({ micros, ...row }) => ({ ...row, usd: usd(micros) })),
      }
    }
  }
}
