/**
 * The MCP tools over the engine mirror (docs/mcp.md): their names, their input as JSON Schema
 * built from arktype types, and the call that checks the arguments and reads the answer. The
 * protocol itself is the API's (`apps/api/routes/mcp.ts`); this module holds no transport.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import type { UserRole } from "@domain/identity"
import {
  Day,
  dayRange,
  type DecisionChoice,
  type EngineQueue,
  type EngineWaiting,
  type GroupLimit,
  projectOf,
  type SignInHold,
  type WaitingFailure,
} from "@domain/engine"
import { readQueue } from "./queue.ts"
import { readSignIns } from "./sign-ins.ts"
import { readWaiting } from "./waiting.ts"
import {
  getRun,
  listRuns,
  localDayOf,
  readRunSpend,
  type RunDetail,
  type RunFilter,
  type RunRow,
  type RunSpend,
} from "./read.ts"
import {
  engineTimeZone,
  type GroupScope,
  inScope,
  readAccountGroups,
  readHeldGroups,
  readProjectGroups,
  readRunScope,
  readTokenScope,
} from "@server/engine-settings/+lib.ts"
import { readRunTextScope } from "@server/engine-runs/+lib.ts"
import { cutQueueItem, cutRow, issueScope, projectScope } from "./project-scope.ts"
import { readProjectAliases } from "./project-aliases.ts"
import { readProjectNames } from "./projects.ts"
import { cutRunDetail, cutRunRow } from "./cut-run.ts"

/** One row of `needs_me`: an open ask, or a blocked queue item without one. */
export interface NeedsMeRow {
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
  ask: { id: string; options: DecisionChoice[]; context: string } | null
}

/**
 * What `needs_me` answers: the rows not answered on Now, how fresh the GitHub part is, and the
 * live sign-in holds and held groups, which stop new runs.
 */
export interface NeedsMe {
  rows: NeedsMeRow[]
  /** The newest GitHub check of the projects shown; `null` when none was made. */
  checkedAt: string | null
  failures: WaitingFailure[]
  /** Live sign-in holds of runs without an issue, as Now lists them; `id` is the run's. */
  signIns: SignInHold[]
  /** Groups held by their daily limit, as Now lists them. */
  heldGroups: GroupLimit[]
}

/**
 * Now's "Needs you" rows (`readWaiting`) as `needs_me` answers them: a row with a live answer is
 * left out, since it waits no longer (Undo lists it again), and an ask's id, options and context
 * move under `ask`. `stops` passes through.
 */
export function needsMe(
  waiting: EngineWaiting,
  stops: Pick<NeedsMe, "signIns" | "heldGroups">,
): NeedsMe {
  return {
    ...stops,
    rows: waiting.rows.flatMap((row) =>
      row.answer !== null ? [] : [{
        project: row.project,
        kind: row.kind,
        title: row.title,
        url: row.url,
        issue: row.issue,
        runId: row.runId,
        reason: row.reason,
        since: row.since,
        ask: row.askId === null
          ? null
          : { id: row.askId, options: row.options, context: row.context },
      }]
    ),
    checkedAt: waiting.checkedAt,
    failures: waiting.failures,
  }
}

/** What the tools read; {@link tokenReader} over Postgres, a fake in tests. */
export interface EngineReader {
  listRuns(filter: RunFilter): Promise<RunRow[]>
  getRun(id: string): Promise<RunDetail | null>
  queue(project: string | null, limit: number): Promise<EngineQueue>
  waiting(project: string | null): Promise<NeedsMe>
  /** Today's local day, `YYYY-MM-DD`, as `engine_local_day` names it. */
  today(): Promise<string>
  spend(since: string, until: string): Promise<RunSpend>
}

/** The longest an MCP database read may run, in milliseconds. */
export const MCP_READ_TIMEOUT_MS = 10_000

/**
 * Runs `run` in a read-only transaction with a transaction-local `statement_timeout`, so a slow
 * MCP read cannot hold a pool connection or change the timeout for other queries. Non-positive
 * finite values are clamped to 1 ms because `0` disables `statement_timeout` in Postgres.
 */
async function withReadTimeout<T>(
  sql: postgres.Sql,
  timeoutMs: number,
  run: (db: postgres.Sql) => Promise<T>,
): Promise<T> {
  const ms = Number.isFinite(timeoutMs) ? Math.max(1, Math.trunc(timeoutMs)) : MCP_READ_TIMEOUT_MS
  return await sql.begin(`read only`, async (tx) => {
    await tx`SELECT set_config('statement_timeout', ${String(ms)}, true)`
    return await run(tx as unknown as postgres.Sql)
  })
}

