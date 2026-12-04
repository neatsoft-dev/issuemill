import type postgres from "postgres"
import { accountOf, type AccountStats } from "@domain/engine"
import { codeProject } from "@server/engine-settings/install.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { stringList } from "./json.ts"

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/** One run of either engine, as {@link accountStats} counts it, with its buckets worked out. */
export interface AccountRun {
  /** The account a new engine's run signed in as; `null` for an old engine's run. */
  account: string | null
  issue: string | null
  cwd: string
  /** Its cost, else (new engine only) its estimate, in micros; `null` for none. */
  micros: string | number | null
  /** It started on the engine day of the read. */
  startedToday: boolean
  /** It started in the 7 × 24 hours before the read. */
  started7: boolean
  /** It ended done. */
  done: boolean
  /** It ended on the engine day of the read. */
  endedToday: boolean
  /** It ended in the 7 × 24 hours before the read. */
  ended7: boolean
  /** Its `result -> 'prs'`, untrusted. */
  prs: unknown
}

/**
 * Both engines' runs that started or ended in the 7 × 24 hours before `now`, in one query, each
 * with the buckets {@link accountStats} counts it in: today is `now`'s engine day
 * (`engine_local_day`), as the group spend counts it. A new engine's run costs its cost or, without
 * one, its estimate; an old engine's run its cost, as `readGroupSpendToday` reads them.
 */
export async function readAccountRuns(db: postgres.Sql, now: Date): Promise<AccountRun[]> {
  const week = new Date(now.getTime() - WEEK_MS)
  // Aliased, so the row reads the same on a connection that turns names to camel case.
  return await db<AccountRun[]>`
    SELECT account, issue, cwd, micros::int8 AS micros,
      engine_local_day(started_at) = engine_local_day(${now}) AS "startedToday",
      started_at >= ${week} AS "started7",
      done,
      COALESCE(engine_local_day(ended_at) = engine_local_day(${now}), false) AS "endedToday",
      COALESCE(ended_at >= ${week}, false) AS "ended7",
      prs
    FROM (
      SELECT NULL::text AS account, issue, cwd, cost_micros AS micros, started_at, ended_at,
        status = 'done' AS done, result -> 'prs' AS prs FROM engine_runs
      UNION ALL
      SELECT account, issue, cwd, COALESCE(cost_micros, estimate_micros), started_at, ended_at,
        status = ${RunStatus.Done}, result -> 'prs' FROM runs
    ) activity WHERE started_at >= ${week} OR ended_at >= ${week}`
}

/**
 * Each of `names`' stats from `runs`, by name, every name present (all zeros without a run). A new
 * engine's run counts for the account it signed in as; an old engine's run, whose table names no
 * account, for its project's account now (`projectOf`, then `accountOf` over `accounts`), and for
 * none when that project has none. A run of an account not in `names` counts nowhere. Runs and
 * spend are bucketed by when the run started; merged PRs are the distinct strings of the
 * `result -> 'prs'` of runs that ended done, bucketed by when the run ended, each counted once per
 * account and bucket. O(runs) time and memory.
 */
export function accountStats(
  names: readonly string[],
  runs: readonly AccountRun[],
  accounts: ReadonlyMap<string, string>,
): Map<string, AccountStats> {
  const stats = new Map(names.map((name) => [name, {
    runsToday: 0,
    runs7: 0,
    mergedToday: 0,
    merged7: 0,
    spendTodayMicros: 0,
    spend7Micros: 0,
  }]))
  const merged = new Map(
    names.map((name) => [name, { today: new Set<string>(), week: new Set<string>() }]),
  )
  for (const run of runs) {
    const name = run.account ?? accountOf(accounts, codeProject(run.issue, run.cwd))
    const row = name === null ? undefined : stats.get(name)
    if (name === null || row === undefined) continue
    const micros = Number(run.micros ?? 0)
    if (run.startedToday) {
      row.runsToday++
      row.spendTodayMicros += micros
    }
    if (run.started7) {
      row.runs7++
      row.spend7Micros += micros
    }
    if (!run.done) continue
    const urls = merged.get(name)!
    for (const url of stringList(run.prs)) {
      if (run.endedToday) urls.today.add(url)
      if (run.ended7) urls.week.add(url)
    }
  }
  for (const [name, row] of stats) {
    const urls = merged.get(name)!
    row.mergedToday = urls.today.size
    row.merged7 = urls.week.size
  }
  return stats
}
