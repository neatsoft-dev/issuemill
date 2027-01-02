import type postgres from "postgres"
import type { BannerFacts, OverviewBanner } from "@domain/engine"
import { readGithubShortage, readPassActivePause, sqlMarks } from "@server/engine-queue/+lib.ts"
import { RunStatus } from "@server/engine-runs/+lib.ts"
import { type GroupScope, readHeldGroups, readLimitsSum } from "@server/engine-settings/+lib.ts"
import { isoTime } from "./days.ts"
import { readRecentRuns } from "./runs.ts"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * When each headless stall that ended at or after `since` ended, oldest first: the rows of
 * `v_stalls` (a gap of 600 s or more between two messages of a session) of headless runs. Headless
 * only: a pause in the owner's own session is not the loop stalling. The view finds the gaps over
 * every message ever stored; this read looks only at the headless sessions whose newest message is
 * at or after `since`, over all their messages, so a gap that began before `since` still has its
 * first message. The newest message takes one index lookup per table per session. Gaps are worked out
 * per session, so the plan reads by index whatever the planner guesses.
 */
export async function readStalls(sql: postgres.Sql, since: Date): Promise<Date[]> {
  const rows = await sql<{ toAt: Date }[]>`
    SELECT g.to_at AS "toAt" FROM v_session_kind k CROSS JOIN LATERAL (
      SELECT at AS to_at, engine_round(
        (engine_julianday(at) - engine_julianday(LAG(at) OVER (ORDER BY at))) * 86400) AS gap_sec
      FROM engine_message_times WHERE session_id = k.id) g
    WHERE k.kind = 'headless'
      AND (SELECT at FROM engine_message_times WHERE session_id = k.id
        ORDER BY at DESC LIMIT 1) >= ${since}
      AND g.gap_sec >= 600 AND g.to_at >= ${since}
    ORDER BY g.to_at`
  return rows.map((row) => row.toAt)
}

/** Total running runs across both engines, without exposing other groups' run details. */
async function readRunningCount(sql: postgres.Sql): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    SELECT (
      (SELECT COUNT(*) FROM engine_runs WHERE status = 'running') +
      (SELECT COUNT(*) FROM runs WHERE status = ${RunStatus.Running})
    )::int4 AS count`
  return row.count
}

/**
 * What Now and the admin app show of the engine's state: the pause a pass obeys and its end
 * ({@link readPassActivePause}), the sum of the group limits ({@link readLimitsSum}) and the groups
 * held by theirs ({@link readHeldGroups}), and when GitHub's used-up requests are back. With `limits`, the sum is of the groups it sees;
 * everything else is the engine's, as on the old dashboard.
 */
export async function readBanner(
  sql: postgres.Sql,
  now: Date,
  todayMicros: number,
  limits: GroupScope | null = null,
): Promise<OverviewBanner> {
  const pause = await readPassActivePause(sql, now)
  const github = await readGithubShortage(sqlMarks(sql), now)
  return {
    now: now.toISOString(),
    paused: pause?.reason ?? null,
    pausedUntil: pause?.until?.toISOString() ?? null,
    githubUntil: github?.usedUp && !github.guessed ? new Date(github.reset).toISOString() : null,
    todayMicros,
    limitsUsd: await readLimitsSum(sql, limits),
    held: await readHeldGroups(sql, now),
    runningCount: await readRunningCount(sql),
  }
}

/** The newest imported session's time, as an ISO string; `null` when nothing was imported. */
export async function readLastImport(sql: postgres.Sql): Promise<string | null> {
  // The sessions table, not v_sessions: the view sums every API call to answer.
  const [last] = await sql<{ at: Date | null }[]>`
    SELECT MAX(COALESCE(ended_at, started_at)) AS at FROM engine_sessions`
  return isoTime(last?.at ?? null)
}

/**
 * What only the admin app's "Needs you" banner decides from too: the runs and headless stalls of
 * the last 24 hours, and the newest imported session.
 */
export async function readBannerDetail(
  sql: postgres.Sql,
  now: Date,
): Promise<Pick<BannerFacts, `runs` | `stalls` | `lastImport`>> {
  const stalls = await readStalls(sql, new Date(now.getTime() - DAY_MS))
  return {
    runs: await readRecentRuns(sql, now),
    stalls: stalls.map((at) => at.toISOString()),
    lastImport: await readLastImport(sql),
  }
}
