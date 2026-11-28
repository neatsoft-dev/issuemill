/**
 * The old engine's settings and live state, read from the mirror's `engine_*` tables
 * (docs/engine-mirror.md), so the shadow tick decides on the inputs the old tick decides on, plus
 * the new engine's own running runs and spend from `runs`. Read
 * only: nothing here writes, and nothing starts a process. A missing row means the old engine's
 * default; a row whose value it cannot read throws, naming the row, except the usage cache, which
 * is then unreadable and stops nothing, as in the old engine. A pass with a live project replaces
 * the pause, budget, lead limits, focus and usage with the new engine's own: `own-settings.ts`.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { DAILY_BUDGET_USD, RunMode } from "@domain/engine"
import { stringList } from "@server/engine-overview/json.ts"
import { EMPTY_PARK_RUNS, type EndedRun } from "./holds.ts"
import {
  CI_KEY,
  CI_OTHER_KEY,
  ciLimitOf,
  ciOtherLimitOf,
  FINISH_CAP_KEY,
  finishCapOf,
  type LoadLimits,
  PRESSURE_KEY,
  PRESSURE_OTHER_KEY,
  pressureLimitOf,
  pressureOtherLimitOf,
} from "./load-hold.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { ParkedEventKind, UNBLOCK } from "./queue.ts"
import type { PendingMerge, RedMain } from "./red-main.ts"
import { ISSUE_REF } from "./refs.ts"
import type { ChainItem, MirroredRelease } from "./releases.ts"

/** The highest daily budget the old dashboard accepts. */
const MAX_DAILY_BUDGET_USD = 1000
/** The runs that take a lead slot. */
export const SLOT_MODES = [RunMode.Lead, RunMode.Plan]
/** A parked run's continuation the old engine refused this often is no longer tried. */
export const MAX_REFUSALS = 2
/** A parked lead run is continued at most this often in a row; a chain's last park stays parked. */
export const MAX_CONTINUATIONS = 2
/**
 * A usage reading older than this is unreadable. The old engine reads usage at most every 6
 * minutes and the mirror copies every 5, so a fresh reading can be 11 minutes old here.
 */
export const USAGE_MAX_AGE_MS = 15 * 60_000

/** Session and weekly usage in percent, as the old engine caches them. */
export const Usage = type({ session: `number`, weekly: `number`, "weeklyReset?": `string` })
export type Usage = typeof Usage.infer

const UsageCache = type({ at: `number`, usage: Usage })
const UsageJson = type(`string.json.parse`).pipe((data) => UsageCache(data))
const Ref = type(`string`).narrow((ref) => ISSUE_REF.test(ref))
const Order = type(`string.json.parse`).to(Ref.array())

/** What a focus repository's last planning run was given (`planner_input:<repo>`). */
export const PlanInput = type({
  at: type(`string`).narrow((at) => !Number.isNaN(Date.parse(at))),
  refs: Ref.array(),
})
export type PlanInput = typeof PlanInput.infer
const PlanInputJson = type(`string.json.parse`).pipe((data) => PlanInput(data))

/** A run of either engine that is still running. */
export interface RunningRun {
  /** `owner/repo#n`, or `null` for a run on no issue. */
  issue: string | null
  project: string
  /** Whether it takes a lead slot: a lead or a planning run. */
  lead: boolean
  mode: RunMode
  cwd: string
}

/** A parked lead run the old engine would continue from its handoff, oldest first. */
export interface ParkedRun {
  id: string
  issue: string | null
  cwd: string
  model: string
  /** How many continuations its chain holds up to it: 0 for a run that continues nothing. */
  continuations: number
}

/** A parked run as its continuation starts from it: the run row's settings and its handoff. */
export interface ParkedStart extends Omit<ParkedRun, `continuations`> {
  handoff: string
}

/**
 * The parked run `id` from its own row, or `null` when it is no longer a top-level lead run that
 * ended `parked` with a handoff: the mirror's row of an old-engine run, or the `runs` row of a run
 * the new engine started to continue another. The starter reads the settings here, never from a
 * decision or from GitHub.
 */
