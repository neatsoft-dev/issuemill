/**
 * Pull requests that must not hold an item naming them: each closes an issue GitHub says is blocked
 * by that item, so the pull request's issue waits on the item while the item waits on the pull
 * request, and neither ever starts (spy4x/issuemill#1925).
 *
 * @module
 */
import type { Canon } from "./aliases.ts"
import { type BlockerStates, type Finished, type Rows, waitingByRank } from "./build.ts"
import type { GitHub } from "./github.ts"
import { blockedReason, QueueStatus } from "./queue.ts"
import {
  type Comment,
  declaredWaits,
  type NamedPull,
  namesFile,
  pullHolds,
  textBlockers,
} from "./refs.ts"

/**
 * The refs of `holds` (the answer of {@link pullHolds}) that do not hold `own`. A pull request P is
 * one when an issue it closes is blocked by `own`, `own`'s texts declare no wait on P, as a blocker
 * ({@link textBlockers}) or after waiting or base words ({@link declaredWaits}), and none of P's
 * changed files, all known, is named in them, fenced code included ({@link namesFile}). Blockers are
 * read last, each issue once; a failed read leaves P holding.
 */
export async function cyclicPulls(
  github: Pick<GitHub, `openBlockedBy`>,
  own: string,
  view: { body: string; comments: readonly Comment[] },
  pulls: ReadonlyMap<string, NamedPull>,
  holds: readonly string[],
  canon: Canon,
): Promise<Set<string>> {
  const key = (ref: string) => canon(ref).toLowerCase()
  const declared = new Set(
    [
      ...textBlockers(view.body, view.comments, own),
      ...declaredWaits(view.body, view.comments, own),
    ]
      .map(key),
  )
  const reads = new Map<string, Promise<boolean>>()
  const waitsOnOwn = (issue: string) => {
    const read = reads.get(issue) ?? github.openBlockedBy(issue).then(
      (blockers) => blockers.some((ref) => key(ref) === own.toLowerCase()),
      () => false,
    )
    reads.set(issue, read)
    return read
  }
  const cyclic = new Set<string>()
  for (const ref of holds) {
    const pull = pulls.get(ref)
    if (!pull?.files || declared.has(key(ref))) continue
    if (namesFile(view.body, view.comments, pull.files)) continue
    for (const issue of pull.closes) {
      if (!await waitsOnOwn(canon(issue))) continue
      cyclic.add(ref)
      break
    }
  }
  return cyclic
}

/**
 * Queues again each waiting row, by rank, that waits on nothing but pull requests
 * {@link cyclicPulls} releases. Only a row whose reason is the queue's own `blocked by` words for
 * its `waitsOn` counts: a run that ended `waiting` stored its summary, and its wait stays. A ref is
 * still open unless `states` says closed or `finished` holds it, and every open one must be a pull
 * request that still holds ({@link pullHolds}); with any other, the row costs no `gh` call. A
 * failed read keeps the row. Returns one line per queued item.
 */
export async function requeueCycles(
  rows: Rows,
  github: Pick<GitHub, `viewIssue` | `namedPulls` | `openBlockedBy`>,
  states: BlockerStates | null,
  finished: Finished,
  canon: Canon,
  now: Date,
): Promise<string[]> {
  if (!states) return []
  const lines: string[] = []
  for (const item of waitingByRank(rows)) {
    if (item.reason !== blockedReason(item.waitsOn ?? [])) continue
    const open = (item.waitsOn ?? []).filter((ref) =>
      states.get(ref.toLowerCase())?.open !== false && !finished.has(ref.toLowerCase())
    )
    // Only a pull request's state has an `updatedAt`.
    if (open.length === 0 || !open.every((ref) => states.get(ref.toLowerCase())?.updatedAt)) {
      continue
    }
    const pulls = await github.namedPulls(open).catch(() => null)
    if (!pulls) continue
    const holds = pullHolds(pulls, item.issue, now, canon)
    if (!open.every((ref) => holds.includes(ref))) continue
    const view = await github.viewIssue(item.issue).catch(() => null)
    if (!view) continue
    const cyclic = await cyclicPulls(github, item.issue, view, pulls, open, canon)
    if (cyclic.size < open.length) continue
    item.status = QueueStatus.Queued
    item.reason = null
    item.waitsOn = []
    rows.changed.add(item.issue)
    lines.push(`queued ${item.issue} again: ${open.join(`, `)} closes an issue that waits on it`)
  }
  return lines
}
