/**
 * What belongs to the focus (`focusRepos`, `inFocus` and `focusBlockers` in `src/agent-run.ts`): the
 * tick walks the focus's queue items first, and between the load limits starts only those. Pure.
 *
 * @module
 */
import { isUnblock, type QueueItem, QueueStatus, UNBLOCK } from "./queue.ts"
import { repoOf } from "./refs.ts"

/** The focus repositories: the first of `focus`, the planned ones by position, and `today`'s. */
export const focusRepos = (focus: readonly string[], today: readonly string[]): Set<string> =>
  new Set([...focus.slice(0, 1), ...today])

/**
 * Whether `item` belongs to the focus: its issue is in a focus repository, it was queued to unblock
 * an issue that is, or the focus waits on it (`blockers`, from {@link focusBlockers}).
 */
export function inFocus(
  item: Pick<QueueItem, `issue` | `source`>,
  repos: ReadonlySet<string>,
  blockers: ReadonlySet<string> = new Set(),
): boolean {
  return repos.has(repoOf(item.issue)) || blockers.has(item.issue) ||
    (isUnblock(item.source) && repos.has(repoOf(item.source.slice(UNBLOCK.length))))
}

/**
 * The issues the focus waits on, directly or through other rows of `rows`. An unblock row keeps the
 * root that queued it first, so its `source` alone misses a blocker the focus shares with another
 * project. Only queued and waiting rows count: another status can keep an old `waitsOn`.
 */
export function focusBlockers(
  rows: readonly QueueItem[],
  repos: ReadonlySet<string>,
): Set<string> {
  const waiting = rows.filter((row) =>
    row.status === QueueStatus.Waiting || row.status === QueueStatus.Queued
  )
  const waitsOn = new Map(waiting.map((row) => [row.issue, row.waitsOn]))
  const work = waiting.filter((row) => inFocus(row, repos)).flatMap((row) => row.waitsOn)
  const blockers = new Set<string>()
  while (work.length > 0) {
    const ref = work.pop()!
    if (blockers.has(ref)) continue
    blockers.add(ref)
    work.push(...waitsOn.get(ref) ?? [])
  }
  return blockers
}
