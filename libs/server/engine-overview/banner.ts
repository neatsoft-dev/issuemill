import type postgres from "postgres"
import type { BannerFacts } from "@domain/engine"
import { readPassActivePause } from "@server/engine-queue/own-settings.ts"
import { readHeldGroups, readLimitsSum } from "@server/engine-settings/groups.ts"
import { isoTime } from "./days.ts"
import { readRecentRuns } from "./runs.ts"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The facts the "Needs you" banner decides from: the pause a pass obeys and its end ({@link readPassActivePause}), the
 * sum of the group limits ({@link readLimitsSum}), the groups held by theirs ({@link readHeldGroups}), the runs and headless stalls of the last 24 hours, and the newest
 * imported session. On a project's page the runs are that project's; everything else is the
 * engine's, as on the old dashboard.
 */
export async function readBanner(
  sql: postgres.Sql,
  now: Date,
  todayMicros: number,
  project: string | null = null,
): Promise<BannerFacts> {
  const since = new Date(now.getTime() - DAY_MS)
  // Headless runs only: a pause in the owner's own session is not the loop stalling.
  const stalls = await sql<{ toAt: Date }[]>`
    SELECT to_at AS "toAt" FROM v_stalls
    WHERE to_at >= ${since} AND kind = 'headless' ORDER BY to_at`
  // The sessions table, not v_sessions: the view sums every API call to answer.
  const [last] = await sql<{ at: Date | null }[]>`
    SELECT MAX(COALESCE(ended_at, started_at)) AS at FROM engine_sessions`
  const pause = await readPassActivePause(sql, now)
  return {
    now: now.toISOString(),
    paused: pause?.reason ?? null,
    pausedUntil: pause?.until?.toISOString() ?? null,
    todayMicros,
    limitsUsd: await readLimitsSum(sql),
    held: await readHeldGroups(sql, now),
    runs: await readRecentRuns(sql, now, project),
    stalls: stalls.map((row) => row.toAt.toISOString()),
    lastImport: isoTime(last?.at ?? null),
  }
}
