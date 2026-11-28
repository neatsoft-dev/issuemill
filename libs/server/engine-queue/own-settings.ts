/**
 * The new engine's own settings, which a pass with a live project decides on instead of the
 * mirror's copies, because those stop changing once the old engine is off (docs/engine-queue.md,
 * "What it reads"). Read only.
 *
 * @module
 */
import type postgres from "postgres"
import {
  accountOf,
  DAILY_BUDGET_USD,
  DEFAULT_ACCOUNT,
  type LoadLimits,
  noAccount,
  SESSION_STOP,
  WEEKLY_STOP,
} from "@domain/engine"
import { RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { readGroupHolds } from "@server/engine-settings/groups.ts"
import { readPriorities } from "@server/engine-settings/priorities.ts"
import { EMPTY_PARK_RUNS, type EndedRun } from "./holds.ts"
import { readOwnIdleHolds } from "./idle-hold.ts"
import { type Inputs, planningOf, readPaused, type Usage, USAGE_MAX_AGE_MS } from "./mirror.ts"
import { projectOf } from "./refs.ts"
import { accountStop } from "./stops.ts"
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
 * The usage `row` holds at `now`, or `null` when there is none. A reading 15 minutes old or more,
 * or dated ahead, is still the usage while a window at its stop ({@link SESSION_STOP},
 * {@link WEEKLY_STOP}) has not reset by `now`, since a held account starts no run that would
 * report again; a window whose reset has passed, or has no reset time, then reads 0. Otherwise
 * such a reading is `null`.
 */
export function ownUsage(row: UsageRow | undefined, now: Date): Usage | null {
  if (!row) return null
  const age = now.getTime() - row.read_at.getTime()
  if (age >= 0 && age < USAGE_MAX_AGE_MS) return { session: row.session, weekly: row.weekly }
  const open = (resetsAt: Date | null | undefined) => !!resetsAt && resetsAt > now
  const session = open(row.session_resets_at) ? row.session : 0
  const weekly = open(row.weekly_resets_at) ? row.weekly : 0
  return session >= SESSION_STOP || weekly >= WEEKLY_STOP ? { session, weekly } : null
}

/**
 * The end of each account's last limit refusal hold (`engine_account_holds`, written by
 * `holdAccount` in `engine-runs/limit-refusal.ts`); one that has passed has ended.
 */
export async function readLimitHolds(sql: postgres.Sql): Promise<Map<string, Date>> {
  const rows = await sql<{ account: string; until: Date }[]>`
    SELECT account, until FROM engine_account_holds`
  return new Map(rows.map((row) => [row.account, row.until]))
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
  sql: postgres.Sql,
  now = new Date(),
): Promise<ActivePause | null> {
  const [row] = await sql<ActivePause[]>`
    SELECT reason, until FROM engine_pause WHERE until IS NULL OR until > ${now}`
  return row ? { reason: row.reason, until: row.until } : null
}

/** Why the new engine is paused at `now` (`engine_pause`), or `null`. */
export async function readOwnPause(sql: postgres.Sql, now = new Date()): Promise<string | null> {
  return (await readActivePause(sql, now))?.reason ?? null
}

/** Why a pass is paused: the own pause while a project is live, else the mirrored one. */
export async function readPassPause(sql: postgres.Sql): Promise<string | null> {
  return (await liveProjects(sql)).size > 0 ? await readOwnPause(sql) : await readPaused(sql)
}

/**
 * The own lead ceiling (`engine_ceiling`, docs/engine-projects.md): its number, `null` for a stored
 * 0, which is no ceiling, or `undefined` without a row, where the mirrored ceiling holds.
 */
export async function readOwnCeiling(sql: postgres.Sql): Promise<number | null | undefined> {
  const [row] = await sql<{ ceiling: number }[]>`SELECT max_leads AS ceiling FROM engine_ceiling`
  return row === undefined ? undefined : row.ceiling > 0 ? row.ceiling : null
}

/**
 * The own load-hold limits (`engine_load_limits`, docs/engine-queue.md, "Set the load limits"), or
 * `undefined` without a row, where the mirrored limits hold.
 */
export async function readOwnLoadLimits(sql: postgres.Sql): Promise<LoadLimits | undefined> {
  const [row] = await sql<LoadLimits[]>`
    SELECT pressure, ci, pressure_other AS "pressureOther", ci_other AS "ciOther",
           finish_cap AS "finishCap"
      FROM engine_load_limits`
  return row === undefined ? undefined : { ...row }
}

/** The lead limits in force: each one set here, else the mirrored one. */
export function readOwnLimits(sql: postgres.Sql) {
  return sql<{ project: string; max_leads: number }[]>`
    SELECT project, max_leads FROM v_lead_limits`
}

/**
 * Every registered project with its lead limit, 0 without one: the mirrored ones by position, then
 * the ones added in this instance by name.
 */
export function readOwnProjects(sql: postgres.Sql) {
  return sql<{ name: string; repo: string; leads: number }[]>`
    SELECT p.name, p.repo, COALESCE(l.max_leads, 0) AS leads FROM (
      SELECT name, repo, position, 0 AS added FROM engine_projects
      UNION ALL
      SELECT a.name, a.repo, 0, 1 FROM projects_added a
       WHERE NOT EXISTS (SELECT 1 FROM engine_projects e WHERE e.name = a.name)
    ) p LEFT JOIN v_lead_limits l ON l.project = p.name
    ORDER BY p.added, p.position, p.name`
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

/** The new engine's own runs for the `live` projects, read inside the tick's transaction. */
export async function readOwnRuns(tx: postgres.Sql, live: ReadonlySet<string>): Promise<OwnRuns> {
  const ended = await tx<
    { issue: string; status: RunStatus; startedAt: Date; endedAt: Date | null; result: unknown }[]
  >`
    SELECT issue, status, started_at AS "startedAt", ended_at AS "endedAt", result FROM (
      SELECT *, row_number() OVER (PARTITION BY issue ORDER BY started_at DESC, id DESC) AS n
        FROM runs WHERE issue IS NOT NULL AND status <> ${RunStatus.Running}
         AND split_part(split_part(issue, '#', 1), '/', 2) = ANY(${tx.array([...live])})) r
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
 * `mirrored` with the pause, budget, lead limits, project stops, focus (in the priorities' order),
 * "Focus today" and usage replaced by the new engine's own, the projects' accounts, each held account's reason (`accountStop`) and each project held by its
 * group's daily limit (`readGroupHolds`) added, read
 * inside the tick's transaction, and the ceiling and the load-hold limits too once they are
 * set here. A focus repository
 * the mirror gives no lead limit keeps its mirrored planning order and input too, so it is not
 * planned again on every pass. A focus repository's planning input is the starter's own
 * (`tick_plan_inputs`) when that is newer than the mirrored one, and so is its order once a
 * planning run's answer gave one (`apply-plan.ts`). The `live` projects' idle holds, empty-park
 * rests and the finishing count read the own runs too ({@link withOwnRuns}).
 */
export async function ownInputs(
  tx: postgres.Sql,
  mirrored: Inputs,
  now: Date,
  live: ReadonlySet<string>,
): Promise<Inputs> {
  const [budget] = await tx<{ usd: number }[]>`SELECT usd FROM daily_budget`
  const usage = new Map(
    (await tx<(UsageRow & { account: string })[]>`
      SELECT account, session, weekly, read_at, session_resets_at, weekly_resets_at
        FROM engine_usage`).map((row) => [row.account, row]),
  )
  const accountRows = await tx<{ project: string; account: string }[]>`
    SELECT project, account FROM project_accounts`
  const offered = new Set(
    (await tx<{ account: string }[]>`SELECT account FROM engine_accounts`).map((row) =>
      row.account
    ),
  )
  const accounts = new Map(accountRows.map((row) => [row.project, row.account]))
  const refused = await readLimitHolds(tx)
  const accountHolds = new Map<string, string>()
  for (const account of new Set([DEFAULT_ACCOUNT, ...accounts.values()])) {
    const usageNow = ownUsage(usage.get(account), now)
    const hold = accountStop(account, offered.has(account), usageNow, refused.get(account), now)
    if (hold !== null) accountHolds.set(account, hold)
  }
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
  // The order and "Focus today" are the priorities in force: the own ones once set here, and then
  // `engine_project_priorities` is not read (docs/engine-queue.md, "Set the priorities").
  const priorities = await readPriorities(tx, now)
  const byName = new Map(projects.map((p) => [p.name, p]))
  const focus = priorities.order.filter((name) => byName.get(name)!.leads > 0)
    .map((name) => byName.get(name)!.repo)
  const focusToday = priorities.focus.map((name) => byName.get(name)!.repo)
  const planning = await tx<{ key: string; value: string }[]>`
    SELECT key, value FROM engine_meta
     WHERE key LIKE 'planner_order:%' OR key LIKE 'planner_input:%'`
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
      budgetUsd: budget?.usd ?? DAILY_BUDGET_USD,
      ceiling: ceiling === undefined ? mirrored.ceiling : ceiling,
      loadLimits: loadLimits ?? mirrored.loadLimits,
      limits: new Map(limits.map((row) => [row.project, row.max_leads])),
      // A project with no account belongs to no group: nothing of it starts (docs/engine-projects.md,
      // "Groups"), so it is held like a stopped one, with that reason.
      stops: new Map([
        ...projects.filter((p) => !accounts.has(p.name)).map((p) => [p.name, noAccount(p.name)]),
        ...stops.map((row) => [row.project, row.reason]),
      ] as [string, string][]),
      accounts,
      repoAccounts,
      accountHolds,
      groupHolds: await readGroupHolds(tx, now),
      focus,
      focusToday,
      // Read for the record only: a live pass holds each account on its own reading instead.
      usage: ownUsage(usage.get(DEFAULT_ACCOUNT), now),
    },
    live,
    await readOwnRuns(tx, live),
  )
}