/**
 * The reader over the API's `sql` (camelCase columns) of what `scope` sees, with `now` for today.
 * The runs are those of the groups `scope` sees, as the Runs page reads them (`readRunScope`: a
 * run's project's group, else its account's); the queue, the waiting rows and the spend are those
 * of the projects of those groups, as Now and the Spend page read them (`projectScope`). The queue
 * and the waiting rows are Now's reads, so the tools and Now answer by one rule. In the runs, the
 * queue and the waiting rows, an issue of a project `scope` does not see is cut by each one's own
 * project ({@link issueScope}), as Now and a run's page cut it. `needs_me`'s sign-ins and held
 * groups are those Now lists for `scope`, read at `now`.
 * One run's text follows the run page's rule for person `viewerId` ({@link readRunTextScope}).
 */
function engineReader(
  sql: postgres.Sql,
  scope: GroupScope,
  viewerId: number | undefined,
  now: () => Date,
  readTimeoutMs: number = MCP_READ_TIMEOUT_MS,
): EngineReader {
  const sees = async (db: postgres.Sql) => {
    const aliases = await readProjectAliases(db)
    return {
      sees: projectScope(scope, await readProjectGroups(db), aliases.ownerOf).sees,
      ownerOf: aliases.ownerOf,
    }
  }
  /** The projects `scope` sees, and what it sees of the issues from a row of project `own`. */
  const viewer = async (db: postgres.Sql) => {
    const aliases = await readProjectAliases(db)
    const groups = await readProjectGroups(db)
    const names = aliases.knownNames(await readProjectNames(db, aliases))
    return {
      aliases,
      sees: projectScope(scope, groups, aliases.ownerOf).sees,
      from: (own: string) => issueScope(scope, groups, names, own, aliases.ownerOf),
    }
  }
  /** The sign-ins and held groups `scope` sees; with `project`, only its account's and group's. */
  const stops = async (db: postgres.Sql, project: string | null) => {
    const at = now()
    const aliases = await readProjectAliases(db)
    const groups = await readProjectGroups(db)
    const signIns = await readSignIns(db, at, scope, groups)
    const heldGroups = (await readHeldGroups(db, at)).filter((group) => inScope(scope, group.id))
    if (project === null) return { signIns, heldGroups }
    const own = groups.get(aliases.ownerOf(project))
    const accounts = await readAccountGroups(db)
    return {
      signIns: signIns.filter((signIn) =>
        own !== undefined && accounts.get(signIn.account)?.id === own.group.id
      ),
      heldGroups: heldGroups.filter((group) => group.id === own?.group.id),
    }
  }
  return {
    listRuns: (filter) =>
      withReadTimeout(sql, readTimeoutMs, async (db) => {
        const { aliases, from } = await viewer(db)
        const runs = await listRuns(
          db,
          filter,
          await readRunScope(db, scope, aliases.ownerOf),
          aliases.ownerOf,
        )
        return runs.map((run) => cutRunRow(run, from(run.project)))
      }),
    getRun: (id) =>
      withReadTimeout(sql, readTimeoutMs, async (db) => {
        const { aliases, from } = await viewer(db)
        const run = await getRun(
          db,
          id,
          await readRunTextScope(db, scope, viewerId, aliases.ownerOf),
          aliases.ownerOf,
        )
        return run && cutRunDetail(run, from(run.project))
      }),
    queue: (project, limit) =>
      withReadTimeout(sql, readTimeoutMs, async (db) => {
        const { aliases, sees, from } = await viewer(db)
        const queue = await readQueue(db, project, limit, sees, aliases)
        return {
          ...queue,
          open: queue.open.map((item) =>
            cutQueueItem(item, from(aliases.ownerOf(projectOf(item.issue, ``, ``))))
          ),
        }
      }),
    waiting: (project) =>
      withReadTimeout(sql, readTimeoutMs, async (db) => {
        const { aliases, sees, from } = await viewer(db)
        const waiting = await readWaiting(db, project, sees, aliases)
        return needsMe(
          { ...waiting, rows: waiting.rows.map((row) => cutRow(row, from(row.project))) },
          await stops(db, project),
        )
      }),
    today: () => withReadTimeout(sql, readTimeoutMs, (db) => localDayOf(db, now())),
    spend: (since, until) =>
      withReadTimeout(sql, readTimeoutMs, async (db) => {
        const { sees: canSee, ownerOf } = await sees(db)
        return readRunSpend(db, since, until, canSee, ownerOf)
      }),
  }
}

/**
 * What the tools read for `token`, whose owner has live role `role`: its {@link readTokenScope}. A
 * token made for a group opens no chat's run, because a chat about recent runs is told of all its
 * starter's groups. An approved app (`groupId` `null`) opens the chats its owner may open.
 */
