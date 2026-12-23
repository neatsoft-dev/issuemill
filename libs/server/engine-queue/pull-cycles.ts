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
import { blockedReason, isBlockedReason, QueueStatus } from "./queue.ts"
import {
  type Comment,
  declaredWaits,
  independentOf,
  type NamedPull,
  namesFile,
  pullHolds,
  textBlockers,
} from "./refs.ts"

/**
 * Sorts out the refs of `holds` (the answer of {@link pullHolds}): `released` do not hold `own`. A
 * pull request P is in a loop with `own` when an issue it closes is blocked by `own`, and `own`'s
 * texts declare no wait on P, as a blocker ({@link textBlockers}) or after waiting or base words
 * ({@link declaredWaits}). A P in a loop is released when the owner's texts call `own` independent
 * of it ({@link independentOf}), or when all its changed files are known and none is named
 * ({@link namesFile}); else it is in `unsure` and holds. Blockers are read last, each issue once; a
 * failed read leaves P holding, in neither, and sets `unread`.
 */
export async function cyclicPulls(
  github: Pick<GitHub, `openBlockedBy`>,
  own: string,
  view: { body: string; comments: readonly Comment[] },
  pulls: ReadonlyMap<string, NamedPull>,
  holds: readonly string[],
  canon: Canon,
): Promise<{ released: Set<string>; unsure: Set<string>; unread: boolean }> {
  const key = (ref: string) => canon(ref).toLowerCase()
  const declared = new Set(
    [
      ...textBlockers(view.body, view.comments, own),
      ...declaredWaits(view.body, view.comments, own),
    ]
      .map(key),
  )
  const independent = new Set(independentOf(view.body, view.comments, own).map(key))
  let unread = false
  const reads = new Map<string, Promise<boolean>>()
  const waitsOnOwn = (issue: string) => {
    const read = reads.get(issue) ?? github.openBlockedBy(issue).then(
      (blockers) => blockers.some((ref) => key(ref) === own.toLowerCase()),
      () => (unread = true, false),
    )
    reads.set(issue, read)
    return read
  }
  const released = new Set<string>()
  const unsure = new Set<string>()
  for (const ref of holds) {
    const pull = pulls.get(ref)
    if (!pull || declared.has(key(ref))) continue
    const apart = independent.has(key(ref)) ||
      (!!pull.files && !namesFile(view.body, view.comments, pull.files))
    for (const issue of pull.closes) {
      if (!await waitsOnOwn(canon(issue))) continue
      const found = apart ? released : unsure
      found.add(ref)
      break
    }
  }
  return { released, unsure, unread }
}

/**
 * Queues again each waiting row, by rank, that waits on nothing but pull requests
 * {@link cyclicPulls} releases. Only a row whose reason is the queue's own `blocked by` words for
 * its `waitsOn` counts ({@link isBlockedReason}): a run that ended `waiting` stored its summary,
 * and its wait stays. A ref is still open unless `states` says closed or `finished` holds it, and
 * every open one must be a pull request that still holds ({@link pullHolds}); with any other, the
 * row costs no `gh` call. A row that stays gets the reason {@link blockedReason} gives now, with
 * its hint when the changed files are all that keeps it. A failed read keeps the row and its
 * reason. Returns one line per queued item.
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
    if (!isBlockedReason(item.reason, item.waitsOn ?? [])) continue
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
    if (cyclic.released.size < open.length) {
      if (cyclic.unread) continue
      const kept = open.every((ref) => cyclic.released.has(ref) || cyclic.unsure.has(ref))
      const reason = blockedReason(item.waitsOn, kept ? [...cyclic.unsure] : [])
      if (item.reason !== reason) {
        item.reason = reason
        rows.changed.add(item.issue)
      }
      continue
    }
    item.status = QueueStatus.Queued
    item.reason = null
    item.waitsOn = []
    rows.changed.add(item.issue)
    lines.push(`queued ${item.issue} again: ${open.join(`, `)} closes an issue that waits on it`)
  }
  return lines
}
