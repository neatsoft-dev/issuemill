/**
 * Pull requests that must not hold an item naming them. One closes an issue GitHub says is blocked
 * by that item, so each would wait on the other and neither ever starts (spy4x/issuemill#1925). Or
 * the item is a `p1-tooling` fix, which only a declared wait or a run now working holds
 * (spy4x/issuemill#2078).
 *
 * @module
 */
import type { Canon } from "./aliases.ts"
import { type BlockerStates, type Finished, type Rows, waitingByRank } from "./build.ts"
import type { GitHub, Issue } from "./github.ts"
import type { RunningRun } from "./mirror.ts"
import { hasLabel } from "./plan.ts"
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
 * pull request P that `own`'s texts declare a wait on, as a blocker ({@link textBlockers}) or with
 * waiting or base words ({@link declaredWaits}), always holds. When `own` carries `p1-tooling`, any
 * other P is released, and in `idle` too, unless a run of `runs` works on P or on an issue it
 * closes. Else P is in a loop with `own` when an issue it closes is blocked by `own`. A P in a loop
 * is released when the owner's texts call `own` independent of it ({@link independentOf}), or when
 * all its changed files are known and none is named ({@link namesFile}); else it is in `unsure` and
 * holds. Blockers are read last, each issue once; a failed read leaves P holding, in neither, and
 * sets `unread`.
 */
export async function cyclicPulls(
  github: Pick<GitHub, `openBlockedBy`>,
  own: string,
  view: { body: string; comments: readonly Comment[] } & Pick<Issue, `labels`>,
  pulls: ReadonlyMap<string, NamedPull>,
  holds: readonly string[],
  canon: Canon,
  runs: readonly Pick<RunningRun, `issue`>[],
): Promise<{ released: Set<string>; idle: Set<string>; unsure: Set<string>; unread: boolean }> {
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
  const tooling = hasLabel(view, `p1-tooling`)
  const worked = new Set(runs.flatMap((run) => run.issue ? [key(run.issue)] : []))
  const released = new Set<string>()
  const idle = new Set<string>()
  const unsure = new Set<string>()
  for (const ref of holds) {
    const pull = pulls.get(ref)
    if (!pull || declared.has(key(ref))) continue
    if (tooling && ![ref, ...pull.closes].some((at) => worked.has(key(at)))) {
      released.add(ref)
      idle.add(ref)
      continue
    }
    const apart = independent.has(key(ref)) ||
      (!!pull.files && !namesFile(view.body, view.comments, pull.files))
    for (const issue of pull.closes) {
      if (!await waitsOnOwn(canon(issue))) continue
      const found = apart ? released : unsure
      found.add(ref)
      break
    }
  }
  return { released, idle, unsure, unread }
}

/**
 * Queues again each waiting row, by rank, that waits on nothing but pull requests
 * {@link cyclicPulls} releases. Only a row whose reason is the queue's own `blocked by` words for
 * its `waitsOn` counts ({@link isBlockedReason}): a run that ended `waiting` stored its summary,
 * and its wait stays. A ref is still open unless `states` says closed or `finished` holds it, and
 * every open one must be a pull request that still holds ({@link pullHolds}); with any other, the
 * row costs no `gh` call. A row that stays gets the reason {@link blockedReason} gives now, with
 * its hint when the changed files are all that keeps it. A failed read keeps the row and its
 * reason. `runs` are the running runs. Returns one line per queued item, naming the pull requests
 * no run works on when a `p1-tooling` row had any.
 */
export async function requeueCycles(
  rows: Rows,
  github: Pick<GitHub, `viewIssue` | `namedPulls` | `openBlockedBy`>,
  states: BlockerStates | null,
  finished: Finished,
  canon: Canon,
  now: Date,
  runs: readonly Pick<RunningRun, `issue`>[],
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
    const cyclic = await cyclicPulls(github, item.issue, view, pulls, open, canon, runs)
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
    const why = cyclic.idle.size > 0
      ? `no run is working on ${[...cyclic.idle].join(`, `)}`
      : `${open.join(`, `)} closes an issue that waits on it`
    lines.push(`queued ${item.issue} again: ${why}`)
  }
  return lines
}
