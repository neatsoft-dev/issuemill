import type postgres from "postgres"
import { type EngineKpis, FAILED_STATUSES } from "@domain/engine"
import { RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { localDayBounds, localDays } from "./days.ts"
import { readNewRunFacts, readRunFacts, type RunFact } from "./runs.ts"

const DAY_MS = 24 * 60 * 60 * 1000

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
): Promise<number> {
  const { start, end } = localDayBounds(now)
  if (counts !== undefined) {
    return [...await readRunFacts(sql, start), ...await readNewRunFacts(sql, start)]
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

/**
 * The key figures: merged issues (`v_goal_merged`, the days `v_goal` counts them on, without the
 * cost of the rest of `v_goal`) and spend in micros over 7 and 30 engine days, runs started today,
 * runs running now, and runs that ended badly in the last 7 × 24 hours. `v_goal_merged` has no
 * project, so the figures of the projects `counts` keeps come from their runs instead
 * ({@link projectKpis}). The new engine's runs count in the spend, the runs started today, the runs
 * running now and the failed runs, and in every figure of such projects. The overall merged figures
 * count both engines' issues, as `v_goal` does.
 */
export async function readKpis(
  sql: postgres.Sql,
  now: Date,
  counts?: (project: string) => boolean,
): Promise<EngineKpis> {
  if (counts !== undefined) {
    const runs = [...await readRunFacts(sql), ...await readNewRunFacts(sql)]
    return projectKpis(runs.filter((run) => counts(run.project)), now)
  }
  const days = localDays(now, 30)
  const [goal] = await sql<{ merged7: number; merged30: number }[]>`
    SELECT
      COALESCE(SUM(merged_issues) FILTER (WHERE day >= ${days[23]}), 0)::float8 AS merged7,
      COALESCE(SUM(merged_issues), 0)::float8 AS merged30
    FROM v_goal_merged WHERE day >= ${days[0]}`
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
    merged7: goal.merged7,
    cost7Micros: Number(runs.cost7Micros) + Number(own.cost7Micros),
    merged30: goal.merged30,
    cost30Micros: Number(runs.cost30Micros) + Number(own.cost30Micros),
    runsToday: runs.today + own.today,
    runningNow: runs.running + own.running,
    failed7: runs.failed + own.failed,
  }
}

/**
 * A project's key figures from its runs, as the old engine computes them: merged issues are the
 * distinct issues of its runs that ended `done`, cost is what its runs cost, both over the last
 * 7 and 30 × 24 hours; runs today count from the start of the engine day.
 */
export function projectKpis(runs: readonly RunFact[], now: Date): EngineKpis {
  const since = (days: number) => {
    const from = new Date(now.getTime() - days * DAY_MS).toISOString()
    return runs.filter((run) => run.startedAt >= from)
  }
  const merged = (list: RunFact[]) =>
    new Set(list.filter((run) => run.status === `done` && run.issue).map((run) => run.issue)).size
  const cost = (list: RunFact[]) => list.reduce((sum, run) => sum + run.costMicros, 0)
  const today = localDayBounds(now).start.toISOString()
  const week = since(7)
  const month = since(30)
  return {
    merged7: merged(week),
    cost7Micros: cost(week),
    merged30: merged(month),
    cost30Micros: cost(month),
    runsToday: runs.filter((run) => run.startedAt >= today).length,
    runningNow: runs.filter((run) => run.status === `running`).length,
    failed7: week.filter((run) => FAILED_STATUSES.includes(run.status)).length,
  }
}
