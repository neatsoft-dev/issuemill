/**
 * A live project's old queue holds, carried into the new queue once (docs/engine-queue.md, "A live
 * project owns its queue"). The old engine is off, so its `waiting`, `blocked` and `done` rows never
 * change again; obeyed as they stand, they would hold their items forever. The first pass after a
 * project goes live copies each hold into `queue_items`, where the new queue's own wakes and
 * answers move it on, and from then on the tick reads nothing of that project's old queue
 * ({@link withoutLiveOldQueue}).
 *
 * @module
 */
import type postgres from "postgres"
import { newItem, type Rows } from "./build.ts"
import type { HeldItem, Inputs } from "./mirror.ts"
import { type QueueItem, QueueStatus } from "./queue.ts"
import { shadowMains } from "./red-main.ts"
import { projectOf } from "./refs.ts"
import { markHoldsCarried, saveUnlessChanged, uncarriedProjects } from "./store.ts"

/** The new status of each old hold. */
const CARRIED: Record<string, QueueStatus> = {
  waiting: QueueStatus.Waiting,
  blocked: QueueStatus.Blocked,
  done: QueueStatus.Done,
}

/** The statuses of a row the new queue may not own yet. */
const UNOWNED = [QueueStatus.Queued, QueueStatus.Dropped]

/**
 * Whether the new queue moved `item` by itself, so a carried hold must not overwrite it: its status
 * is not {@link UNOWNED}, it names a run, it holds a handoff, merges or failed attempts (a run's
 * answer, or the gate sweep's adoption of a gate-passed PR), or it is queued with a reason, which
 * only the new queue gives a queued row: a wake's note, a settled watch, or a run's end such as
 * `stopped`.
 */
export const ownedByNewQueue = (item: QueueItem) =>
  !UNOWNED.includes(item.status) || item.runId !== null || item.handoff !== null ||
  item.merges !== null || item.attempts > 0 ||
  (item.status === QueueStatus.Queued && item.reason !== null)

/** How a carried row's reason starts, so the daily report can tell it from the new queue's work. */
export const CARRIED_PREFIX = `carried from the old queue, `

/** The reason a carried row records: the old status and the old reason. */
export const fromOldQueue = (held: Pick<HeldItem, `status` | `reason`>) =>
  `${CARRIED_PREFIX}${held.status}${held.reason ? `: ${held.reason}` : ``}`

/**
 * Puts each hold in `held` of a project in `projects` into `rows`, and answers the issues it
 * changed. A `waiting` hold becomes `waiting` with the old `waits_on` and, for this pass only, the
 * old row's last write as its stamp, so this pass's `requeueWaiting` reads it as the old one would.
 * The row is saved with the pass time ({@link saveCarried}), so a pass that stops before the walk
 * loses the old stamp
 * (rare: a project goes live once). `blocked` and `done`
 * become their new statuses. Only a row the new queue does not own yet takes a hold: a queued or
 * dropped row nothing of the new queue moved ({@link ownedByNewQueue}), or none, which the hold
 * creates from the old row's title, source and rank, so a later plan cannot queue it as new. Any
 * other row keeps its own state.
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
    if (item && ownedByNewQueue(item)) continue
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

/** One hold {@link carryOldHolds} put on an item. */
export interface CarriedHold {
  /** The pass's own item. */
  item: QueueItem
  /** The item as carried, with the `updatedAt` the pass read (`null` for a row the hold made). */
  row: QueueItem
}

/** What {@link carryOldHolds} leaves for the save step. */
export interface Carry {
  holds: CarriedHold[]
  /** The live projects no pass has carried yet, each with its row's `updated_at`. */
  projects: ReadonlyMap<string, Date>
}

/**
 * Carries the old holds of each live project no pass has carried yet ({@link carryHolds}) into
 * `rows` alone, so the rest of the pass decides on them, and answers what {@link saveCarried}
 * writes.
 */
export async function carryOldHolds(
  tx: postgres.TransactionSql,
  rows: Rows,
  held: ReadonlyMap<string, HeldItem>,
): Promise<Carry> {
  const projects = await uncarriedProjects(tx)
  if (projects.size === 0) return { holds: [], projects }
  // Read before the carry, which gives a waiting item the old row's time.
  const read = new Map([...rows.items.values()].map((item) => [item.issue, item.updatedAt]))
  const holds = carryHolds(rows, held, new Set(projects.keys())).map((issue) => {
    const item = rows.items.get(issue)!
    return {
      item,
      row: { ...item, waitsOn: [...item.waitsOn], updatedAt: read.get(issue) ?? null },
    }
  })
  return { holds, projects }
}

