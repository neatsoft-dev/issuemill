/**
 * A live project's old queue holds, carried into the new queue once (docs/engine-queue.md, "A live
 * project owns its queue"). The old engine is off, so its `waiting`, `blocked` and `done` rows never
 * change again; obeyed as they stand, they would hold their items forever. The first pass after a
 * project goes live copies each hold into `queue_items`, where the new queue's own wakes and
 * answers move it on, and from then on the tick reads no old hold of that project.
 *
 * @module
 */
import type postgres from "postgres"
import { newItem, type Rows } from "./build.ts"
import type { HeldItem, Inputs } from "./mirror.ts"
import { QueueStatus } from "./queue.ts"
import { projectOf } from "./refs.ts"
import { markHoldsCarried, saveItem, uncarriedProjects } from "./store.ts"

/** The new status of each old hold. */
const CARRIED: Record<string, QueueStatus> = {
  waiting: QueueStatus.Waiting,
  blocked: QueueStatus.Blocked,
  done: QueueStatus.Done,
}

/** The statuses of a row the new queue does not own yet: no run, wait or answer has moved it. */
const UNOWNED = [QueueStatus.Queued, QueueStatus.Dropped]

/** The reason a carried row records: the old status and the old reason. */
export const fromOldQueue = (held: Pick<HeldItem, `status` | `reason`>) =>
  `carried from the old queue, ${held.status}${held.reason ? `: ${held.reason}` : ``}`

/**
 * Puts each hold in `held` of a project in `projects` into `rows`, and answers the issues it
 * changed. A `waiting` hold becomes `waiting` with the old `waits_on` and, for this pass only, the
 * old row's last write as its stamp, so this pass's `requeueWaiting` reads it as the old one would.
 * The row is saved with the pass time, so a pass that stops before the walk loses the old stamp
 * (rare: a project goes live once). `blocked` and `done`
 * become their new statuses. Only a row the new queue does not own yet takes a hold: a queued or
 * dropped row that names no run, or none, which the hold creates from the old row's title, source
 * and rank, so a later plan cannot queue it as new. Any other row keeps its own state.
 */
export function carryHolds(
  rows: Rows,
  held: ReadonlyMap<string, HeldItem>,
  projects: ReadonlySet<string>,
): string[] {
  const carried: string[] = []
  for (const hold of held.values()) {
    const status = CARRIED[hold.status]
    if (status === undefined || !projects.has(projectOf(hold.issue))) continue
    let item = rows.items.get(hold.issue)
    if (item && (item.runId !== null || !UNOWNED.includes(item.status))) continue
    if (!item) {
      item = newItem(hold.issue, hold.title, hold.source, hold.rank)
      rows.items.set(hold.issue, item)
    }
    item.status = status
    item.reason = fromOldQueue(hold)
    item.waitsOn = status === QueueStatus.Waiting ? [...hold.waitsOn] : []
    if (status === QueueStatus.Waiting) item.updatedAt = hold.updatedAt
    carried.push(hold.issue)
  }
  return carried
}

/**
 * Carries the old holds of each live project no pass has carried yet ({@link carryHolds}), saves
 * the changed rows at once, so this pass's condition wakes read them, and records the projects as
 * carried. A second pass finds no such project and changes nothing. Answers one line per item.
 */
export async function carryOldHolds(
  tx: postgres.TransactionSql,
  rows: Rows,
  held: ReadonlyMap<string, HeldItem>,
  now: Date,
): Promise<string[]> {
  const projects = await uncarriedProjects(tx)
  if (projects.size === 0) return []
  const carried = carryHolds(rows, held, projects)
  for (const issue of carried) await saveItem(tx, rows.items.get(issue)!, now)
  await markHoldsCarried(tx, projects, now)
  return carried.map((issue) =>
    `carried ${issue} from the old queue: ${rows.items.get(issue)!.reason}`
  )
}

/**
 * `inputs` without the old queue's holds of the `live` projects: the new queue owns those items, so
 * neither the walk, the plan's settled issues nor `milestoneFirst` reads their old status.
 */
export function withoutLiveHolds(inputs: Inputs, live: ReadonlySet<string>): Inputs {
  const own = (issue: string) => !live.has(projectOf(issue))
  return {
    ...inputs,
    held: new Map([...inputs.held].filter(([issue]) => own(issue))),
    blockedOrDone: inputs.blockedOrDone.filter(own),
  }
}