export async function readParked(sql: postgres.Sql, id: string): Promise<ParkedStart | null> {
  const [row] = await sql<ParkedStart[]>`
    SELECT id, issue, cwd, model, result ->> 'handoff' AS handoff FROM engine_runs
     WHERE id = ${id} AND status = 'parked' AND mode = ${RunMode.Lead} AND parent IS NULL
       AND COALESCE(result ->> 'handoff', '') <> ''
    UNION ALL
    SELECT id, issue, cwd, model, result ->> 'handoff' FROM runs r
     WHERE id = ${id} AND status = ${RunStatus.Parked} AND mode = ${RunMode.Lead}
       AND COALESCE(result ->> 'handoff', '') <> ''
       AND EXISTS (SELECT 1 FROM tick_parked_events c
         WHERE c.kind = ${ParkedEventKind.Continued} AND c.detail = r.id::text)`
  return row ?? null
}

/** A relation recorded on GitHub between a candidate and another issue (`engine_issue_links`). */
export interface RecordedRelation {
  from: string
  to: string
  kind: string
  /** Whether `to` is open; `null` when unknown. */
  open: boolean | null
}

/** The most relations a planning run's brief lists. */
export const RELATIONS_MAX = 200

/** The relations recorded from each of `refs`, at most {@link RELATIONS_MAX}, for a planning brief. */
export function readRelations(sql: postgres.Sql, refs: readonly string[]) {
  return sql<RecordedRelation[]>`
    SELECT from_issue AS "from", to_issue AS "to", kind, open FROM engine_issue_links
     WHERE from_issue = ANY(${sql.array([...refs])}) ORDER BY from_issue, kind, to_issue
     LIMIT ${RELATIONS_MAX}`
}

