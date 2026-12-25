/**
 * Settles the runs that ended while their queue item stayed claimed: `finish` threw or was killed
 * before its settle step moved the item (docs/engine-queue.md, "Claims").
 *
 * @module
 */
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import { answerStatus } from "@server/engine-runs/final-status.ts"
import type { EngineDeps } from "@server/engine-runs/lifecycle.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { addEvent, getRun } from "@server/engine-runs/store.ts"
import { STOP_TIMEOUT_SEC } from "@server/engine-runs/systemd-runner.ts"
import { QueueStatus } from "./queue.ts"

/**
 * How many failed tries a run gets. `settleRun` may extend the claim's lease before it throws, so
 * retries without an end would keep the claim from ever expiring.
 */
const SETTLE_TRIES = 20

/** Starts the Error event of a failed try, which is what counts the tries. */
const FAILED_PREFIX = `the ended run's item was not settled: `

/** What {@link settleEndedRuns} needs of the run lifecycle's dependencies. */
export type SettleEndedDeps = Pick<EngineDeps, `sql` | `now` | `log` | `settle` | `designGate`>

/**
 * Settles each run that still claims a queue item {@link STOP_TIMEOUT_SEC} or more after it ended,
 * oldest first, from its stored answer. The wait keeps it from racing a `finish` that is still
 * settling. A run that fails is recorded on the run and logged, never thrown, and after
 * {@link SETTLE_TRIES} failures it is left to the lease.
 */
export async function settleEndedRuns(deps: SettleEndedDeps): Promise<void> {
  const { sql } = deps
  const endedBy = new Date(deps.now().getTime() - STOP_TIMEOUT_SEC * 1000)
  const due = await sql<{ id: string }[]>`
    SELECT r.id FROM runs r
    WHERE r.id IN (SELECT run_id FROM queue_items WHERE status = ${QueueStatus.Claimed})
      AND r.status <> ${RunStatus.Running} AND r.ended_at <= ${endedBy}
      AND (SELECT count(*) FROM run_events e
        WHERE e.run_id = r.id AND e.kind = ${RunEventKind.Error}
          AND starts_with(e.detail, ${FAILED_PREFIX})) < ${SETTLE_TRIES}
    ORDER BY r.ended_at, r.id`
  for (const { id } of due) {
    try {
      const run = (await getRun(sql, id))!
      // `finish` stores a refused design run as failed, though its answer says done.
      const refusal = run.status === RunStatus.Failed && answerStatus(run.result) === RunStatus.Done
        ? await deps.designGate({ ...run, status: RunStatus.Done })
        : null
      await deps.settle(run, refusal)
    } catch (error) {
      const detail = `${FAILED_PREFIX}${(error as Error).message}`.slice(0, 300)
      deps.log(`settle: run ${id}: ${detail}`)
      await addEvent(sql, id, RunEventKind.Error, detail, deps.now()).catch((error) =>
        deps.log(`settle: run ${id}: its failure was not recorded: ${(error as Error).message}`)
      )
      continue
    }
    await announceEngineChange(sql, 1).catch((error) =>
      deps.log(`settle: run ${id}: not announced: ${(error as Error).message}`)
    )
  }
}
