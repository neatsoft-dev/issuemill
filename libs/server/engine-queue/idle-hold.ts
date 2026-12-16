/**
 * The new engine's own idle hold on a project (docs/engine-queue.md, "Holds"), ported from the old
 * engine's `holdOnIdleStreak` (`src/agent-run.ts`): {@link IDLE_STREAK} lead runs in a row on one
 * project that ended `waiting` or `blocked` with no PR, each started within the last
 * {@link IDLE_HOLD_MS} and none still running beside them, hold its new runs for
 * {@link IDLE_HOLD_MS} and push why, once per hold. The hold is stored in `project_idle_holds`, never in the mirrored
 * `engine_meta`, and resuming the engine ends every hold ({@link liftIdleHolds}).
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { RunMode } from "@domain/engine"
import { PushKind } from "@server/engine-pushes/push.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
import { type PushedRun, runLines } from "@server/engine-runs/pushes.ts"
import { RunStatus } from "@server/engine-runs/run.ts"

/** Lead runs on one project in a row that end `waiting` or `blocked` with no PR before a hold. */
export const IDLE_STREAK = 3
/** How long an idle hold keeps a project's new lead runs from starting. */
export const IDLE_HOLD_MS = 6 * 3600_000

/** Any number, so two runs that end at once read the streak one after the other. */
const IDLE_HOLD_LOCK = 4_900_260

const Prs = type(`unknown[]`)

/** A lead run as the streak reads it. */
export interface StreakRun {
  issue: string
  status: RunStatus
  result: Record<string, unknown> | null
  startedAt: Date
}

/** Whether `run` could not start or finish: it ended `waiting` or `blocked` with no PR. */
export function idleEnd(run: Pick<StreakRun, `status` | `result`>): boolean {
  const prs = Prs(run.result?.prs)
  return (run.status === RunStatus.Waiting || run.status === RunStatus.Blocked) &&
    (prs instanceof type.errors || prs.length === 0)
}

/**
 * Whether `last`, a project's newest lead runs, newest first, make an idle streak at `now`: none
 * is still running, and the newest {@link IDLE_STREAK} all ended idle ({@link idleEnd}) and
 * started within the last {@link IDLE_HOLD_MS}. A running run may still open a PR, and an old idle
 * end says nothing about the project's issues today.
 */
export function idleStreak(last: readonly StreakRun[], now: Date): boolean {
  const since = now.getTime() - IDLE_HOLD_MS
  return last.length >= IDLE_STREAK && !last.some((run) => run.status === RunStatus.Running) &&
    last.slice(0, IDLE_STREAK).every((run) => idleEnd(run) && run.startedAt.getTime() > since)
}

/** The push an idle hold on `project` until `until` sends, for the streak `last` ended by `run`. */
export function idlePush(project: string, until: Date, last: readonly StreakRun[], run: PushedRun) {
  return {
    kind: PushKind.Ask,
    title: `${project}: nothing the lead can start`,
    body: [
      `${IDLE_STREAK} runs in a row could not start: ${last.map((row) => row.issue).join(`, `)}.`,
      `No new ${project} runs until ${until.toISOString()}. Unblock or reorder its issues; ` +
      `resuming the engine lifts the hold now.`,
      ...runLines(run),
    ].join(`\n`),
  }
}

/**
 * After `run`, a lead run on an issue of `project`, ended: holds the project for
 * {@link IDLE_HOLD_MS} from `now` and sends one push when its last {@link IDLE_STREAK} ended lead
 * runs started after the stored hold all ended idle and no lead run of the project still runs
 * ({@link idleStreak}). Only ended runs started after
 * the stored hold count, so a call for the same run again, or for a run that ends while the hold
 * lasts, finds no streak and sends nothing. Two calls take one lock, so the second reads the hold
 * the first wrote. Answers whether it held the project.
 */
export async function holdOnIdleStreak(
  sql: postgres.Sql,
  push: Pusher,
  run: PushedRun,
  project: string,
  now: Date,
): Promise<boolean> {
  const until = new Date(now.getTime() + IDLE_HOLD_MS)
  const last = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${IDLE_HOLD_LOCK})`
    const last = await tx<StreakRun[]>`
      SELECT issue, status, result, started_at AS "startedAt" FROM runs
       WHERE mode = ${RunMode.Lead} AND issue IS NOT NULL
         AND split_part(split_part(issue, '#', 1), '/', 2) = ${project}
         AND (status = ${RunStatus.Running} OR started_at > COALESCE(
           (SELECT until FROM project_idle_holds WHERE project = ${project}), '-infinity'))
       ORDER BY status = ${RunStatus.Running} DESC, started_at DESC, id DESC
       LIMIT ${IDLE_STREAK}`
    if (!idleStreak(last, now)) return null
    await tx`
      INSERT INTO project_idle_holds (project, until) VALUES (${project}, ${until})
      ON CONFLICT (project) DO UPDATE SET until = EXCLUDED.until`
    return last
  }) as StreakRun[] | null
  if (!last) return false
  await push(idlePush(project, until, last, run), run.id)
  return true
}

/** Each project's own idle hold, an ISO time, ended or not. */
export async function readOwnIdleHolds(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Map<string, string>> {
  const rows = await sql<{ project: string; until: Date }[]>`
    SELECT project, until FROM project_idle_holds`
  return new Map(rows.map((row) => [row.project, row.until.toISOString()]))
}

/**
 * Ends every idle hold that lasts past `now`, as the old `unpause` did. The rows stay, set to
 * `now`: the next streak counts only runs started after it.
 */
export async function liftIdleHolds(sql: postgres.Sql, now: Date): Promise<void> {
  await sql`UPDATE project_idle_holds SET until = ${now} WHERE until > ${now}`
}
