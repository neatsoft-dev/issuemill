/**
 * The shadow queue's rows and the tick's decisions (`2026_12_16_0007_engine_queue.sql`).
 *
 * @module
 */

/** Where a queue item stands. */
export enum QueueStatus {
  /** The tick may start it, in rank order. */
  Queued = 1,
  /** It waits on the issues in `waitsOn`; requeueing it arrives with spy4x/ringmaster#174. */
  Waiting = 2,
  /** It is no candidate any more; a later plan may queue it again. */
  Dropped = 3,
}

/** What one tick decided, for the whole pass or for one item. */
export enum DecisionKind {
  /** The old engine would start a lead run on the item now. */
  WouldStart = 1,
  /** The item stays queued: no room, or `gh` could not read it. */
  Skipped = 2,
  /** The item waits on the issues in `waitsOn`. */
  Waiting = 3,
  /** The item left the queue. */
  Dropped = 4,
  /** The pass ended, or the item's project starts nothing yet. */
  Stopped = 5,
}

/** The source prefix of an item queued because a waiting item waits on it. */
export const UNBLOCK = `unblock:`

/** Whether an item with `source` was queued to unblock another one. */
export const isUnblock = (source: string) => source.startsWith(UNBLOCK)

/** The reason a waiting item records: `blocked by a, b`. */
export const blockedReason = (refs: readonly string[]) => `blocked by ${refs.join(`, `)}`

/** One queue row. */
export interface QueueItem {
  id: string
  /** `owner/repo#n`. */
  issue: string
  /** The repository name: `spy4x/seed#3` → `seed`. */
  project: string
  title: string
  source: string
  /** Lower goes first; 0 is an unblock item. */
  rank: number
  status: QueueStatus
  reason: string | null
  waitsOn: string[]
  exclusive: boolean
}

/** One decision row. */
export interface Decision {
  kind: DecisionKind
  reason: string
  project: string | null
  issue: string | null
  rank: number | null
  waitsOn: string[]
}
