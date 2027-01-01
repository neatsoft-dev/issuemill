/**
 * Whether the owner changed a waiting row's issue after the row's last write. Anyone's comment moves
 * an issue's `updatedAt`, so that time alone never ends a wait.
 *
 * @module
 */
import type { Canon } from "./aliases.ts"
import type { GitHub, OwnerChangeTimes } from "./github.ts"
import type { QueueItem } from "./queue.ts"
import { ISSUE_REF } from "./refs.ts"
import { CLAIM_READ_MS } from "./stale.ts"
import { blockersOf } from "./waits.ts"

/** A removal returns the remaining holds, including any newly declared blockers. */
export type OwnerChange = `edited` | `commented` | string[] | null

type Waiting = Pick<QueueItem, `issue` | `updatedAt` | `waitsOn` | `reason`>
export type OwnerChanged = (row: Waiting) => Promise<OwnerChange>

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
const cursors = new WeakMap<GitHub[`ownerChanges`], { queue: string; held: string }>()

/**
 * Check edits on changed issues. GitHub can remove a dependency without moving the timestamp,
 * so rotate through one dependency wait per pass in each queue, even after a failed read.
 * The cursor uses issue names so changing ranks and disappearing rows cannot reset the walk.
 */
export function ownerChanged(
  github: GitHub,
  updated: ReadonlyMap<string, number>,
  now: Date,
  onUnread: (line: string) => void,
  waiting: Iterable<Waiting>,
  canon: Canon,
  lane: `queue` | `held`,
): OwnerChanged {
  const memory = changeReads.get(github.ownerChanges) ?? new Map<string, ChangeRead>()
  changeReads.set(github.ownerChanges, memory)
  const cursor = cursors.get(github.ownerChanges) ?? { queue: ``, held: `` }
  let first = ``
  let next = ``
  for (const { issue, updatedAt, waitsOn } of waiting) {
    if (
      !updatedAt || !Number.isFinite(updated.get(issue)) || !waitsOn.some((r) => ISSUE_REF.test(r))
    ) {
      continue
    }
    if (!first || issue < first) first = issue
    if (issue > cursor[lane] && (!next || issue < next)) next = issue
  }
  const probe = next || first
  cursor[lane] = probe
  cursors.set(github.ownerChanges, cursor)
  return async (row) => {
    const { issue, updatedAt: written } = row
    const at = updated.get(issue)
    // An unreadable `updatedAt` is NaN, which is never later: the row is not counted as changed.
    if (at === undefined || written === null) return null
    const updatedSince = at > written.getTime()
    if (!updatedSince && issue !== probe) return null
    const after = (time: string | null) => time !== null && Date.parse(time) > written.getTime()
    let read = memory.get(issue)
    // A re-add and another removal can both leave updatedAt unchanged.
    if (
      read?.updatedAt !== at || now.getTime() - read.readAt >= CLAIM_READ_MS ||
      (issue === probe && read.times.removed.some((r) => r.owner && after(r.at)))
    ) {
      try {
        read = { updatedAt: at, readAt: now.getTime(), times: await github.ownerChanges(issue) }
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        onUnread(`owner changes of ${issue} not read: ${why.slice(0, 300)}`)
        return null
      }
      memory.set(issue, read)
    }
    if (updatedSince && after(read.times.edited)) return `edited`
    if (updatedSince && after(read.times.commented)) return `commented`
    if (issue !== probe || !read.times.removed.length) return null
    const key = (ref: string) => canon(ref).toLowerCase()
    const latest = new Map<string, { at: number; owner: boolean }>()
    for (const removal of read.times.removed) {
      if (!after(removal.at)) continue
      const ref = key(removal.ref)
      const at = Date.parse(removal.at)
      const previous = latest.get(ref)
      // An unknown actor or outsider wins a tie: the order cannot be proved.
      if (!previous || at > previous.at || (at === previous.at && !removal.owner)) {
        latest.set(ref, { at, owner: removal.owner })
      }
    }
    const removed = (ref: string) => latest.get(key(ref))?.owner
    if (!row.waitsOn.some(removed)) return null
    const view = await github.viewIssue(issue).catch(() => null)
    const named = view ? await blockersOf(github, row, view, canon) : { failed: `issue unread` }
    if (`failed` in named) {
      onUnread(`blockers of ${issue} not read: ${named.failed}`)
      return null
    }
    const current = new Map(named.refs.map((ref) => [key(ref), ref]))
    const kept = row.waitsOn.filter((ref) => !removed(ref) || current.has(key(ref)))
    if (kept.length === row.waitsOn.length) return null
    for (const ref of kept) current.delete(key(ref))
    return [...kept, ...current.values()]
  }
}
