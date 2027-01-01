/**
 * The new engine's own settings, which a pass with a live project decides on instead of the
 * mirror's copies, because those stop changing once the old engine is off (docs/queue-inputs.md,
 * "What it reads"). Read only.
 *
 * @module
 */
import type postgres from "postgres"
import {
  DEFAULT_ACCOUNT,
  groupPauseStop,
  type LoadLimits,
  noAccount,
  Provider,
  RunMode,
  runPlacement,
} from "@domain/engine"
import { RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { readGroupPauses } from "@server/engine-settings/group-pause.ts"
import { type GroupPool, readGroupPools } from "@server/engine-settings/project-pool.ts"
import {
  readDeletedGroupStops,
  readGroupHolds,
  readProjectGroups,
} from "@server/engine-settings/groups.ts"
import { readPriorities } from "@server/engine-settings/priorities.ts"
import { ENDED_RUNS, type EndedRun } from "./holds.ts"
import {
  type Inputs,
  loadLimitsOf,
  planningOf,
  readPaused,
  type Usage,
  USAGE_MAX_AGE_MS,
} from "./mirror.ts"
import { projectOf } from "./refs.ts"
import { readRanking } from "./standings.ts"
import { STANDSTILL_PUSH_MS } from "./standstill.ts"
import type { AccountHold } from "./stops.ts"
import { liveProjects, readPlanInputs } from "./store.ts"

/** One `engine_usage` row: one account's reading, with each window's reset when known. */
export interface UsageRow {
  session: number
  weekly: number
  read_at: Date
  session_resets_at?: Date | null
  weekly_resets_at?: Date | null
}

/**
 * The usage `row` holds at `now`, shown as information on Limits, or `null` when there is none or
 * it is 15 minutes old or more, or dated ahead. It holds nothing.
 */
export function ownUsage(row: UsageRow | undefined, now: Date): Usage | null {
  if (!row) return null
  const age = now.getTime() - row.read_at.getTime()
  return age >= 0 && age < USAGE_MAX_AGE_MS ? { session: row.session, weekly: row.weekly } : null
}

/**
 * Each account's last hold (`engine_account_holds`): a limit refusal's, written by `holdAccount` in
 * `engine-runs/limit-refusal.ts`, or one after two failed lead runs, written by `holdOnTwoFailures`
 * in `engine-runs/failure-pause.ts`; one that has passed has ended.
 */
export async function readAccountHolds(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Map<string, AccountHold>> {
  const rows = await sql<
    { account: string; until: Date; failures: boolean; signIn: boolean }[]
  >`
    SELECT account, until, failures_wait_ms IS NOT NULL AS failures, sign_in AS "signIn"
    FROM engine_account_holds`
  return new Map(
    rows.map((
      row,
    ) => [row.account, { until: row.until, failures: row.failures, signIn: row.signIn }]),
  )
}

/** The own pause in force: its reason and its end, `null` for none. */
export interface ActivePause {
  reason: string
  until: Date | null
}

/**
 * The own pause (`engine_pause`) in force at `now`, or `null`: a pause whose `until` is at or
 * before `now` has ended, though its row stays (docs/engine-pause.md, "A pause until a time").
 */
export async function readActivePause(
  sql: postgres.Sql | postgres.TransactionSql,
  now = new Date(),
): Promise<ActivePause | null> {
  const [row] = await sql<ActivePause[]>`
    SELECT reason, until FROM engine_pause WHERE until IS NULL OR until > ${now}`
  return row ? { reason: row.reason, until: row.until } : null
}

/** Why the new engine is paused at `now` (`engine_pause`), or `null`. */
export async function readOwnPause(
  sql: postgres.Sql | postgres.TransactionSql,
  now = new Date(),
): Promise<string | null> {
  return (await readActivePause(sql, now))?.reason ?? null
}

/**
 * The pause a pass obeys: the own pause, with its end, while a project is live, else the mirrored
 * one, which has no end.
 */
export async function readPassActivePause(
  sql: postgres.Sql,
  now = new Date(),
): Promise<ActivePause | null> {
  if ((await liveProjects(sql)).size > 0) return await readActivePause(sql, now)
  const reason = await readPaused(sql)
  return reason === null ? null : { reason, until: null }
}

/** Why a pass is paused: the own pause while a project is live, else the mirrored one. */
export async function readPassPause(sql: postgres.Sql): Promise<string | null> {
  return (await readPassActivePause(sql))?.reason ?? null
}

/**
 * The own lead ceiling (`engine_ceiling`, docs/engine-projects.md): its number, `null` for a stored
 * 0, which is no ceiling, or `undefined` without a row, also no ceiling.
 */
export async function readOwnCeiling(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<number | null | undefined> {
  const [row] = await sql<{ ceiling: number }[]>`SELECT max_leads AS ceiling FROM engine_ceiling`
  return row === undefined ? undefined : row.ceiling > 0 ? row.ceiling : null
}

/**
 * The own CPU limit (`engine_load_limits`, docs/queue-limits.md, "Set the CPU limit"), or
 * the default without a row.
 */
export async function readOwnLoadLimits(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<LoadLimits> {
  const [row] = await sql<LoadLimits[]>`
    SELECT pressure FROM engine_load_limits`
  return row === undefined ? loadLimitsOf(new Map()) : { ...row }
}

/**
 * Only Live turns zero into unlimited. Registered projects default to zero. A tooling repository
 * without a registration still needs its own explicit row. Unknown projects stay out of the map,
 * so the room check continues to refuse them. The mirror keeps its old interpretation of zero.
 */
export async function readOwnLimits(
  sql: postgres.Sql | postgres.TransactionSql,
  live: ReadonlySet<string>,
) {
  const rows = await sql<{ project: string; leads: number; registered: boolean }[]>`
    SELECT COALESCE(p.name, l.project) AS project, COALESCE(l.max_leads, 0) AS leads,
      p.name IS NOT NULL AS registered
    FROM projects_added p FULL JOIN v_lead_limits l ON l.project = p.name`
  return rows.map(({ project, leads, registered }) => ({
    project,
    max_leads: leads === 0 && live.has(project) ? Infinity : leads,
    registered: registered || live.has(project),
  }))
}

/**
 * Every registered project with its lead limit, 0 without one: the imported ones by position, then
 * the ones added in this instance by name.
 */
export function readOwnProjects(sql: postgres.Sql | postgres.TransactionSql) {
  return sql<{ name: string; repo: string; leads: number }[]>`
    SELECT p.name, p.repo, COALESCE(l.max_leads, 0) AS leads
    FROM projects_added p LEFT JOIN v_lead_limits l ON l.project = p.name
    ORDER BY p.position NULLS LAST, p.name`
}

/**
 * `inputs` with the `live` projects' issues' ended runs taken from `own` only (their last ended own
 * runs, newest first), never from the mirror.
 */
export function withOwnRuns(
  inputs: Inputs,
  live: ReadonlySet<string>,
  own: ReadonlyMap<string, EndedRun[]>,
): Inputs {
  const mirrored = [...inputs.endedRuns].filter(([issue]) => !live.has(projectOf(issue)))
  return { ...inputs, endedRuns: new Map([...mirrored, ...own]) }
}

/** The `live` projects' issues' last ended own runs, newest first, read in the tick's start reads. */
export async function readOwnRuns(
  tx: postgres.Sql | postgres.TransactionSql,
  live: ReadonlySet<string>,
): Promise<Map<string, EndedRun[]>> {
  const ended = await tx<
    { issue: string; status: RunStatus; startedAt: Date; endedAt: Date | null; result: unknown }[]
  >`
    SELECT issue, status, started_at AS "startedAt", ended_at AS "endedAt", result FROM (
      SELECT *, row_number() OVER (PARTITION BY issue ORDER BY started_at DESC, id DESC) AS n
        FROM runs WHERE issue IS NOT NULL AND status <> ${RunStatus.Running}
         AND split_part(split_part(issue, '#', 1), '/', 2) = ANY(${[...live]}::text[])) r
     WHERE n <= ${ENDED_RUNS} ORDER BY issue, n`
  const endedRuns = new Map<string, EndedRun[]>()
  for (const { issue, status, ...run } of ended) {
    endedRuns.set(issue, [...endedRuns.get(issue) ?? [], { ...run, status: STATUS_NAMES[status] }])
  }
  return endedRuns
}

/**
 * The settings that can refuse a start, read in the caller's transaction. A project's accounts are
 * its group's: holds, pauses and missing sign-ins hold it only while no account of the group may
 * start runs. Only the tick needs the data for ranking.
 */
export async function readStartInputs(
  tx: postgres.Sql | postgres.TransactionSql,
  now: Date,
  projects: readonly string[],
  live: ReadonlySet<string>,
) {
  const groupRows = await tx<{ project: string; group: string }[]>`
    SELECT project, group_id AS "group" FROM project_accounts`
  const groups = new Map(groupRows.map((row) => [row.project, row.group]))
  const pools = await readGroupPools(tx, now)
  const accountHolds = new Map<string, string>()
  for (const [project, group] of groups) {
    const reason = pools.get(group)?.reason
    if (reason) accountHolds.set(project, reason)
  }
  const activeGroupPauses = await readGroupPauses(tx, now)
  const projectOwners = activeGroupPauses.size === 0 ? new Map() : await readProjectGroups(tx)
  const groupPauses = new Map<string, string>()
  for (const [project, { group }] of projectOwners) {
    const pause = activeGroupPauses.get(group.id)
    if (pause) {
      groupPauses.set(
        project,
        groupPauseStop(group.name, pause.reason, pause.until?.toISOString() ?? null),
      )
    }
  }
  const stops = new Map(projects.filter((p) => !groups.has(p)).map((p) => [p, noAccount(p)]))
  for (const [project, reason] of await readDeletedGroupStops(tx)) stops.set(project, reason)
  // An explicit stop takes precedence over a missing account or deleted group.
  const manual = await tx<{ project: string; reason: string }[]>`
    SELECT project, reason FROM project_stops`
  for (const { project, reason } of manual) stops.set(project, reason)
  const inputs = {
    paused: await readOwnPause(tx, now),
    ceiling: await readOwnCeiling(tx) ?? null,
    limits: new Map((await readOwnLimits(tx, live)).map((row) => [row.project, row.max_leads])),
    stops,
    accountHolds,
    groupPauses,
    groupHolds: await readGroupHolds(tx, now),
  }
  return { inputs, pools, groups }
}

/**
 * The account the next run in `mode` of each project in `groups` would take from its group's pool,
 * without the projects whose pool has none for that mode. The pool names the account, so the
 * account and agent passed in decide nothing.
 */
export function nextAccounts(
  groups: ReadonlyMap<string, string>,
  pools: ReadonlyMap<string, GroupPool>,
  mode: RunMode,
): Map<string, string> {
  return new Map(
    [...groups].flatMap(([project, group]) => {
      const pool = pools.get(group)
      const target = pool && runPlacement(mode, DEFAULT_ACCOUNT, Provider.Claude, pool)
      return target ? [[project, target.account] as const] : []
    }),
  )
}

/** The tick adds focus, ranking, newer plans and live projects' own history to the start settings. */
export async function ownInputs(
  tx: postgres.Sql | postgres.TransactionSql,
  mirrored: Inputs,
  now: Date,
  live: ReadonlySet<string>,
): Promise<Inputs> {
  const projects = await readOwnProjects(tx)
  const { inputs, pools, groups } = await readStartInputs(
    tx,
    now,
    projects.map((p) => p.name),
    live,
  )
  const { limits } = inputs
  // Pace is read for the account the project's next write run would take.
  const paceAccounts = nextAccounts(groups, pools, RunMode.Write)
  const repoGroups = new Map(
    projects.flatMap((p) => {
      const group = groups.get(p.name)
      return group === undefined ? [] : [[p.repo, group] as const]
    }),
  )
  const priorities = await readPriorities(tx)
  const byName = new Map(projects.map((p) => [p.name, p]))
  // The priorities list projects known only from runs, the queue or a lead limit too; without a
  // registration they have no repository, so they cannot be queued.
  const focus = priorities.order.flatMap((name) => byName.get(name) ?? [])
    .filter((project) => (limits.get(project.name) ?? 0) > 0).map((project) => project.repo)
  const planning = await tx<{ key: string; value: string }[]>`
    SELECT key, value FROM initial_planning`
  const { orders, planInputs } = planningOf(new Map(planning.map((r) => [r.key, r.value])), focus)
  for (const [repo, own] of await readPlanInputs(tx)) {
    const last = planInputs.get(repo)
    if (!focus.includes(repo)) continue
    if (last && Date.parse(own.at) <= Date.parse(last.at)) continue
    planInputs.set(repo, { at: own.at, refs: own.refs })
    if (own.order) orders.set(repo, own.order)
  }
  const [{ standstill }] = await tx<{ standstill: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM engine_standstills
       WHERE ended_at IS NULL
         AND started_at <= ${new Date(now.getTime() - STANDSTILL_PUSH_MS)}
    ) AS standstill`
  return withOwnRuns(
    {
      ...mirrored,
      ...inputs,
      orders,
      planInputs,
      loadLimits: await readOwnLoadLimits(tx),
      repoGroups,
      focus,
      ranking: await readRanking(tx, priorities, now, paceAccounts),
      standstill,
    },
    live,
    await readOwnRuns(tx, live),
  )
}