export async function tokenReader(
  sql: postgres.Sql,
  token: { userId: number; groupId: string | null },
  role: UserRole | null,
  now: () => Date = () => new Date(),
  readTimeoutMs: number = MCP_READ_TIMEOUT_MS,
): Promise<EngineReader> {
  const viewerId = token.groupId === null ? token.userId : undefined
  const scope = await withReadTimeout(sql, readTimeoutMs, (db) => readTokenScope(db, token, role))
  return engineReader(sql, scope, viewerId, now, readTimeoutMs)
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
/**
 * An ISO time, read as a `Date`. The ISO pattern also takes forms `Date` cannot read (`2026-W01`);
 * arktype reads those as an invalid `Date`, which no date range holds, so they are refused.
 */
const instant = type(`string <= 40`).and(`string.date.iso.parse`)
  .to(type(`Date`).atOrAfter(new Date(-8.64e15)).describe(`an ISO time`))

const QUEUE_DEFAULT = 50

/** The range `spend` reads, once its days default to today. */
const SpendDays = dayRange(SPEND_DAYS_MAX)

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
  queue: type({ "+": `reject`, "project?": project, "limit?": `1 <= number.integer <= 200` }),
  needs_me: type({ "+": `reject`, "project?": project }),
  spend: type({ "+": `reject`, "since?": Day, "until?": Day }),
}

/** A tool's name. */
export type ToolName = keyof typeof INPUTS

const DESCRIPTIONS: Record<ToolName, string> = {
  list_runs: `Issuemill's runs, newest first. Filters: project, status, since and until (ISO ` +
    `times bounding the start, until excluded), limit 1 to 100 (default ${RUN_LIST_DEFAULT}).`,
  get_run: `One run by id, with its timeline events and its result: summary, needs_owner, ` +
    `decision and prs.`,
  queue: `The work queue: counts by status, and the blocked, waiting, claimed and queued ` +
    `items, blocked first, then by rank, each with its source (why the planner queued it: ` +
    `p1, p1-tooling, tooling, milestone:<title>, backlog, unblock:<issue> or unfinished). ` +
    `Optional project and limit 1 to 200 (default ${QUEUE_DEFAULT}). ` +
    `The total counts all matching open items before the limit.`,
  needs_me: `What waits on the owner, oldest first: open asks, and blocked queue items no ` +
    `open ask of their run covers, without the ones answered on Now. Also what holds new ` +
    `runs now: accounts whose sign-in expired, found by a run without an issue (signIns; retried ` +
    `after an hour, refused again until someone signs in), and groups at their daily limit ` +
    `(heldGroups; until the next day or a higher limit). Optional project.`,
  spend:
    `What runs cost, by local day (in the engine's zone) and by project, from since to until ` +
    `(YYYY-MM-DD, both included, default today, at most ${SPEND_DAYS_MAX} days), and today's ` +
    `total. In micros, millionths of a US dollar.`,
}

/** Every tool as `tools/list` answers it. */
export const TOOLS: {
  name: ToolName
  description: string
  inputSchema: Record<string, unknown>
}[] = (Object.keys(INPUTS) as ToolName[]).map((name) => ({
  name,
  description: DESCRIPTIONS[name],
  // The input side, since the times are read into a `Date`; the real-day check has no JSON Schema,
  // so the schema shows the day's pattern alone.
  inputSchema: INPUTS[name].in.toJsonSchema({
    fallback: { predicate: (ctx) => ctx.base },
  }) as Record<string, unknown>,
}))

const isToolName = (name: string): name is ToolName => Object.hasOwn(INPUTS, name)

/** What a tool's type answered, or its refusal as a {@link ToolInputError}. */
function checked<T>(input: T | type.errors): T {
  if (input instanceof type.errors) throw new ToolInputError(input.summary)
  return input
}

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
  args ??= {}
  switch (name) {
    case `list_runs`: {
      const { limit, ...filter } = checked(INPUTS.list_runs(args))
      return { runs: await reader.listRuns({ ...filter, limit: limit ?? RUN_LIST_DEFAULT }) }
    }
    case `get_run`:
      return { run: await reader.getRun(checked(INPUTS.get_run(args)).id) }
    case `queue`: {
      const { project, limit } = checked(INPUTS.queue(args))
      const { counts, open } = await reader.queue(project ?? null, limit ?? QUEUE_DEFAULT)
      const { blocked = 0, waiting = 0, claimed = 0, queued = 0 } = counts
      return { counts, open, total: blocked + waiting + claimed + queued }
    }
    case `needs_me`:
      return await reader.waiting(checked(INPUTS.needs_me(args)).project ?? null)
    case `spend`: {
      const asked = checked(INPUTS.spend(args))
      const today = await reader.today()
      const range = SpendDays({ from: asked.since ?? today, to: asked.until ?? today })
      if (range instanceof type.errors) throw new ToolInputError(`since to until ${range.summary}`)
      const { from: since, to: until } = range
      const spend = await reader.spend(since, until)
      const todayMicros = since === today && until === today
        ? spend.totalMicros
        : (await reader.spend(today, today)).totalMicros
      return {
        zone: engineTimeZone(),
        today: { day: today, micros: todayMicros },
        since,
        until,
        totalMicros: spend.totalMicros,
        days: spend.days,
        projects: spend.projects,
      }
    }
  }
}
