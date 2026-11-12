/**
 * The old engine's settings and live state, read from the mirror's `engine_*` tables
 * (docs/engine-mirror.md), so the shadow tick decides on the inputs the old tick decides on. Read
 * only: nothing here writes, and nothing starts a process. A missing row means the old engine's
 * default; a row whose value it cannot read throws, naming the row, except the usage cache, which
 * is then unreadable and stops nothing, as in the old engine.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { ISSUE_REF } from "./refs.ts"

/** The daily budget in whole dollars when `daily_budget_usd` is unset or no valid budget. */
export const DAILY_BUDGET_USD = 300
/** The highest daily budget the old dashboard accepts. */
const MAX_DAILY_BUDGET_USD = 1000
/** The old engine's lead and planning run modes: the runs that take a lead slot. */
const SLOT_MODES = [3, 4]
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
const Order = type(`string.json.parse`).to(
  type(`string`).narrow((ref) => ISSUE_REF.test(ref)).array(),
)

/** A run of the old engine that is still running. */
export interface RunningRun {
  /** `owner/repo#n`, or `null` for a run on no issue. */
  issue: string | null
  project: string
  /** Whether it takes a lead slot: a lead or a planning run. */
  lead: boolean
}

/** Everything the tick reads from the mirror, from one snapshot. */
export interface Inputs {
  /** Why the old engine is paused, or `null`. */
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
  /** Each project's lead limit; a project not here has 0. */
  limits: Map<string, number>
  /** Each focus repository's planning-run order. */
  orders: Map<string, string[]>
  running: RunningRun[]
}

/** The `meta` keys read; the planner orders are `planner_order:<repo>`. */
const KEYS = [`paused`, `max_leads`, `daily_budget_usd`, `usage_cache`]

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

/**
 * Reads every input inside the tick's transaction, which is `REPEATABLE READ`, so a mirror pass
 * that lands meanwhile is seen whole or not at all.
 */
export async function readInputs(tx: postgres.TransactionSql, now: Date): Promise<Inputs> {
  const metaRows = await tx<{ key: string; value: string }[]>`
    SELECT key, value FROM engine_meta WHERE key IN ${tx(KEYS)} OR key LIKE 'planner_order:%'`
  const meta = new Map(metaRows.map((row) => [row.key, row.value]))
  const [{ spent }] = await tx<{ spent: string }[]>`
    SELECT COALESCE(SUM(cost_micros), 0) AS spent FROM engine_runs
     WHERE engine_local_day(started_at) = engine_local_day(${now})`
  const projects = await tx<{ repo: string; leads: number }[]>`
    SELECT p.repo, COALESCE(l.max_leads, 0) AS leads FROM engine_projects p
      LEFT JOIN engine_project_limits l ON l.project = p.name
     ORDER BY p.position, p.name`
  const limits = await tx<{ project: string; max_leads: number }[]>`
    SELECT project, max_leads FROM engine_project_limits`
  const runs = await tx<
    { project: string | null; issue: string | null; cwd: string; mode: number }[]
  >`
    SELECT project, issue, cwd, mode FROM engine_runs WHERE status = 'running'`
  const focus = projects.filter((p) => p.leads > 0).map((p) => p.repo)
  const orders = new Map<string, string[]>()
  for (const repo of focus) {
    const value = meta.get(`planner_order:${repo}`)
    if (value !== undefined) orders.set(repo, orderOf(`planner_order:${repo}`, value))
  }
  return {
    paused: meta.get(`paused`) || null,
    budgetUsd: budgetOf(meta.get(`daily_budget_usd`)),
    spentMicros: Number(spent),
    ceiling: ceilingOf(meta.get(`max_leads`)),
    usage: usageOf(meta.get(`usage_cache`), now),
    focus,
    limits: new Map(limits.map((row) => [row.project, row.max_leads])),
    orders,
    running: runs.map((run) => ({
      issue: run.issue,
      project: runProject(run.project, run.issue, run.cwd),
      lead: SLOT_MODES.includes(run.mode),
    })),
  }
}
