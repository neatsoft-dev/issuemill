import type postgres from "postgres"
import { accountOf, type AccountStats } from "@domain/engine"
import { codeProject } from "@server/engine-settings/install.ts"

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/** One run of either engine, as {@link accountStats} counts it, with its day worked out. */
export interface AccountRun {
  /** The account a new engine's run signed in as; `null` for an old engine's run. */
  account: string | null
  issue: string | null
  cwd: string
  /** Its cost, else (new engine only) its estimate, in micros; `null` for none. */
  micros: string | number | null
  /** It started on the engine day of the read. */
  startedToday: boolean
}

/** One account's merged PRs, as {@link readAccountMerged} counts them. */
export interface AccountMerged {
  account: string
  today: number
  week: number
}

/**
 * Both engines' runs that started in the 7 × 24 hours before `now`, in one query: today is `now`'s
 * engine day (`engine_local_day`), as the group spend counts it. A new engine's run costs its cost
 * or, without one, its estimate; an old engine's run its cost, as `readGroupSpendToday` reads them.
 */
export async function readAccountRuns(db: postgres.Sql, now: Date): Promise<AccountRun[]> {
  const week = new Date(now.getTime() - WEEK_MS)
  // Aliased, so the row reads the same on a connection that turns names to camel case.
  return await db<AccountRun[]>`
    SELECT account, issue, cwd, micros::int8 AS micros,
      engine_local_day(started_at) = engine_local_day(${now}) AS "startedToday"
    FROM (
      SELECT NULL::text AS account, issue, cwd, cost_micros AS micros, started_at FROM engine_runs
      UNION ALL
      SELECT account, issue, cwd, COALESCE(cost_micros, estimate_micros), started_at FROM runs
    ) activity WHERE started_at >= ${week}`
}

/**
 * Each account's merged PRs: those a run of it names (`v_run_prs`, whatever the run's status or end
 * time) that `engine_pr_stats` stores as MERGED, bucketed by when they merged. A PR is its merge
 * commit (without one, its repository in any letter case) and its number, so one named under a
 * repository's old and new name counts once, and two PRs merged in one commit count twice. Only the
 * new engine's runs name an account, so an old engine's run adds none.
 */
export async function readAccountMerged(db: postgres.Sql, now: Date): Promise<AccountMerged[]> {
  const week = new Date(now.getTime() - WEEK_MS)
  return await db<AccountMerged[]>`
    SELECT r.account,
      count(DISTINCT (COALESCE(p.merge_commit, lower(r.repo)), r.number))
        FILTER (WHERE engine_local_day(p.merged_at) = engine_local_day(${now}))::int4 AS today,
      count(DISTINCT (COALESCE(p.merge_commit, lower(r.repo)), r.number))::int4 AS week
    FROM v_run_prs r
    JOIN engine_pr_stats p ON lower(p.repo) = lower(r.repo) AND p.number = r.number
    WHERE p.state = 'MERGED' AND p.merged_at >= ${week}
    GROUP BY r.account`
}

/**
 * Each of `names`' stats from `runs` and `merged`, by name, every name present (all zeros without
 * either). A new engine's run counts for the account it signed in as; an old engine's run, whose
 * table names no account, for its project's account now (`projectOf`, then `accountOf` over
 * `accounts`), and for none when that project has none. A run or a merged count of an account not
 * in `names` counts nowhere. Runs and spend are bucketed by when the run started. O(runs) time and
 * memory.
 */
export function accountStats(
  names: readonly string[],
  runs: readonly AccountRun[],
  accounts: ReadonlyMap<string, string>,
  merged: readonly AccountMerged[],
  ownerOf: (name: string) => string = (name) => name,
): Map<string, AccountStats> {
  const stats = new Map(names.map((name) => [name, {
    runsToday: 0,
    runs7: 0,
    mergedToday: 0,
    merged7: 0,
    spendTodayMicros: 0,
    spend7Micros: 0,
  }]))
  for (const run of runs) {
    const name = run.account ?? accountOf(accounts, ownerOf(codeProject(run.issue, run.cwd)))
    const row = name === null ? undefined : stats.get(name)
    if (row === undefined) continue
    const micros = Number(run.micros ?? 0)
    if (run.startedToday) {
      row.runsToday++
      row.spendTodayMicros += micros
    }
    row.runs7++
    row.spend7Micros += micros
  }
  for (const { account, today, week } of merged) {
    const row = stats.get(account)
    if (row === undefined) continue
    row.mergedToday = today
    row.merged7 = week
  }
  return stats
}
