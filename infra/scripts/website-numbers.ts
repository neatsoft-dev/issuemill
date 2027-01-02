/**
 * `deno task website:numbers`: rewrites `apps/mpa/numbers.json`, the public website's numbers, from
 * the product's own records in Postgres (docs/website-numbers.md). Opens one read-only connection
 * (`default_transaction_read_only`) and reads everything in one read-only transaction, so the file
 * describes one moment. The same records give the same file, byte for byte. Costs are at API
 * prices, as the runs record them; the owner pays by subscription. Prints one JSON line,
 * `{ success, output, error }`, and exits 0 on success.
 *
 * @module
 */
import postgres from "postgres"
import { type } from "arktype"
import { buildPostgresOptions, parsePostgresEnv } from "@spy4x/server/db"
import { exitProcess, processEnv } from "@spy4x/platform/server/process"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { postgresEnv } from "../../libs/server/db/postgres-env.ts"
import { WebsiteNumbers } from "../../apps/mpa/numbers.ts"
import { isRepo, OLD_REPO, REPO } from "../../libs/domain/engine/machine-names.ts"

/** The `website:numbers` task's permissions; its test holds the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT`,
  `-R=apps/mpa/numbers.json`,
  `-W=apps/mpa/numbers.json`,
] as const

/** The file this task rewrites, relative to the repository root where `deno task` runs. */
export const NUMBERS_PATH = `apps/mpa/numbers.json`

/**
 * The moment the repository `spy4x/ringmaster` stopped naming the prototype and started naming the
 * rebuild (`v_pr_stats` in `libs/server/db/migrations/` uses the same cut).
 */
export const RENAME_AT = `2026-11-28T00:00:00Z`

/** A lead run's outcome as the website counts it. */
export type Outcome = `done` | `parked` | `waiting` | `blocked` | `failed`

/**
 * Each run status of either engine (the old engine's text, the new engine's `STATUS_NAMES`) to its
 * outcome. A parked run that handed its merge on is parked too. A running run has no outcome yet
 * and is left out; `limited` (refused at the account's usage limit) did not finish its work, so it
 * counts as failed, with the deadline, budget, turn and stop ends.
 */
const OUTCOMES: Record<string, Outcome | null> = {
  running: null,
  done: `done`,
  parked: `parked`,
  waiting: `waiting`,
  blocked: `blocked`,
  failed: `failed`,
  timeout: `failed`,
  budget: `failed`,
  turns: `failed`,
  stopped: `failed`,
  limited: `failed`,
}

/** The new engine's `runs.status` codes by name (`STATUS_NAMES` in libs/server/engine-runs/run.ts). */
const STATUS_BY_CODE = [
  ``,
  `running`,
  `done`,
  `parked`,
  `blocked`,
  `waiting`,
  `failed`,
  `timeout`,
  `budget`,
  `turns`,
  `stopped`,
  `limited`,
]

/** One group of lead runs: a status, as text or as the new engine's code, and how many. */
export interface StatusRow {
  status: string | number
  runs: number
}

/** One pull request a headless run's session names, merged on GitHub. */
export interface LinkRow {
  /** The run, which is also its session's id. */
  runId: string
  url: string
  /** When the session named it, which decides what `spy4x/ringmaster` meant then. */
  at: Date
  /** The session's review rounds and the distinct pull requests it names (`v_sessions`). */
  reviewRounds: number
  sessionPrs: number
}

/** One run's cost in micro-dollars at API prices. */
export interface CostRow {
  runId: string
  costMicros: number
}

/** Everything the numbers are made of, as {@link readRows} reads it. */
export interface Rows {
  /** The engine day (`engine_local_day`) of the first and the last run of either engine. */
  firstDay: string | null
  lastDay: string | null
  statuses: StatusRow[]
  /** The `owner/repo#n` each lead run worked on. */
  issues: string[]
  links: LinkRow[]
  costs: CostRow[]
}

/**
 * The outcome of a status, `null` for a running run; throws on a status this table does not know,
 * so a new status is mapped on purpose rather than dropped.
 */
export function outcomeOf(status: string | number): Outcome | null {
  const name = typeof status === `number` ? STATUS_BY_CODE[status] : status
  const outcome = name === undefined ? undefined : OUTCOMES[name]
  if (outcome === undefined) throw new Error(`unknown run status: ${status}`)
  return outcome
}

/** Counts the lead runs by outcome; `total` is every run that has ended. */
export function countOutcomes(rows: readonly StatusRow[]): Record<Outcome | `total`, number> {
  const counts = { done: 0, parked: 0, waiting: 0, blocked: 0, failed: 0, total: 0 }
  for (const row of rows) {
    const outcome = outcomeOf(row.status)
    if (outcome === null) continue
    counts[outcome] += row.runs
    counts.total += row.runs
  }
  return counts
}

/**
 * A repository under one name across its renames: the prototype and the rebuild (2026-11-28) are
 * one, and so is Issuemill, its name since the cutover.
 */
