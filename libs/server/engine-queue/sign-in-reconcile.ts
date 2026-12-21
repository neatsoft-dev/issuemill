/**
 * Gives back the attempts that sign-in refusals spent before they ended `limited`
 * (spy4x/issuemill#1717): a Claude run that failed with a sign-in refusal as its events file's last
 * word and no answer of its own is set `limited`, and its queue item gets the attempt back.
 *
 * @module
 */
import type postgres from "postgres"
import { answerStatus } from "@server/engine-runs/final-status.ts"
import type { RunFilesPort } from "@server/engine-runs/files.ts"
import { readRunRefusal } from "@server/engine-runs/limit-refusal.ts"
import { runFiles, RunStatus } from "@server/engine-runs/run.ts"
import { QueueStatus } from "./queue.ts"
import { LIMITED_REASON } from "./settle.ts"

/** What a reconcile changed, or with `dryRun` would have changed. */
export interface ReconcileReport {
  dryRun: boolean
  /** The runs set `limited`. */
  runs: string[]
  items: {
    issue: string
    before: ItemState
    after: ItemState
  }[]
  /** The items of a refused run that stay as they are, and why. */
  skipped: { issue: string; why: string }[]
}

/** The fields of a queue item the reconcile may change. */
interface ItemState {
  status: number
  attempts: number
  lastRunStatus: number | null
}

/**
 * In one transaction: sets every failed Claude run that ended on a sign-in refusal with no answer
 * of its own (the judgment `finish` makes) to `limited`, and per queue item with n such runs:
 * a blocked item whose `failed: ` reason came from its last-ended run, one of them, is queued again
 * with no attempts; an item with 1 to n attempts in any other state but blocked or claimed gets
 * them back; a claimed item, one with more attempts than n (a genuine failure also counted) and
 * any other blocked item stay as they are. A second call finds no failed refused run. With
 * `dryRun` it only reports.
 */
export function reconcileSignInRefusals(
  sql: postgres.Sql,
  files: RunFilesPort,
  runsDir: string,
  now: Date,
  dryRun: boolean,
): Promise<ReconcileReport> {
  return sql.begin(async (tx) => {
    const candidates = await tx<
      { id: string; issue: string | null; result: Record<string, unknown> | null }[]
    >`
      SELECT id, issue, result FROM runs
      WHERE status = ${RunStatus.Failed} AND provider = 1 AND ended_at IS NOT NULL
      ORDER BY ended_at`
    const refused: { id: string; issue: string | null }[] = []
    for (const run of candidates) {
      if (answerStatus(run.result)) continue
      const events = runFiles(runsDir, run.id).events
      const size = await files.size(events)
      if (size === null) continue
      const refusal = await readRunRefusal(files, events, size)
      if (refusal?.signIn) refused.push(run)
    }
    const report: ReconcileReport = {
      dryRun,
      runs: refused.map((run) => run.id),
      items: [],
      skipped: [],
    }
    const spent = Map.groupBy(refused.filter((run) => run.issue), (run) => run.issue!)
    const ids = new Set(report.runs)
    const latest = new Map(
      (await tx<{ issue: string; id: string }[]>`
        SELECT DISTINCT ON (issue) issue, id FROM runs
        WHERE issue = ANY(${[...spent.keys()]}) AND ended_at IS NOT NULL
        ORDER BY issue, ended_at DESC, id DESC`).map((run) => [run.issue, run.id]),
    )
    const items = await tx<
      {
        issue: string
        status: number
        attempts: number
        reason: string | null
        last: number | null
      }[]
    >`SELECT issue, status, attempts, reason, last_run_status AS last FROM queue_items
      WHERE issue = ANY(${[...spent.keys()]}) FOR UPDATE`
    for (const found of items) {
      const n = spent.get(found.issue)!.length
      const before = { status: found.status, attempts: found.attempts, lastRunStatus: found.last }
      const skip = (why: string) => report.skipped.push({ issue: found.issue, why })
      if (found.status === QueueStatus.Claimed) {
        skip(`claimed`)
        continue
      }
      if (found.attempts === 0) {
        skip(`no attempts`)
        continue
      }
      if (found.attempts > n) {
        skip(`a genuine failure also counted`)
        continue
      }
      const lastRefused = ids.has(latest.get(found.issue) ?? ``)
      const after = { ...before, attempts: 0 }
      let reason = found.reason
      if (found.status === QueueStatus.Blocked) {
        if (!found.reason?.startsWith(`failed: `) || !lastRefused) {
          skip(`blocked for another reason`)
          continue
        }
        after.status = QueueStatus.Queued
        reason = LIMITED_REASON
        after.lastRunStatus = RunStatus.Limited
      } else if (found.last === RunStatus.Failed && lastRefused) {
        after.lastRunStatus = RunStatus.Limited
      }
      report.items.push({ issue: found.issue, before, after })
      if (!dryRun) {
        await tx`UPDATE queue_items SET status = ${after.status}, attempts = 0, reason = ${reason},
          last_run_status = ${after.lastRunStatus}, updated_at = ${now}
          WHERE issue = ${found.issue}`
      }
    }
    if (!dryRun && report.runs.length) {
      await tx`UPDATE runs SET status = ${RunStatus.Limited} WHERE id = ANY(${report.runs})`
    }
    return report
  })
}
