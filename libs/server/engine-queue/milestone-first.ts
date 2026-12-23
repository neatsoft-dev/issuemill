/**
 * The tick's order of tooling work behind its project's milestone: the old engine's
 * `milestoneFirst` (`src/agent-run.ts`), which held it instead. Pure: no I/O.
 *
 * @module
 */
import type { Inputs } from "./mirror.ts"
import { finishesMerge, type QueueItem, QueueStatus } from "./queue.ts"

/** The sources of tooling work, which goes behind its project's milestone. */
const TOOLING = [`p1-tooling`, `tooling`]

/** The statuses of a milestone item whose waits are still needed. */
const OPEN = [QueueStatus.Queued, QueueStatus.Claimed, QueueStatus.Waiting, QueueStatus.Blocked]

/**
 * `queued` (the queued items by rank) in the order a pass tries them: each `p1-tooling` and
 * `tooling` item ranked before its project's last queued `milestone:` item goes right after it, so
 * the milestone takes the free lead slots first and tooling fills what is left. Everything else
 * keeps its place. A tooling item also keeps its place when its work is half done (it has a
 * handoff, finishes a merge, or `mergeRun` says so) or when the project's open milestone work needs
 * it first, through any chain of `waitsOn` across `items` (all rows).
 */
export function milestoneFirst(
  queued: readonly QueueItem[],
  items: Iterable<QueueItem>,
  inputs: Pick<Inputs, `handoffs` | `mergeAfter` | `mergeStopped`>,
  mergeRun: (issue: string) => boolean,
): QueueItem[] {
  const rows = [...items]
  const waits = new Map(rows.map((row) => [row.issue, row.waitsOn]))
  const isMilestone = (item: QueueItem) => item.source.startsWith(`milestone:`)
  const last = new Map(queued.filter(isMilestone).map((item) => [item.project, item]))
  const neededBy = (project: string) => {
    const needed = new Set<string>()
    const work = rows.filter((row) =>
      row.project === project && isMilestone(row) && OPEN.includes(row.status)
    ).flatMap((row) => row.waitsOn)
    while (work.length > 0) {
      const ref = work.pop()!
      if (needed.has(ref)) continue
      needed.add(ref)
      work.push(...(waits.get(ref) ?? []))
    }
    return needed
  }
  const needed = new Map([...last.keys()].map((project) => [project, neededBy(project)]))
  const movable = (item: QueueItem) =>
    TOOLING.includes(item.source) && item.handoff === null && !inputs.handoffs.has(item.issue) &&
    !finishesMerge(inputs, item.issue) && !mergeRun(item.issue) &&
    !needed.get(item.project)!.has(item.issue)
  // The tooling items each project holds back until its last milestone item is out.
  const later = new Map([...last.keys()].map((project) => [project, [] as QueueItem[]]))
  const out: QueueItem[] = []
  for (const item of queued) {
    const behind = later.get(item.project)
    if (behind && movable(item)) behind.push(item)
    else out.push(item)
    if (behind && last.get(item.project) === item) {
      out.push(...behind)
      later.delete(item.project)
    }
  }
  return out
}