function product(repo: string): string {
  return isRepo(repo) || /^spy4x\/ringmaster(-next|-prototype)$/.test(repo) ? REPO : repo
}

/** How many repositories the lead runs worked in, from their `owner/repo#n` references. */
export function countProjects(issues: readonly string[]): number {
  const repos = issues.map((ref) => ref.split(`#`)[0].trim().toLowerCase()).filter((r) => r)
  return new Set(repos.map(product)).size
}

/**
 * One key per pull request: lower case, the rebuild's first name `ringmaster-next` under today's
 * {@link REPO}, and {@link OLD_REPO} under it too, except when named before {@link RENAME_AT}: then
 * it was the prototype.
 */
export function prKey(url: string, at: Date): string {
  const key = url.trim().toLowerCase().replace(/\/+$/, ``)
  const today = `/${REPO}/`
  const first = `/spy4x/ringmaster-next/`
  if (key.includes(first)) return key.replace(first, today)
  const old = `/${OLD_REPO}/`
  if (!key.includes(old)) return key
  const before = at.getTime() < Date.parse(RENAME_AT)
  return key.replace(old, before ? `/spy4x/ringmaster-prototype/` : today)
}

/**
 * The `p`-th percentile (0 to 1) of `values` with linear interpolation between the closest ranks,
 * as Postgres's `percentile_cont`; `undefined` for no values.
 */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const rank = p * (sorted.length - 1)
  const low = Math.floor(rank)
  const high = Math.ceil(rank)
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low)
}

/** Micro-dollars to whole cents, half up. */
export function toCents(micros: number): number {
  return Math.round(micros / 10_000)
}

/** One merged pull request: its share of run costs and whether its review passed first time. */
interface PrTally {
  costMicros: number
  reviewed: boolean
  firstRound: boolean
}

/**
 * Each merged pull request's cost and review. A run's cost is split evenly over the merged pull
 * requests its session names, so a run that merged nothing is charged to none. A pull request is
 * reviewed when a session naming it had a review round, and passed the first round when every such
 * session had no more rounds than pull requests: `review_rounds` counts per session, not per PR.
 */
export function tallyPrs(
  links: readonly LinkRow[],
  costs: readonly CostRow[],
): Map<string, PrTally> {
  const cost = new Map(costs.map((row) => [row.runId, row.costMicros]))
  const byRun = new Map<string, Set<string>>()
  const sessions = new Map<string, LinkRow>()
  for (const link of links) {
    const key = prKey(link.url, link.at)
    byRun.set(link.runId, (byRun.get(link.runId) ?? new Set()).add(key))
    sessions.set(`${link.runId} ${key}`, link)
  }
  const tally = new Map<string, PrTally>()
  for (const [runId, keys] of byRun) {
    const share = (cost.get(runId) ?? 0) / keys.size
    for (const key of keys) {
      const pr = tally.get(key) ?? { costMicros: 0, reviewed: false, firstRound: true }
      pr.costMicros += share
      const session = sessions.get(`${runId} ${key}`)!
      if (session.reviewRounds > 0) {
        pr.reviewed = true
        if (session.reviewRounds > session.sessionPrs) pr.firstRound = false
      }
      tally.set(key, pr)
    }
  }
  return tally
}

/** Whole days from `from` to `to`, both counted; both `YYYY-MM-DD`. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1
}

/** The website's numbers from {@link Rows}; a number with nothing to count is left out. */
export function buildNumbers(rows: Rows): WebsiteNumbers {
  const prs = [...tallyPrs(rows.links, rows.costs).values()]
  const costs = prs.map((pr) => pr.costMicros)
  const median = percentile(costs, 0.5)
  const p90 = percentile(costs, 0.9)
  const numbers: WebsiteNumbers = {
    runs: countOutcomes(rows.statuses),
    projects: countProjects(rows.issues),
    mergedPrs: {
      total: prs.length,
      reviewed: prs.filter((pr) => pr.reviewed).length,
      firstRoundPasses: prs.filter((pr) => pr.reviewed && pr.firstRound).length,
    },
  }
  if (rows.firstDay && rows.lastDay) {
    numbers.period = {
      from: rows.firstDay,
      to: rows.lastDay,
      days: daysBetween(rows.firstDay, rows.lastDay),
    }
  }
  if (median !== undefined && p90 !== undefined) {
    numbers.costPerMergedPr = { medianCents: toCents(median), p90Cents: toCents(p90) }
  }
  return numbers
}

/** `value` with every object's keys sorted, so the same numbers print the same text. */
function sortKeys(value: unknown): unknown {
  if (value === null || typeof value !== `object` || Array.isArray(value)) return value
  return Object.fromEntries(
    Object.keys(value).sort().map((
      key,
    ) => [key, sortKeys((value as Record<string, unknown>)[key])]),
  )
}

/** The file's text: keys sorted, two-space indent, a final newline, as `deno fmt` keeps it. */
export function numbersText(numbers: WebsiteNumbers): string {
  return `${JSON.stringify(sortKeys(numbers), null, 2)}\n`
}

