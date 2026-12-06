/**
 * The engine pauses itself after two failed lead runs in a row (docs/engine-pause.md), so a broken
 * brief, token or checkout does not spend the night's budget one failed run after another. The
 * pause ends by itself: 15 minutes at first, and twice as long each time leads fail again after
 * it, up to 4 hours, so a fault that passes costs minutes and one that stays costs few runs.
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

/** The ends that cost no attempt, so the streak skips them. */
const SKIPPED_ENDS: readonly RunStatus[] = [RunStatus.Running, RunStatus.Stopped, RunStatus.Limited]

/** The first wait after two failed lead runs, in milliseconds. */
export const FIRST_WAIT_MS = 15 * 60_000

/** The longest wait: a fault that stays costs one failed lead run per this long. */
export const LONGEST_WAIT_MS = 4 * 3_600_000

/** From this wait on the owner gets a push: a fault that outlasted the shorter waits is no blip. */
export const PUSH_FROM_MS = 3_600_000

/**
 * How long the engine waits after leads failed again, in milliseconds: {@link FIRST_WAIT_MS} when
 * no failure pause ran out before (`before` is `null`), else twice the step nearest to `before`,
 * the wait of that pause, at most {@link LONGEST_WAIT_MS}.
 */
export function nextFailureWait(before: number | null): number {
  if (before === null || before < FIRST_WAIT_MS / 2) return FIRST_WAIT_MS
  const step = Math.round(Math.log2(before / FIRST_WAIT_MS))
  return Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (step + 1))
}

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
 * The urgent push that says the engine paused itself: the reason, both runs, when the pause ends
 * (`until`) and how to resume before that. `runs` is newest first.
 */
export function failurePausePush(reason: string, runs: EndedLead[], until: Date) {
  return {
    kind: PushKind.Urgent,
    title: `Issuemill paused`,
    body: [
      reason,
      ...runs.map((run) =>
        `Run ${run.id} on ${run.issue ?? `no issue`}: ${STATUS_NAMES[run.status]}`
      ),
      `It starts leads again by itself at ${until.toISOString()}.`,
      `Resume now: engine.pause.set with { "value": null, "expected": "${reason}" } ` +
      `(docs/engine-pause.md).`,
    ].join(`\n`),
  }
}

/**
 * After `run` closed: when it is a lead run that failed and the ended lead run before it failed too
 * (stopped runs and runs refused at the usage limit, which cost no attempt, are skipped), pauses
 * the engine with the engine itself as the actor, until `now` plus {@link nextFailureWait}: the
 * wait doubles when the pause row left from before is a failure pause that ran out, which a resume
 * or a new pause removes. A wait of {@link PUSH_FROM_MS} or more sends one urgent push when this
 * call set the pause. An engine paused already, for any reason, is left alone and sends nothing.
 * A lead run that ended well removes a failure pause that ran out, so the next wait is the first
 * again. Answers the push's outcome, or `null` for none.
 */
export async function pauseOnTwoFailures(
  sql: postgres.Sql,
  push: Pusher,
  run: Run,
  now = new Date(),
): Promise<PushOutcome | null> {
  if (run.mode !== RunMode.Lead || SKIPPED_ENDS.includes(run.status)) return null
  if (!FAILED_ENDS.includes(run.status)) {
    await sql`
      DELETE FROM engine_pause
      WHERE until <= ${now} AND starts_with(reason, ${failurePauseReason(``)})`
    return null
  }
  const last = await sql<EndedLead[]>`
    SELECT id, issue, status FROM runs
    WHERE mode = ${RunMode.Lead} AND ended_at IS NOT NULL AND status NOT IN ${sql(SKIPPED_ENDS)}
    ORDER BY ended_at DESC, id DESC
    LIMIT 2`
  if (last.length < 2 || !last.every((ended) => FAILED_ENDS.includes(ended.status))) return null
  const [left] = await sql<{ reason: string; waited: number | null }[]>`
    SELECT reason, (extract(epoch FROM until - updated_at) * 1000)::float8 AS waited
    FROM engine_pause`
  const wait = nextFailureWait(left && isFailurePause(left.reason) ? left.waited : null)
  const until = new Date(now.getTime() + wait)
  const reason = failurePauseReason(last[0].id)
  const set = await setPause(sql, reason, null, { userId: null, requestId: null }, until, now)
  if (set.outcome !== `set` || wait < PUSH_FROM_MS) return null
  return await push(failurePausePush(reason, last, until), run.id)
}