/** Everything the tick reads from the mirror, from one snapshot. */
export interface Inputs {
  /** Why the pass is paused, or `null`: the old engine's pause, or the own one on a live pass. */
  paused: string | null
  /** The daily budget in whole dollars. */
  budgetUsd: number
  /** What today's runs (the homelab's day) have spent, in millionths of a dollar. */
  spentMicros: number
  /** The overall lead ceiling, or `null` for none. */
  ceiling: number | null
  /** The cached usage, or `null` when it is missing, stale or unreadable. */
  usage: Usage | null
  /** The focus repositories, `owner/repo`: registered projects with a lead limit above 0. */
  focus: string[]
  /** The registered projects' repositories with "Focus today" on now, lead limit or not. */
  focusToday: string[]
  /** Each project's lead limit; a project not here has 0. */
  limits: Map<string, number>
  /** Each focus repository's planning-run order. */
  orders: Map<string, string[]>
  /** Each focus repository's last planning input; a missing or unreadable one is not here. */
  planInputs: Map<string, PlanInput>
  running: RunningRun[]
  /** The parked runs to continue: see {@link readInputs}. */
  parked: ParkedRun[]
  /** The issues the old engine's queue claimed for a run (`engine_queue.run_id` set). */
  claimed: string[]
  /**
   * The issues the old engine's queue holds as `claimed` right now (`engine_queue.status`), unlike
   * `claimed`, which keeps every item a run ever took, finished ones included.
   */
  taken: string[]
  /**
   * The queued issues the old tick handles in code: their PR merges (`engine_queue.merges` set) or
   * their release is unfinished ({@link Inputs.releasing}). With {@link Inputs.watching} they are
   * the old `merging`.
   */
  merging: string[]
  /** The issues with a release whose stage is not `done`, `failed` or `resolved`: the old `RELEASING`. */
  releasing: string[]
  /** The queued issues that only watch a pipeline (`engine_queue.watches` set, no `merges`). */
  watching: string[]
  /**
   * The waiting issues with `engine_queue.merges` set or an unfinished release. The old tick reads
   * `merging` after its `requeueWaiting`, so one it queues again in the same pass counts as merging.
   */
  waitingMerges: string[]
  /** The issues the old engine's queue holds as `blocked` or `done`: settled for the plan. */
  blockedOrDone: string[]
  /**
   * The old engine's queue rows that are `done`, `blocked` or `waiting`, by issue: the old tick
   * starts only `queued` items, though it may queue a waiting one again first.
   */
  held: Map<string, HeldItem>
  /** Each project's idle hold (`idle_hold:<project>`), an ISO time, ended or not. */
  idleHolds: Map<string, string>
  /**
   * Each stopped project with why (`project_stops`, docs/engine-projects.md, "Stop a project"): the
   * new engine's own setting, so the mirror gives none and a pass with a live project reads it.
   */
  stops: Map<string, string>
  /**
   * The Claude account of each project that has one set (`project_accounts`); any other belongs to
   * no group and is in `stops`. The new engine's own setting, so the mirror gives none.
   */
  accounts: Map<string, string>
  /**
   * The Claude account of each registered project's repository, `owner/repo` → account: what
   * keeps another account's tooling issues out of a plan (`projectPlans`). A repository of no
   * project is `personal`. The new engine's own setting, so the mirror gives none.
   */
  repoAccounts: Map<string, string>
  /**
   * Why each held Claude account starts nothing (docs/engine-queue.md, "Accounts"): no sign-in on
   * the host, or its usage high; unknown usage holds nothing. Only a pass with a live project reads them; an account
   * with no entry is free.
   */
  accountHolds: Map<string, string>
  /**
   * Why nothing of each project whose group spent its daily limit today starts, by project
   * (docs/engine-budget.md, "A group's daily limit"). Only a pass with a live project reads them;
   * a project with no entry is free.
   */
  groupHolds: Map<string, string>
  /**
   * Each issue's last {@link EMPTY_PARK_RUNS} runs that are not running, newest first, of any name
   * and mode: what the old `emptyParkHold` reads.
   */
  endedRuns: Map<string, EndedRun[]>
  /** The load hold's limits. */
  loadLimits: LoadLimits
  /** The running runs the old engine marked as finishing (`engine_events` kind `finishing`). */
  finishing: number
  /**
   * The queued and waiting issues with a non-empty handoff, with its text. A held pass lets a
   * queued one through as finishing, and a waiting one when the old `requeueWaiting` would queue it
   * again.
   */
  handoffs: Map<string, string>
  /** The queued and waiting issues with `merge_after` set: finishing, as a handoff item is. */
  mergeAfter: string[]
  /** The queued and waiting issues with `merge_stopped` set: finishing, as a handoff item is. */
  mergeStopped: string[]
  /** The mains the old engine last read as red (`engine_red_mains`). */
  redMains: RedMain[]
  /** The queued and waiting issues with `engine_queue.merges` set, with the stored value. */
  pendingMerges: PendingMerge[]
  /** Every mirrored release (`engine_releases`), oldest first, without its recipe. */
  releases: MirroredRelease[]
  /** The old queue's rows with an `unblock:` source, which chain releases together. */
  releaseChain: ChainItem[]
}

/** An old queue row the old tick does not start as it stands: `done`, `blocked` or `waiting`. */
export interface HeldItem {
  issue: string
  title: string
  source: string
  rank: number
  status: string
  reason: string | null
  /** The row's last write: the old `requeueWaiting` compares it with the issue's `updatedAt`. */
  updatedAt: Date
  /** What a `waiting` row waits on. */
  waitsOn: string[]
}

/** The `meta` keys read; the planner orders and inputs are `planner_order:<repo>` and
 * `planner_input:<repo>`, the idle holds `idle_hold:<project>`. */
const KEYS = [
  `paused`,
  `max_leads`,
  `daily_budget_usd`,
  `usage_cache`,
  PRESSURE_KEY,
  CI_KEY,
  PRESSURE_OTHER_KEY,
  CI_OTHER_KEY,
  FINISH_CAP_KEY,
]
const IDLE_HOLD = `idle_hold:`

/**
 * A run's project as the old engine names it: its column, else its issue's repository name, else
 * the folder after `sync/code` (or `sync/code/worktrees`) in its working folder.
 */
