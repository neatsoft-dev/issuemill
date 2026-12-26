/**
 * The new engine's own settings, which a pass with a live project decides on instead of the
 * mirror's copies, because those stop changing once the old engine is off (docs/engine-queue.md,
 * "What it reads"). Read only.
 *
 * @module
 */
import type postgres from "postgres"
import { accountOf, DEFAULT_ACCOUNT, type LoadLimits, noAccount } from "@domain/engine"
import { RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { readAccountPauses } from "@server/engine-settings/account-pause.ts"
import { readRunPools } from "@server/engine-settings/group-pools.ts"
import { install } from "@server/engine-settings/install.ts"
import { readDeletedGroupStops, readGroupHolds } from "@server/engine-settings/groups.ts"
import { readPriorities } from "@server/engine-settings/priorities.ts"
import { EMPTY_PARK_RUNS, type EndedRun } from "./holds.ts"
import { readOwnIdleHolds } from "./idle-hold.ts"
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
import { type AccountHold, accountStop } from "./stops.ts"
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
 * The own load-hold limits (`engine_load_limits`, docs/engine-queue.md, "Set the load limits"), or
 * the default limits without a row.
 */
export async function readOwnLoadLimits(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<LoadLimits> {
  const [row] = await sql<LoadLimits[]>`
    SELECT pressure, ci, pressure_other AS "pressureOther", ci_other AS "ciOther",
           finish_cap AS "finishCap"
      FROM engine_load_limits`
  return row === undefined ? loadLimitsOf(new Map()) : { ...row }
}

/** The lead limits in force, including those imported from the old engine. */
export function readOwnLimits(sql: postgres.Sql | postgres.TransactionSql) {
  return sql<{ project: string; max_leads: number }[]>`
    SELECT project, max_leads FROM v_lead_limits`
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

/** What the new engine's own runs give a pass with live projects ({@link withOwnRuns}). */
export interface OwnRuns {
  /** Each project's own idle hold (`project_idle_holds`), an ISO time, ended or not. */
  idleHolds: Map<string, string>
  /** The live projects' issues' last ended own runs, newest first. */
  endedRuns: Map<string, EndedRun[]>
  /** The own running runs marked finishing (`runs.finishing`). */
  finishing: number
}

/**
 * `inputs` with the `live` projects' idle holds and issues' ended runs taken from `own` only, never
 * from the mirror, and the own finishing runs added to the old engine's, which may still run.
 */
export function withOwnRuns(inputs: Inputs, live: ReadonlySet<string>, own: OwnRuns): Inputs {
  const mirrored = <T>(map: Map<string, T>, key: (k: string) => string) =>
    [...map].filter(([k]) => !live.has(key(k)))
  return {
    ...inputs,
    idleHolds: new Map([
      ...mirrored(inputs.idleHolds, (project) => project),
      ...[...own.idleHolds].filter(([project]) => live.has(project)),
    ]),
    endedRuns: new Map([...mirrored(inputs.endedRuns, projectOf), ...own.endedRuns]),
    finishing: inputs.finishing + own.finishing,
  }
}

/** The new engine's own runs for the `live` projects, read in the tick's start reads. */
export async function readOwnRuns(
  tx: postgres.Sql | postgres.TransactionSql,
  live: ReadonlySet<string>,
): Promise<OwnRuns> {
  const ended = await tx<
    { issue: string; status: RunStatus; startedAt: Date; endedAt: Date | null; result: unknown }[]
  >`
    SELECT issue, status, started_at AS "startedAt", ended_at AS "endedAt", result FROM (
      SELECT *, row_number() OVER (PARTITION BY issue ORDER BY started_at DESC, id DESC) AS n
        FROM runs WHERE issue IS NOT NULL AND status <> ${RunStatus.Running}
         AND split_part(split_part(issue, '#', 1), '/', 2) = ANY(${[...live]}::text[])) r
     WHERE n <= ${EMPTY_PARK_RUNS} ORDER BY issue, n`
  const endedRuns = new Map<string, EndedRun[]>()
  for (const { issue, status, ...run } of ended) {
    endedRuns.set(issue, [...endedRuns.get(issue) ?? [], { ...run, status: STATUS_NAMES[status] }])
  }
  const [{ finishing }] = await tx<{ finishing: number }[]>`
    SELECT COUNT(*)::int AS finishing FROM runs
     WHERE status = ${RunStatus.Running} AND finishing`
  return { idleHolds: await readOwnIdleHolds(tx), endedRuns, finishing }
}

/**
 * Each project's account (`accounts`) and, by account, why nothing on it starts at `now`
 * (`accountHolds`): `accountStop`'s reason, unless its group pool offers another account.
 */
export async function readOwnAccountHolds(
  tx: postgres.Sql | postgres.TransactionSql,
  now: Date,
): Promise<{ accounts: Map<string, string>; accountHolds: Map<string, string> }> {
  const accountRows = await tx<{ project: string; account: string }[]>`
    SELECT project, account FROM project_accounts`
  const offered = new Set(
    (await tx<{ account: string }[]>`SELECT account FROM engine_accounts`).map((row) =>
      row.account
    ),
  )
  const accounts = new Map(accountRows.map((row) => [row.project, row.account]))
  const held = await readAccountHolds(tx)
  const pauses = await readAccountPauses(tx, now)
  const pools = await readRunPools(tx, install().groupPools, now)
  const accountHolds = new Map<string, string>()
  for (const account of new Set([DEFAULT_ACCOUNT, ...accounts.values()])) {
    const hold = accountStop(
      account,
      offered.has(account),
      held.get(account),
      now,
      pauses.get(account),
    )
    const pool = pools.get(account)
    if (pool?.available.length) continue
    if (hold !== null) accountHolds.set(account, hold)
    else if (pool) accountHolds.set(account, `no eligible account in its group pool`)
  }
  return { accounts, accountHolds }
}

/**
 * `mirrored` with the pause, lead limits, project stops (a deleted group's projects among them),
 * focus (in the priorities' order),
 * "Focus today" replaced by the new engine's own, the projects' accounts, each held account's reason (`accountStop`) and each project held by its
 * group's daily limit or its group's deletion (`readGroupHolds`) added, read
 * in the tick's start reads along with the ceiling and load limits. A newer planning
 * input supersedes the imported one and replaces the order once a planning run's answer gave
 * one (`apply-plan.ts`). The ranking (`standings.ts`) reads the same priorities.
 * The `live` projects' idle holds, empty-park
 * rests and the finishing count read the own runs too ({@link withOwnRuns}).
 */
export async function ownInputs(
  tx: postgres.Sql | postgres.TransactionSql,
  mirrored: Inputs,
  now: Date,
  live: ReadonlySet<string>,
): Promise<Inputs> {
  const { accounts, accountHolds } = await readOwnAccountHolds(tx, now)
  const ceiling = await readOwnCeiling(tx)
  const loadLimits = await readOwnLoadLimits(tx)
  const limits = await readOwnLimits(tx)
  const stops = await tx<{ project: string; reason: string }[]>`
    SELECT project, reason FROM project_stops`
  const projects = await readOwnProjects(tx)
  const repoAccounts = new Map(
    projects.flatMap((p) => {
      const account = accountOf(accounts, p.name)
      return account === null ? [] : [[p.repo, account] as const]
    }),
  )
  const priorities = await readPriorities(tx, now)
  const byName = new Map(projects.map((p) => [p.name, p]))
  // The priorities list projects known only from runs, the queue or a lead limit too; without a
  // registration they have no repository, so they cannot be queued.
  const queued = (names: readonly string[]) => names.filter((name) => byName.has(name))
  const focus = queued(priorities.order).filter((name) => byName.get(name)!.leads > 0)
    .map((name) => byName.get(name)!.repo)
  const focusToday = queued(priorities.focus).map((name) => byName.get(name)!.repo)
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
  return withOwnRuns(
    {
      ...mirrored,
      orders,
      planInputs,
      paused: await readOwnPause(tx, now),
      ceiling: ceiling ?? null,
      loadLimits,
      limits: new Map(limits.map((row) => [row.project, row.max_leads])),
      // A project with no account belongs to no group: nothing of it starts (docs/engine-projects.md,
      // "Groups"), so it is held like a stopped one, with that reason; so is one whose group is
      // deleted. A hand stop comes last, so its own reason wins.
      stops: new Map([
        ...projects.filter((p) => !accounts.has(p.name)).map((p) => [p.name, noAccount(p.name)]),
        ...await readDeletedGroupStops(tx),
        ...stops.map((row) => [row.project, row.reason]),
      ] as [string, string][]),
      accounts,
      repoAccounts,
      accountHolds,
      groupHolds: await readGroupHolds(tx, now),
      focus,
      focusToday,
      ranking: await readRanking(tx, priorities, now, accounts),
    },
    live,
    await readOwnRuns(tx, live),
  )
}