/**
 * The driver's options for the `DB_*` environment, every session read only: Postgres refuses any
 * write on this connection, whatever a query says. `undefined` when `DB_HOST` is unset.
 */
export function readOnlyOptions(
  environment: Record<string, string | undefined>,
): postgres.Options<Record<string, postgres.PostgresType>> | undefined {
  const connection = parsePostgresEnv(environment)
  if (!connection) return undefined
  return {
    ...buildPostgresOptions({ connection, max: 1 }),
    connection: { application_name: `website-numbers`, default_transaction_read_only: true },
  }
}

/** Reads {@link Rows} in one read-only, repeatable-read transaction. */
export async function readRows(sql: postgres.Sql): Promise<Rows> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    // The new engine's runs that the mirror also holds are counted once, from the mirror.
    const days = await tx<{ first: string | null; last: string | null }[]>`
      SELECT engine_local_day(min(started_at)) AS first, engine_local_day(max(started_at)) AS last
      FROM (SELECT started_at FROM engine_runs UNION ALL SELECT started_at FROM runs) u`
    const statuses = await tx<{ status: string | number; runs: number }[]>`
      SELECT status, count(*)::INT4 AS runs FROM engine_runs
      WHERE parent IS NULL AND mode = 3 GROUP BY 1
      UNION ALL
      SELECT status::TEXT, count(*)::INT4 FROM runs o
      WHERE mode = 3 AND NOT EXISTS (SELECT 1 FROM engine_runs r WHERE r.id = o.id) GROUP BY 1`
    const issues = await tx<{ issue: string }[]>`
      SELECT DISTINCT issue FROM (
        SELECT issue FROM engine_runs WHERE parent IS NULL AND mode = 3 AND issue IS NOT NULL
        UNION ALL
        SELECT issue FROM runs WHERE mode = 3 AND issue IS NOT NULL) u`
    const links = await tx<LinkRow[]>`
      SELECT sp.session_id AS "runId", sp.url, sp.at, v.review_rounds::INT4 AS "reviewRounds",
        v.prs::INT4 AS "sessionPrs"
      FROM engine_session_prs sp
      JOIN v_sessions v ON v.id = sp.session_id AND v.kind = 'headless' AND v.run_id IS NOT NULL
      WHERE EXISTS (
        SELECT 1 FROM engine_pr_stats p WHERE lower(p.url) = lower(sp.url) AND p.state = 'MERGED')`
    const costs = await tx<CostRow[]>`
      SELECT id::TEXT AS "runId", COALESCE(cost_micros, 0)::FLOAT8 AS "costMicros" FROM engine_runs
      UNION ALL
      SELECT id::TEXT, COALESCE(cost_micros, estimate_micros)::FLOAT8 FROM runs o
      WHERE NOT EXISTS (SELECT 1 FROM engine_runs r WHERE r.id = o.id)`
    return {
      firstDay: days[0]?.first ?? null,
      lastDay: days[0]?.last ?? null,
      // The new engine's codes come back as text; the mirror's statuses are names.
      statuses: statuses.map((row) => ({
        status: /^\d+$/.test(String(row.status)) ? Number(row.status) : row.status,
        runs: row.runs,
      })),
      issues: issues.map((row) => row.issue),
      links: [...links],
      costs: [...costs],
    }
  })
}

/** The task's result line. */
export interface Result {
  success: boolean
  output?: { path: string; changed: boolean; numbers: WebsiteNumbers }
  error?: string
}

/** What {@link main} reads and writes, injected so a test runs it without Postgres or files. */
export interface MainDeps {
  read(): Promise<Rows>
  readText(path: string): Promise<string | null>
  writeText(path: string, text: string): Promise<void>
}

/** Builds the numbers, checks them against the website's shape and writes the file if it changed. */
export async function main(deps: MainDeps): Promise<Result> {
  try {
    const numbers = buildNumbers(await deps.read())
    const checked = WebsiteNumbers(numbers)
    if (checked instanceof type.errors) {
      return { success: false, error: `numbers do not fit the shape: ${checked.summary}` }
    }
    const text = numbersText(numbers)
    const changed = (await deps.readText(NUMBERS_PATH)) !== text
    if (changed) await deps.writeText(NUMBERS_PATH, text)
    return { success: true, output: { path: NUMBERS_PATH, changed, numbers } }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

if (import.meta.main) {
  const options = readOnlyOptions(postgresEnv(processEnv))
  if (!options) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    exitProcess(1)
  } else {
    const sql = postgres(options)
    const fs = runtimeFileSystem
    const result = await main({
      read: () => readRows(sql),
      readText: (path) => fs.readText(path),
      writeText: (path, text) => fs.writeText(path, text),
    })
    await sql.end({ timeout: 5 })
    console.log(JSON.stringify(result))
    exitProcess(result.success ? 0 : 1)
  }
}