export function runProject(project: string | null, issue: string | null, cwd: string): string {
  if (project) return project
  const repo = issue?.match(/^[\w.-]+\/([\w.-]+)#\d+$/)?.[1]
  if (repo) return repo
  const parts = cwd.split(`/`).filter(Boolean)
  const at = parts.findIndex((part, i) => part === `sync` && parts[i + 1] === `code`)
  if (at === -1) return `other`
  const rest = parts.slice(at + 2)
  return (rest[0] === `worktrees` ? rest[1] : rest[0]) ?? `workspace`
}

/** The daily budget `value` sets, or the default: a whole number from 0 to 1000, as typed. */
export function budgetOf(value: string | undefined): number {
  return value !== undefined && /^(0|[1-9][0-9]{0,3})$/.test(value) &&
      Number(value) <= MAX_DAILY_BUDGET_USD
    ? Number(value)
    : DAILY_BUDGET_USD
}

/** The ceiling `value` sets: a whole number from 1, else none. */
export function ceilingOf(value: string | undefined): number | null {
  return value !== undefined && /^[1-9][0-9]{0,8}$/.test(value) ? Number(value) : null
}

/**
 * The load-hold limits the `engine_meta` rows `meta` set, each invalid or missing one read as its
 * default; a lower limit's default is half of its upper limit in force.
 */
export function loadLimitsOf(meta: ReadonlyMap<string, string>): LoadLimits {
  const pressure = pressureLimitOf(meta.get(PRESSURE_KEY))
  const ci = ciLimitOf(meta.get(CI_KEY))
  return {
    pressure,
    ci,
    pressureOther: pressureOtherLimitOf(meta.get(PRESSURE_OTHER_KEY), pressure),
    ciOther: ciOtherLimitOf(meta.get(CI_OTHER_KEY), ci),
    finishCap: finishCapOf(meta.get(FINISH_CAP_KEY)),
  }
}

/** The usage the cached `value` holds at `now`, or `null` when it is missing, stale or bad. */
export function usageOf(value: string | undefined, now: Date): Usage | null {
  if (value === undefined) return null
  const cache = UsageJson(value)
  if (cache instanceof type.errors) return null
  const age = now.getTime() - cache.at
  return age >= 0 && age < USAGE_MAX_AGE_MS ? cache.usage : null
}

/** The planning-run order a `planner_order:<repo>` value holds; throws when it is no list of refs. */
export function orderOf(key: string, value: string): string[] {
  const order = Order(value)
  if (order instanceof type.errors) throw new Error(`engine_meta ${key} is no list of owner/repo#n`)
  return order
}

/** The planning input a `planner_input:<repo>` value holds, or `null` when it is no such input. */
export function planInputOf(value: string): PlanInput | null {
  const input = PlanInputJson(value)
  return input instanceof type.errors ? null : input
}

/** Each of `repos`' planning order and last planning input in the `engine_meta` rows `meta`. */
export function planningOf(
  meta: ReadonlyMap<string, string>,
  repos: readonly string[],
): Pick<Inputs, `orders` | `planInputs`> {
  const orders = new Map<string, string[]>()
  const planInputs = new Map<string, PlanInput>()
  for (const repo of repos) {
    const value = meta.get(`planner_order:${repo}`)
    if (value !== undefined) orders.set(repo, orderOf(`planner_order:${repo}`, value))
    const input = meta.get(`planner_input:${repo}`)
    const last = input === undefined ? null : planInputOf(input)
    if (last) planInputs.set(repo, last)
  }
  return { orders, planInputs }
}

/** Why the old engine is paused (`engine_meta` key `paused`), or `null`, as the tick reads it. */
export async function readPaused(sql: postgres.Sql): Promise<string | null> {
  const rows = await sql<{ value: string }[]>`
    SELECT value FROM engine_meta WHERE key = 'paused'`
  return rows[0]?.value || null
}

/**
 * What both engines' runs that started on `now`'s engine day (the homelab's day) have spent, in
 * millionths of a dollar: the old `todayMicros`, plus the new engine's runs, each at its cost or,
 * without one, at its estimate.
 */
export async function spentToday(sql: postgres.Sql, now: Date): Promise<number> {
  const [{ spent }] = await sql<{ spent: string }[]>`
    SELECT COALESCE(SUM(micros), 0)::int8 AS spent FROM (
      SELECT cost_micros AS micros, started_at FROM engine_runs
      UNION ALL
      SELECT COALESCE(cost_micros, estimate_micros), started_at FROM runs
    ) spend WHERE engine_local_day(started_at) = engine_local_day(${now})`
  return Number(spent)
}

/** A running run's row in either engine's table; the new engine's `runs` has no `project`. */
export interface RunningRow {
  id: string
  project: string | null
  issue: string | null
  cwd: string
  mode: RunMode
}

/** The running runs of both engines: the mirror's `engine_runs` and this instance's `runs`. */
export function readRunningRows(sql: postgres.Sql) {
  return sql<RunningRow[]>`
    SELECT id, project, issue, cwd, mode FROM engine_runs WHERE status = 'running'
    UNION ALL
    SELECT id, NULL, issue, cwd, mode FROM runs WHERE status = ${RunStatus.Running}`
}

/**
 * Reads every input inside the tick's transaction, which is `REPEATABLE READ`, so a mirror pass
 * that lands meanwhile is seen whole or not at all. The parked runs are the old `uncontinued`:
 * top-level lead runs, not named `tick`, that ended `parked` with a non-empty handoff, claimed no
 * queue item, were never continued and were refused fewer than {@link MAX_REFUSALS} times, by
 * either engine; the new one also leaves out a run it continued, ended on a closed issue or left
 * at the chain's limit (`tick_parked_events`). Besides the mirror's rows, a `runs` row the new
 * engine started to continue a parked run is parked again the same way. Each carries how many
 * continuations its chain holds, counted back through both engines' `continued` links; the tick
 * refuses one at {@link MAX_CONTINUATIONS}.
 */
export async function readInputs(tx: postgres.TransactionSql, now: Date): Promise<Inputs> {
  const metaRows = await tx<{ key: string; value: string }[]>`
    SELECT key, value FROM engine_meta WHERE key IN ${tx(KEYS)} OR key LIKE 'planner_order:%'
       OR key LIKE 'planner_input:%' OR key LIKE 'idle_hold:%'`
  const meta = new Map(metaRows.map((row) => [row.key, row.value]))
  const idleHolds = new Map(
    metaRows.filter((row) => row.key.startsWith(IDLE_HOLD))
      .map((row) => [row.key.slice(IDLE_HOLD.length), row.value]),
  )
  const projects = await tx<{ repo: string; leads: number }[]>`
    SELECT p.repo, COALESCE(l.max_leads, 0) AS leads FROM engine_projects p
      LEFT JOIN engine_project_limits l ON l.project = p.name
     ORDER BY p.position, p.name`
  const focusDates = await tx<{ name: string; until: string }[]>`
    SELECT p.name, f.focus_until AS until FROM engine_projects p
      JOIN engine_project_priorities f ON f.project = p.name
     WHERE f.focus_until IS NOT NULL ORDER BY p.position, p.name`
  const limits = await tx<{ project: string; max_leads: number }[]>`
    SELECT project, max_leads FROM engine_project_limits`
  const runs = await readRunningRows(tx)
  // `links` holds every continuation, parent to child, of the old engine and of the new one.
  const parked = await tx<ParkedRun[]>`
    WITH links(parent, child) AS (
      SELECT run_id::text, detail FROM engine_events WHERE kind = 'continued'
      UNION ALL
      SELECT parked_id::text, detail FROM tick_parked_events
       WHERE kind = ${ParkedEventKind.Continued})
    SELECT p.id, p.issue, p.cwd, p.model,
      (WITH RECURSIVE chain(id) AS (
         SELECT p.id::text UNION SELECT l.parent FROM links l JOIN chain c ON l.child = c.id)
       SELECT COUNT(*)::int - 1 FROM chain) AS continuations
    FROM (
      SELECT r.id, r.issue, r.cwd, r.model, r.started_at FROM engine_runs r
       WHERE r.status = 'parked' AND r.mode = ${RunMode.Lead} AND r.parent IS NULL
         AND r.name <> 'tick' AND COALESCE(r.result ->> 'handoff', '') <> ''
         AND NOT EXISTS (SELECT 1 FROM engine_queue q WHERE q.run_id = r.id)
      UNION ALL
      SELECT r.id, r.issue, r.cwd, r.model, r.started_at FROM runs r
       WHERE r.status = ${RunStatus.Parked} AND r.mode = ${RunMode.Lead}
         AND COALESCE(r.result ->> 'handoff', '') <> ''
         AND EXISTS (SELECT 1 FROM tick_parked_events c
           WHERE c.kind = ${ParkedEventKind.Continued} AND c.detail = r.id::text)
    ) p
     WHERE NOT EXISTS (SELECT 1 FROM engine_events e WHERE e.run_id = p.id
         AND e.kind IN ('continued', 'issue-closed'))
       AND NOT EXISTS (SELECT 1 FROM tick_parked_events t WHERE t.parked_id = p.id
         AND t.kind IN (${ParkedEventKind.Continued}, ${ParkedEventKind.IssueClosed},
           ${ParkedEventKind.ChainEnded}))
       AND (SELECT COUNT(*) FROM engine_events e WHERE e.run_id = p.id AND e.kind = 'refused')
         + (SELECT COUNT(*) FROM tick_parked_events t WHERE t.parked_id = p.id
             AND t.kind = ${ParkedEventKind.Refused}) < ${MAX_REFUSALS}
     ORDER BY p.started_at, p.id`
  const claimed = await tx<{ issue: string }[]>`
    SELECT issue FROM engine_queue WHERE run_id IS NOT NULL ORDER BY issue`
  const taken = await tx<{ issue: string }[]>`
    SELECT issue FROM engine_queue WHERE status = 'claimed' ORDER BY issue`
  // A function: each use needs a query of its own.
  const unfinished = () =>
    tx<{ issue: string }[]>`
    SELECT issue FROM engine_releases WHERE stage NOT IN ('done', 'failed', 'resolved')`
  const releasing = await unfinished()
  const merging = await tx<{ issue: string }[]>`
    SELECT issue FROM engine_queue
     WHERE status = 'queued' AND (merges IS NOT NULL OR issue IN (${unfinished()}))
     ORDER BY issue`
  const watching = await tx<{ issue: string }[]>`
    SELECT issue FROM engine_queue
     WHERE status = 'queued' AND watches IS NOT NULL AND merges IS NULL ORDER BY issue`
  const held = await tx<(Omit<HeldItem, `waitsOn`> & { waitsOn: unknown })[]>`
    SELECT issue, title, source, rank, status, reason, updated_at AS "updatedAt",
      waits_on AS "waitsOn" FROM engine_queue
     WHERE status IN ('blocked', 'done', 'waiting') ORDER BY issue`
  const waitingMerges = await tx<{ issue: string }[]>`
    SELECT issue FROM engine_queue
     WHERE status = 'waiting' AND (merges IS NOT NULL OR issue IN (${unfinished()}))
     ORDER BY issue`
  const handoffs = await tx<{ issue: string; handoff: string }[]>`
    SELECT issue, handoff FROM engine_queue
     WHERE status IN ('queued', 'waiting') AND COALESCE(handoff, '') <> '' ORDER BY issue`
  const mergeRuns = await tx<{ issue: string; after: boolean; stopped: boolean }[]>`
    SELECT issue, merge_after AS after, merge_stopped AS stopped FROM engine_queue
     WHERE status IN ('queued', 'waiting') AND (merge_after OR merge_stopped) ORDER BY issue`
  const redMains = await tx<RedMain[]>`
    SELECT repo, pipeline, issue FROM engine_red_mains ORDER BY repo`
  const pendingMerges = await tx<PendingMerge[]>`
    SELECT issue, merges FROM engine_queue
     WHERE status IN ('queued', 'waiting') AND merges IS NOT NULL ORDER BY issue`
  const releases = await tx<MirroredRelease[]>`
    SELECT id, repo, issue, version, stage, joined_to AS "joinedTo", created_at AS "createdAt"
      FROM engine_releases ORDER BY id`
  const releaseChain = await tx<ChainItem[]>`
    SELECT issue, source, status IN ('queued', 'claimed')
        AND issue NOT IN (SELECT issue FROM engine_releases) AS unmerged
      FROM engine_queue WHERE source LIKE ${`${UNBLOCK}%`} ORDER BY issue`
  const [{ finishing }] = await tx<{ finishing: number }[]>`
    SELECT COUNT(DISTINCT e.run_id)::int AS finishing FROM engine_events e
      JOIN engine_runs r ON r.id = e.run_id
     WHERE e.kind = 'finishing' AND r.status = 'running'`
  // About 1,200 runs on the mirror in 2026-11 read in 3 ms, so every issue's are read.
  const ended = await tx<(EndedRun & { issue: string })[]>`
    SELECT issue, status, started_at AS "startedAt", ended_at AS "endedAt", result FROM (
      SELECT *, row_number() OVER (PARTITION BY issue ORDER BY started_at DESC, id DESC) AS n
        FROM engine_runs WHERE issue IS NOT NULL AND status <> 'running') r
     WHERE n <= ${EMPTY_PARK_RUNS} ORDER BY issue, n`
  const endedRuns = new Map<string, EndedRun[]>()
  for (const { issue, ...run } of ended) {
    endedRuns.set(issue, [...endedRuns.get(issue) ?? [], run])
  }
  const focus = projects.filter((p) => p.leads > 0).map((p) => p.repo)
  const { orders, planInputs } = planningOf(meta, focus)
  return {
    paused: meta.get(`paused`) || null,
    budgetUsd: budgetOf(meta.get(`daily_budget_usd`)),
    spentMicros: await spentToday(tx, now),
    ceiling: ceilingOf(meta.get(`max_leads`)),
    usage: usageOf(meta.get(`usage_cache`), now),
    focus,
    // Compared here, not in SQL: the old engine compares the text byte by byte, a collation may not.
    focusToday: focusDates.filter((row) => row.until > now.toISOString())
      .map((row) => `spy4x/${row.name}`),
    limits: new Map(limits.map((row) => [row.project, row.max_leads])),
    orders,
    planInputs,
    running: runs.map((run) => ({
      issue: run.issue,
      project: runProject(run.project, run.issue, run.cwd),
      lead: SLOT_MODES.includes(run.mode),
      mode: run.mode,
      cwd: run.cwd,
    })),
    parked: parked.map((run) => ({ ...run })),
    claimed: claimed.map((row) => row.issue),
    taken: taken.map((row) => row.issue),
    merging: merging.map((row) => row.issue),
    releasing: releasing.map((row) => row.issue),
    watching: watching.map((row) => row.issue),
    waitingMerges: waitingMerges.map((row) => row.issue),
    blockedOrDone: held.filter((row) => row.status !== `waiting`).map((row) => row.issue),
    held: new Map(held.map((row) => [row.issue, { ...row, waitsOn: stringList(row.waitsOn) }])),
    idleHolds,
    stops: new Map(),
    accounts: new Map(),
    repoAccounts: new Map(),
    accountHolds: new Map(),
    groupHolds: new Map(),
    endedRuns,
    loadLimits: loadLimitsOf(meta),
    finishing,
    handoffs: new Map(handoffs.map((row) => [row.issue, row.handoff])),
    mergeAfter: mergeRuns.filter((row) => row.after).map((row) => row.issue),
    mergeStopped: mergeRuns.filter((row) => row.stopped).map((row) => row.issue),
    redMains: redMains.map((row) => ({ ...row })),
    pendingMerges: pendingMerges.map((row) => ({ ...row })),
    releases: releases.map((row) => ({ ...row })),
    releaseChain: releaseChain.map((row) => ({ ...row })),
  }
}