/** The line of a pass that carried `row`. */
export const carriedLine = (row: QueueItem) =>
  `carried ${row.issue} from the old queue: ${row.reason}`

/**
 * The pass's save of `carry`, as of `now`: each carried row, while it is the version the pass read
 * ({@link saveUnlessChanged}), with one line, and then the projects as carried. A project with a
 * row another writer changed first is not recorded, so the next pass carries it again: it skips each
 * row the new queue owns by then ({@link ownedByNewQueue}) and carries the others once more, those
 * this pass saved included. A project whose `queue_projects` row changed during the pass is left the
 * same way. Answers the holds refused.
 */
export async function saveCarried(
  tx: postgres.TransactionSql,
  carry: Carry,
  now: Date,
): Promise<{ lines: string[]; refused: CarriedHold[] }> {
  const lines: string[] = []
  const refused: CarriedHold[] = []
  for (const hold of carry.holds) {
    const { row } = hold
    if (await saveUnlessChanged(tx, row, now)) {
      lines.push(carriedLine(row))
    } else refused.push(hold)
  }
  const failed = new Set(refused.map(({ row }) => row.project))
  const carried = new Map([...carry.projects].filter(([project]) => !failed.has(project)))
  await markHoldsCarried(tx, carried, now)
  return { lines, refused }
}

/**
 * The fields of {@link Inputs} that are no old-queue state: settings, runs, and `handoffs`. A
 * handoff is text an old lead left for the next run, not a hold, and {@link carryHolds} does not
 * carry it, so a live project still reads it rather than lose that work.
 */
const NOT_OLD_QUEUE = [
  `paused`,
  `ceiling`,
  `focus`,
  `focusToday`,
  `limits`,
  `orders`,
  `planInputs`,
  `running`,
  `parked`,
  `idleHolds`,
  `stops`,
  `accounts`,
  `repoAccounts`,
  `accountHolds`,
  `groupHolds`,
  `endedRuns`,
  `loadLimits`,
  `finishing`,
  `handoffs`,
  `ranking`,
] as const satisfies readonly (keyof Inputs)[]

/** The fields of {@link Inputs} the old queue's rows, releases and red mains fill. */
type OldQueueField = Exclude<keyof Inputs, typeof NOT_OLD_QUEUE[number]>

/** Whether `ref` (`owner/repo#n`) belongs to a project in shadow mode. */
const shadow = (live: ReadonlySet<string>) => (ref: string) => !live.has(projectOf(ref))
const issues = (refs: string[], live: ReadonlySet<string>) => refs.filter(shadow(live))
const rowsOf = <T extends { issue: string }>(list: T[], live: ReadonlySet<string>) =>
  list.filter((row) => shadow(live)(row.issue))

/**
 * How each old-queue field drops a live project's entries. Every field of {@link Inputs} is either
 * here or in {@link NOT_OLD_QUEUE}, so the type check fails until a new field is classified.
 */
const DROP_LIVE: {
  [K in OldQueueField]: (value: Inputs[K], live: ReadonlySet<string>) => Inputs[K]
} = {
  claimed: issues,
  taken: issues,
  merging: issues,
  releasing: issues,
  watching: issues,
  waitingMerges: issues,
  blockedOrDone: issues,
  mergeAfter: issues,
  mergeStopped: issues,
  held: (held, live) => new Map([...held].filter(([issue]) => shadow(live)(issue))),
  pendingMerges: rowsOf,
  releases: rowsOf,
  releaseChain: rowsOf,
  redMains: shadowMains,
}

/** Every old-queue field of {@link Inputs}, which a live project never reads. */
export const OLD_QUEUE_FIELDS = Object.keys(DROP_LIVE) as OldQueueField[]

/**
 * `inputs` without anything of the old queue for the `live` projects: their old rows' holds,
 * claims, merges, watches, merge flags and releases, and the red mains of their repositories. The
 * old engine is off, so those never change again; the new queue owns the items, the dispatcher a
 * live repository's red main (`live-red-main.ts`). The handoffs stay ({@link NOT_OLD_QUEUE}).
 */
export function withoutLiveOldQueue(inputs: Inputs, live: ReadonlySet<string>): Inputs {
  const own: Record<string, unknown> = { ...inputs }
  for (const field of OLD_QUEUE_FIELDS) {
    const drop = DROP_LIVE[field] as (value: unknown, live: ReadonlySet<string>) => unknown
    own[field] = drop(inputs[field], live)
  }
  return own as unknown as Inputs
}
