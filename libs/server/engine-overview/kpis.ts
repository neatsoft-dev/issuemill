import type postgres from "postgres"
import { zonedDateTime } from "@spy4x/time/tz"
import { type EngineKpis, FAILED_STATUSES } from "@domain/engine"
import { RunStatus, STATUS_NAMES } from "@server/engine-runs/+lib.ts"
import { codeProject, engineTimeZone } from "@server/engine-settings/+lib.ts"
import { localDayBounds, localDays } from "./days.ts"
import { readNewRunFacts, readRunFacts, type RunFact } from "./runs.ts"

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/** The `runs.status` codes whose names are in {@link FAILED_STATUSES}. */
const FAILED_CODES = Object.entries(STATUS_NAMES)
  .filter(([, name]) => FAILED_STATUSES.includes(name)).map(([code]) => Number(code))

/**
 * What the lead's runs that started on today's engine day cost, in micros (millionths of a
 * dollar): the sum the old engine stops the loop on, plus the new engine's runs, each at its cost
 * or, without one, at its estimate. Interactive sessions do not count. Postgres sums `cost_micros`
 * as `numeric` and postgres.js reads `int8` as a string, so the sum is cast to `int8` and parsed
 * here, an exact integer far below `Number.MAX_SAFE_INTEGER`. With `counts`, only the runs of the
 * projects it keeps, from today's runs' facts.
 */
export async function readTodayMicros(
  sql: postgres.Sql,
  now: Date,
  counts?: (project: string) => boolean,
  ownerOf: (name: string) => string = (name) => name,
): Promise<number> {
  const { start, end } = localDayBounds(now)
  if (counts !== undefined) {
    return [
      ...await readRunFacts(sql, start, ownerOf),
      ...await readNewRunFacts(sql, start, ownerOf),
    ]
      .filter((run) => counts(run.project) && run.startedAt < end.toISOString())
      .reduce((sum, run) => sum + run.costMicros, 0)
  }
  const [row] = await sql<{ micros: string }[]>`
    SELECT COALESCE(SUM(micros), 0)::int8 AS micros FROM (
      SELECT cost_micros AS micros, started_at FROM engine_runs
      UNION ALL
      SELECT COALESCE(cost_micros, estimate_micros), started_at FROM runs
    ) spend WHERE started_at >= ${start} AND started_at < ${end}`
  return Number(row.micros)
}

/** How many issues were merged over the last 7 and 30 engine days. */
export type MergedCounts = Pick<EngineKpis, `merged7` | `merged30`>

/**
 * The merged issues of both engines over the last 7 and 30 engine days, from
 * `v_goal_merged_issues`, the rows `v_goal` counts, on the days it counts them. With `counts`,
 * only the issues of the projects it keeps, by each issue's repository.
 */
export async function readMergedCounts(
  sql: postgres.Sql,
  now: Date,
  counts?: (project: string) => boolean,
  ownerOf: (name: string) => string = (name) => name,
): Promise<MergedCounts> {
  const days = localDays(now, 30)
  const rows = await sql<{ issue: string; day: string }[]>`
    SELECT issue, day FROM v_goal_merged_issues WHERE day >= ${days[0]}`
  const kept = counts === undefined
    ? [...rows]
    : rows.filter((row) => counts(ownerOf(codeProject(row.issue, ``))))
  return { merged7: kept.filter((row) => row.day >= days[23]).length, merged30: kept.length }
}

/**
 * The key figures: merged issues ({@link readMergedCounts}) and spend in micros over 7 and 30
 * engine days, runs started today, runs running now, and runs that ended badly in the last
 * 7 × 24 hours. With `counts`, the figures are of the projects it keeps, all but the merged issues
 * from their runs ({@link projectKpis}). The new engine's runs count in the spend, the runs started
 * today, the runs running now and the failed runs, and in every such figure of those projects.
 */
