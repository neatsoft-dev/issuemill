/**
 * The engine holds an account after two of its lead runs failed in a row (docs/engine-pause.md, "A
 * failing account is held"), so a broken sign-in, adapter or checkout does not spend that account's
 * budget one failed run after another, while the other accounts go on (spy4x/issuemill#937). The
 * hold ends by itself: 15 minutes at first, and twice as long each time that account's leads fail
 * again after it, up to 4 hours, so a fault that passes costs minutes and one that stays costs few
 * runs.
 *
 * Before spy4x/issuemill#937 the engine paused itself instead; {@link failurePauseReason} and the
 * checks on it stay for such a pause written before the deploy, which nothing writes any more.
 *
 * @module
 */
import type postgres from "postgres"
import { DEFAULT_ACCOUNT, failureHold, RunMode } from "@domain/engine"
import { PushKind, type PushOutcome } from "@server/engine-pushes/push.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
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
 * How long an account waits after its leads failed again, in milliseconds: {@link FIRST_WAIT_MS}
 * when no failure hold of it ran out before (`before` is `null`), else twice the step nearest to
 * `before`, the wait of that hold, at most {@link LONGEST_WAIT_MS}.
 */
export function nextFailureWait(before: number | null): number {
  if (before === null || before < FIRST_WAIT_MS / 2) return FIRST_WAIT_MS
  const step = Math.round(Math.log2(before / FIRST_WAIT_MS))
  return Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (step + 1))
}

/** One ended lead run, as the streak reads it. */
export type EndedLead = Pick<Run, `id` | `issue` | `status`>

/**
 * The pause reason the engine wrote after two failed lead runs, the last of them `lastId`, before
 * spy4x/issuemill#937. Nothing writes it any more: failed leads now hold only their account
 * ({@link holdOnTwoFailures}). It stays so such a pause still in force after the deploy is read
 * as before.
 */
export function failurePauseReason(lastId: string): string {
  return `two lead runs failed in a row, the last ${lastId}`
}

/**
 * Whether `reason` is a pause the engine set itself ({@link failurePauseReason}), told apart from
 * the owner's by its text. Such a pause still lets merge on green merge (docs/engine-pause.md).
 * Nothing writes one any more; one written before spy4x/issuemill#937 ends by itself.
 */
export function isFailurePause(reason: string | null): boolean {
  return reason?.startsWith(failurePauseReason(``)) ?? false
}

/**
 * Whether a pass paused for `reason` merges nothing: any pause but the engine's own failure pause,
 * which nothing writes any more ({@link failurePauseReason}). The gate sweep and merge on green
 * both ask this, so the two never disagree.
 */
export function pauseStopsMerges(reason: string | null): boolean {
  return reason !== null && !isFailurePause(reason)
}

/**
 * The urgent push that says the engine held `account`: why, both runs, and when its leads start
 * again (`until`). `runs` is newest first.
 */
export function failureHoldPush(account: string, runs: EndedLead[], until: Date) {
  const at = until.toISOString()
  return {
    kind: PushKind.Urgent,
    title: `Issuemill held ${account}`,
    body: [
      failureHold(account, at),
      ...runs.map((run) =>
        `Run ${run.id} on ${run.issue ?? `no issue`}: ${STATUS_NAMES[run.status]}`
      ),
      `It starts leads of ${account} again at ${at}.`,
    ].join(`\n`),
  }
}

/**
 * After `run` closed: when it is a lead run that failed and the ended lead run of its account
 * before it failed too (stopped runs and runs refused at the usage limit, which cost no attempt,
 * are skipped; other accounts' runs are not read), holds that account in `engine_account_holds`
 * until `now` plus {@link nextFailureWait}: the wait doubles when the account's row left from
 * before is a failure hold that ran out. An account held already, for either reason, is left
 * alone and sends nothing, so a second finish of the same run sends nothing either. A wait of
 * {@link PUSH_FROM_MS} or more sends one urgent push when this call wrote the hold. A lead run
 * that ended well removes its account's failure hold that ran out, so the next wait is the first
 * again. Touches no pause. Answers the push's outcome, or `null` for none.
 */
export async function holdOnTwoFailures(
  sql: postgres.Sql,
  push: Pusher,
  run: Run,
  now: Date,
): Promise<PushOutcome | null> {
  if (run.mode !== RunMode.Lead || SKIPPED_ENDS.includes(run.status)) return null
  const account = run.account ?? DEFAULT_ACCOUNT
  if (!FAILED_ENDS.includes(run.status)) {
    await sql`
      DELETE FROM engine_account_holds
      WHERE account = ${account} AND failures_wait_ms IS NOT NULL AND until <= ${now}`
    return null
  }
  const last = await sql<EndedLead[]>`
    SELECT id, issue, status FROM runs
    WHERE mode = ${RunMode.Lead} AND account = ${account} AND ended_at IS NOT NULL
      AND status NOT IN ${sql(SKIPPED_ENDS)}
    ORDER BY ended_at DESC, id DESC
    LIMIT 2`
  if (last.length < 2 || !last.every((ended) => FAILED_ENDS.includes(ended.status))) return null
  const [left] = await sql<{ until: Date; waitMs: number | null }[]>`
    SELECT until, failures_wait_ms AS "waitMs" FROM engine_account_holds
    WHERE account = ${account}`
  if (left && left.until > now) return null
  const wait = nextFailureWait(left?.waitMs ?? null)
  const until = new Date(now.getTime() + wait)
  const written = await sql`
    INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms, created_at)
    VALUES (${account}, ${until}, ${run.id}, ${wait}, ${now})
    ON CONFLICT (account) DO UPDATE SET
      until = EXCLUDED.until,
      run_id = EXCLUDED.run_id,
      failures_wait_ms = EXCLUDED.failures_wait_ms,
      sign_in = false,
      created_at = EXCLUDED.created_at
    WHERE engine_account_holds.until <= ${now}
    RETURNING account`
  if (written.length === 0 || wait < PUSH_FROM_MS) return null
  return await push(failureHoldPush(account, last, until), run.id)
}
