/**
 * Whether the owner changed a waiting row's issue after the row's last write. Anyone's comment moves
 * an issue's `updatedAt`, so that time alone never ends a wait.
 *
 * @module
 */
import type { GitHub, OwnerChangeTimes } from "./github.ts"
import type { QueueItem } from "./queue.ts"
import { CLAIM_READ_MS } from "./stale.ts"

/** The owner's change after a row's write: of the issue itself, only a comment, or none. */
export type OwnerChange = `edited` | `commented` | null

export type OwnerChanged = (
  row: Pick<QueueItem, `issue` | `updatedAt`>,
) => Promise<OwnerChange>

/** What GitHub answered about one issue, while its `updatedAt` stayed the same. */
interface ChangeRead {
  updatedAt: number
  readAt: number
  times: OwnerChangeTimes
}

/**
 * The reads of each `gh` client, by issue, keyed by its `ownerChanges` function for the reason
 * `claimReads` in `stale.ts` is keyed by `claimActivity`. It keeps the times, not the answer: the
 * row's own write moves.
 */
const changeReads = new WeakMap<GitHub[`ownerChanges`], Map<string, ChangeRead>>()

/**
 * The {@link OwnerChanged} of one pass at `now`. GitHub is asked only about a row whose issue's
 * `updatedAt` in `updated` is later than the row's write, and its answer is reused for
 * {@link CLAIM_READ_MS} while that time stays the same. A failed read answers `null`, is not kept,
 * and gives `onUnread` one line.
 */
export function ownerChanged(
  github: Pick<GitHub, `ownerChanges`>,
  updated: ReadonlyMap<string, number>,
  now: Date,
  onUnread: (line: string) => void,
): OwnerChanged {
  const memory = changeReads.get(github.ownerChanges) ?? new Map<string, ChangeRead>()
  changeReads.set(github.ownerChanges, memory)
  return async ({ issue, updatedAt: written }) => {
    const at = updated.get(issue)
    // An unreadable `updatedAt` is NaN, which is never later: the row is not counted as changed.
    if (at === undefined || written === null || !(at > written.getTime())) return null
    let read = memory.get(issue)
    if (read?.updatedAt !== at || now.getTime() - read.readAt >= CLAIM_READ_MS) {
      try {
        read = { updatedAt: at, readAt: now.getTime(), times: await github.ownerChanges(issue) }
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        onUnread(`owner changes of ${issue} not read: ${why.slice(0, 300)}`)
        return null
      }
      memory.set(issue, read)
    }
    const after = (time: string | null) => time !== null && Date.parse(time) > written.getTime()
    if (after(read.times.edited)) return `edited`
    return after(read.times.commented) ? `commented` : null
  }
}
