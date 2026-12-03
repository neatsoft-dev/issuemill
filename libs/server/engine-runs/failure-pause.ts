/**
 * The engine pauses itself after two failed lead runs in a row (docs/engine-pause.md), so a broken
 * brief, token or checkout does not spend the night's budget one failed run after another.
 * Resuming stays the owner's action.
 *
 * @module
 */
import type postgres from "postgres"
import { RunMode } from "@domain/engine"
import { PushKind, type PushOutcome } from "@server/engine-pushes/push.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
import { setPause } from "@server/engine-settings/pause.ts"
import { type Run, RunStatus, STATUS_NAMES } from "./run.ts"

/** The ends that count as a failed attempt: the same set settlement counts. */
export const FAILED_ENDS: readonly RunStatus[] = [
  RunStatus.Failed,
  RunStatus.Timeout,
  RunStatus.Budget,
  RunStatus.Turns,
]

/** One ended lead run, as the streak reads it. */
export type EndedLead = Pick<Run, `id` | `issue` | `status`>

/** The pause reason after two failed lead runs, the last of them `lastId`. */
export function failurePauseReason(lastId: string): string {
  return `two lead runs failed in a row, the last ${lastId}`
}

/**
 * Whether `reason` is a pause the engine set itself ({@link failurePauseReason}), told apart from
 * the owner's by its text. Such a pause still lets merge on green merge (docs/engine-pause.md).
 */
export function isFailurePause(reason: string | null): boolean {
  return reason?.startsWith(failurePauseReason(``)) ?? false
}

/**
 * Whether a pass paused for `reason` merges nothing: any pause but the engine's own failure pause.
 * The gate sweep and merge on green both ask this, so the two never disagree.
 */
export function pauseStopsMerges(reason: string | null): boolean {
  return reason !== null && !isFailurePause(reason)
}

/**
 * The urgent push that says the engine paused itself: the reason, both runs and how to resume.
 * `runs` is newest first.
 */
export function failurePausePush(reason: string, runs: EndedLead[]) {
  return {
    kind: PushKind.Urgent,
    title: `Ringmaster paused`,
    body: [
      reason,
      ...runs.map((run) =>
        `Run ${run.id} on ${run.issue ?? `no issue`}: ${STATUS_NAMES[run.status]}`
      ),
      `Resume: engine.pause.set with { "value": null, "expected": "${reason}" } ` +
      `(docs/engine-pause.md).`,
    ].join(`\n`),
  }
}

/**
 * After `run` closed: when it is a lead run that failed and the ended lead run before it failed too
 * (stopped runs and runs refused at the usage limit, which cost no attempt, are skipped), pauses
 * the engine with the engine itself as the actor, and sends one urgent push when this call set the
 * pause. An engine paused already, for any reason, is left alone and sends nothing. Answers the
 * push's outcome, or `null` for none.
 */
export async function pauseOnTwoFailures(
  sql: postgres.Sql,
  push: Pusher,
  run: Run,
): Promise<PushOutcome | null> {
  if (run.mode !== RunMode.Lead || !FAILED_ENDS.includes(run.status)) return null
  const last = await sql<EndedLead[]>`
    SELECT id, issue, status FROM runs
    WHERE mode = ${RunMode.Lead} AND ended_at IS NOT NULL
      AND status NOT IN (${RunStatus.Running}, ${RunStatus.Stopped}, ${RunStatus.Limited})
    ORDER BY ended_at DESC, id DESC
    LIMIT 2`
  if (last.length < 2 || !last.every((ended) => FAILED_ENDS.includes(ended.status))) return null
  const reason = failurePauseReason(last[0].id)
  const set = await setPause(sql, reason, null, { userId: null, requestId: null })
  if (set.outcome !== `set`) return null
  return await push(failurePausePush(reason, last), run.id)
}
