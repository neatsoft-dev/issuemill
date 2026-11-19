/**
 * The tick's hold on tooling work while its project's milestone has work: the old engine's
 * `milestoneFirst` (`src/agent-run.ts`). Pure: no I/O.
 *
 * @module
 */
import type { Inputs } from "./mirror.ts"
import { finishesMerge, type QueueItem, QueueStatus } from "./queue.ts"
import { ISSUE_REF, JSR_REF } from "./refs.ts"

/** The sources of tooling work, which waits behind its project's milestone. */
const TOOLING = [`p1-tooling`, `tooling`]

/** Whether a waiting milestone item's `waitsOn` entry holds tooling: an issue or a JSR version. */
const holdsTooling = (ref: string) => ISSUE_REF.test(ref) || JSR_REF.test(ref)

/**
 * The milestone item `item` waits behind, or `null`: the first, by rank, of its project's
 * `milestone:` items that is queued, claimed (its row is claimed, it is in `inputs.taken`, the old
 * queue's `claimed` status, or a running run works on it), or waiting on another issue or a JSR
 * version. A queued item the old queue holds as `blocked` or `done` does not hold: the tick skips
 * it, so it never starts. For a live project the tick passes nothing of the old queue
 * (`withoutLiveOldQueue`, `carry-over.ts`), so this reads the new queue only, where the old holds
 * were carried once. Only `p1-tooling` and `tooling` items are held. A milestone item waiting on
 * the owner (nothing in `waitsOn`), on a date or only on pipelines does not hold: the answer, the
 * date or the green pipelines may take days. What the
 * milestone needs first, through any chain of `waitsOn`, is never held, or neither would ever
 * start. An item with a handoff or one that finishes a merge is never held: its work is half done.
 */
export function milestoneFirst(
  item: QueueItem,
  items: Iterable<QueueItem>,
  inputs: Pick<
    Inputs,
    `taken` | `running` | `handoffs` | `mergeAfter` | `mergeStopped` | `blockedOrDone`
  >,
): string | null {
  if (!TOOLING.includes(item.source)) return null
  if (item.handoff !== null || inputs.handoffs.has(item.issue)) return null
  if (finishesMerge(inputs, item.issue)) return null
  const all = [...items].sort((a, b) => a.rank - b.rank || a.issue.localeCompare(b.issue))
  const claimed = new Set([...inputs.taken, ...inputs.running.map((run) => run.issue)])
  // The tick skips a queued row the old queue holds as blocked or done, so it holds nothing either.
  const settled = new Set(inputs.blockedOrDone)
  const milestones = all.filter((other) =>
    other.source.startsWith(`milestone:`) && other.project === item.project &&
    ((other.status === QueueStatus.Queued && !settled.has(other.issue)) ||
      other.status === QueueStatus.Claimed ||
      claimed.has(other.issue) ||
      (other.status === QueueStatus.Waiting && other.waitsOn.some(holdsTooling)))
  )
  const waits = new Map(all.map((other) => [other.issue, other.waitsOn]))
  const needed = new Set<string>()
  const work = milestones.flatMap((other) => other.waitsOn)
  while (work.length > 0) {
    const ref = work.pop()!
    if (needed.has(ref)) continue
    needed.add(ref)
    work.push(...(waits.get(ref) ?? []))
  }
  if (needed.has(item.issue)) return null
  return milestones[0]?.issue ?? null
}

/** The reason a held tooling item records. */
export const toolingWaits = (milestone: string) => `tooling waits while ${milestone} is open`