export async function readKpis(
  sql: postgres.Sql,
  now: Date,
  counts?: (project: string) => boolean,
  ownerOf: (name: string) => string = (name) => name,
): Promise<EngineKpis> {
  if (counts !== undefined) {
    const since = zonedDateTime(localDays(now, 30)[0], `00:00`, engineTimeZone())
    const runs = [
      ...await readRunFacts(sql, since, ownerOf, true),
      ...await readNewRunFacts(sql, since, ownerOf, true),
    ]
    const merged = await readMergedCounts(sql, now, counts, ownerOf)
    return projectKpis(runs.filter((run) => counts(run.project)), merged, now)
  }
  const days = localDays(now, 30)
  const merged = await readMergedCounts(sql, now)
  // Spend sums `cost_micros` by the same engine day `v_goal` groups it by, as an exact `int8`.
  const [runs] = await sql<
    { today: number; running: number; failed: number; cost7Micros: string; cost30Micros: string }[]
  >`
    SELECT
      COUNT(*) FILTER (WHERE started_at >= ${localDayBounds(now).start})::int4 AS today,
      COUNT(*) FILTER (WHERE status = 'running')::int4 AS running,
      COUNT(*) FILTER (WHERE started_at >= ${new Date(now.getTime() - WEEK_MS)}
        AND status IN ('failed', 'timeout', 'budget', 'turns'))::int4 AS failed,
      COALESCE(SUM(cost_micros) FILTER (WHERE engine_local_day(started_at) >= ${days[23]}), 0)
        ::int8 AS "cost7Micros",
      COALESCE(SUM(cost_micros) FILTER (WHERE engine_local_day(started_at) >= ${days[0]}), 0)
        ::int8 AS "cost30Micros"
    FROM engine_runs`
  const [own] = await sql<
    { today: number; running: number; failed: number; cost7Micros: string; cost30Micros: string }[]
  >`
    SELECT
      COUNT(*) FILTER (WHERE started_at >= ${localDayBounds(now).start})::int4 AS today,
      COUNT(*) FILTER (WHERE status = ${RunStatus.Running})::int4 AS running,
      COUNT(*) FILTER (WHERE started_at >= ${new Date(now.getTime() - WEEK_MS)}
        AND status = ANY(${FAILED_CODES}::int2[]))::int4 AS failed,
      COALESCE(SUM(COALESCE(cost_micros, estimate_micros))
        FILTER (WHERE engine_local_day(started_at) >= ${days[23]}), 0)::int8 AS "cost7Micros",
      COALESCE(SUM(COALESCE(cost_micros, estimate_micros))
        FILTER (WHERE engine_local_day(started_at) >= ${days[0]}), 0)::int8 AS "cost30Micros"
    FROM runs`
  return {
    merged7: merged.merged7,
    cost7Micros: Number(runs.cost7Micros) + Number(own.cost7Micros),
    merged30: merged.merged30,
    cost30Micros: Number(runs.cost30Micros) + Number(own.cost30Micros),
    runsToday: runs.today + own.today,
    runningNow: runs.running + own.running,
    failed7: runs.failed + own.failed,
  }
}

/**
 * Some projects' key figures: `merged`, their merged issues ({@link readMergedCounts}), and from
 * their `runs` the cost over the same 7 and 30 engine days, the runs started today, those running
 * now and those that ended badly in the last 7 × 24 hours.
 */
export function projectKpis(
  runs: readonly RunFact[],
  merged: MergedCounts,
  now: Date,
): EngineKpis {
  const startedSince = (from: Date) => runs.filter((run) => run.startedAt >= from.toISOString())
  const cost = (days: number) =>
    startedSince(zonedDateTime(localDays(now, days)[0], `00:00`, engineTimeZone()))
      .reduce((sum, run) => sum + run.costMicros, 0)
  return {
    merged7: merged.merged7,
    cost7Micros: cost(7),
    merged30: merged.merged30,
    cost30Micros: cost(30),
    runsToday: startedSince(localDayBounds(now).start).length,
    runningNow: runs.filter((run) => run.status === `running`).length,
    failed7: startedSince(new Date(now.getTime() - WEEK_MS))
      .filter((run) => FAILED_STATUSES.includes(run.status)).length,
  }
}
