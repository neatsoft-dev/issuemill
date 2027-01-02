/**
 * The queue, built from the plan and GitHub: the old engine's `requeueWaiting`, `replan` (when
 * `replanReason` in `plan.ts` gives a reason), `queueBlockers` and `syncExclusive`
 * (`src/agent-queue.ts`, every tick), on the queue rows in memory. The tick writes the rows it
 * changed in its save step.
 *
 * @module
 */
import { pooledMap } from "@std/async"
import { asIs, type Canon } from "./aliases.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { isOwnRef } from "@server/engine-settings/install.ts"
import { type BlockerState, type GitHub, type Issue, ISSUES_MAX, READ_POOL } from "./github.ts"
import { finishesStuckMerge } from "./landed.ts"
import { type OwnerChanged, ownerChanged } from "./owner-change.ts"
import { OWNER_LABELS } from "./owner-held.ts"
import { type Candidate, hasLabel, isCandidate, type RepoIssues } from "./plan.ts"
import {
  blockedReason,
  finishesMerge,
  isUnblock,
  keptOutsidePlan,
  type MergeRuns,
  type QueueItem,
  QueueStatus,
  UNBLOCK,
} from "./queue.ts"
import {
  isPipelineHold,
  ISSUE_REF,
  JSR_REF,
  jsrReason,
  NOT_BEFORE_REF,
  projectOf,
  replacedBy,
  repoOf,
  startDateArrived,
  startDateReason,
} from "./refs.ts"
import { staleClaims } from "./stale.ts"

export { READ_POOL }

/** The queue rows by issue, and the issues whose rows changed. */
export interface Rows {
  items: Map<string, QueueItem>
  changed: Set<string>
  /**
   * The issues `queueBlockers` or `applyWakes` queued again from dropped. Each row is saved as
   * queued, so only this says its stored handoff goes, also when this same pass dropped it.
   */
  handoffGone: Set<string>
}

/** A new queued row. */
export function newItem(issue: string, title: string, source: string, rank: number): QueueItem {
  return {
    id: uuidV7(),
    issue,
    project: projectOf(issue),
    title,
    source,
    rank,
    status: QueueStatus.Queued,
    reason: null,
    waitsOn: [],
    exclusive: false,
    updatedAt: null,
    handoff: null,
    attempts: 0,
    merges: null,
    runId: null,
  }
}

/** The statuses a plan never moves: a run has the item, or the item's work has ended. */
const PLAN_KEEPS = [
  QueueStatus.Waiting,
  QueueStatus.Claimed,
  QueueStatus.Blocked,
  QueueStatus.Done,
]

/** Each issue's GitHub `updatedAt` in milliseconds, by `owner/repo#n`, from the lists just read. */
export function updatedTimes(lists: readonly RepoIssues[]): Map<string, number> {
  return new Map(
    lists.flatMap(({ repo, issues }) =>
      issues.map((issue) => [`${repo}#${issue.number}`, Date.parse(issue.updatedAt)] as const)
    ),
  )
}

/**
 * Why the issues a waiting row waits on queue it again, or `null`. It gets only the row's issue
 * refs (no start date, JSR version or pipelines hold), at least one.
 */
export type IssuesReason = (refs: string[]) => string | null | Promise<string | null>

/**
 * The old engine's rule ({@link requeueReason}): an issue `gh issue view` shows as not open, asked
 * one at a time until one is (a `gh` error counts as open).
 */
export const anyIssueClosed = (github: Pick<GitHub, `isOpen`>): IssuesReason => async (refs) => {
  for (const ref of refs) if (!await github.isOpen(ref)) return `an issue it waits on is closed`
  return null
}

const EVERY_CLOSED = `every issue it waits on is closed`

/** The queue's own rule: every issue the row waits on is closed in `states`; one it lacks is open. */
export const allIssuesClosed = (states: BlockerStates | null): IssuesReason => (refs) =>
  refs.every((ref) => states?.get(ref.toLowerCase())?.open === false) ? EVERY_CLOSED : null

/** Maximum replacement hops followed from one closed blocker (`A -> B -> ...`). */
const REPLACEMENT_MAX = 5

/** Per-pass cache of `viewIssue` replacement lookups, keyed by lower-cased canonical ref. */
export type ReplacementCache = Map<string, string | null | undefined>

/** Result of following closed-as-replaced issue blockers for one item. */
export interface ResolvedReplacements {
  /** Resolved blocker refs in order, deduplicated (skipping `issue` itself). */
  refs: string[]
  /** Any newly discovered replacement states read from GitHub. */
  states: Map<string, BlockerState>
  /** Whether any ref in `refs` changed from the input list. */
  changed: boolean
  /** First blocker ref whose replacement or state could not be read from GitHub. */
  unread?: string
  /** Newly discovered replacement refs (canonicalized). */
  added: string[]
}

/**
 * Follows closed issue blockers replaced/superseded by another issue (via owner comments,
 * {@link replacedBy}), caching `viewIssue` lookups in `cache` for the pass. Never inspects open
 * blockers, pull requests, or non-issue holds. Fails closed on any `viewIssue` or `blockerStates`
 * error by returning `unread`.
 */
export async function resolveReplacements(
  github: Pick<GitHub, `viewIssue` | `blockerStates`>,
  issue: string,
  refs: readonly string[],
  knownStates: BlockerStates | null,
  canon: Canon,
  cache: ReplacementCache,
): Promise<ResolvedReplacements> {
  const selfKey = canon(issue).toLowerCase()
  const states = new Map<string, BlockerState>()
  const added: string[] = []
  const out: string[] = []
  const seenOut = new Set<string>()
  let changed = false
  let unread: string | undefined

  const stateOf = (ref: string) =>
    states.get(ref.toLowerCase()) ??
      states.get(canon(ref).toLowerCase()) ??
      knownStates?.get(ref.toLowerCase()) ??
      knownStates?.get(canon(ref).toLowerCase())

  const lookup = async (ref: string): Promise<string | null | undefined> => {
    const key = canon(ref).toLowerCase()
    if (cache.has(key)) return cache.get(key)
    const view = await github.viewIssue(ref).catch(() => null)
    if (!view) {
      cache.set(key, undefined)
      return undefined
    }
    const found = replacedBy(view.comments, ref)
    const next = found ? canon(found) : null
    cache.set(key, next)
    return next
  }

  for (const ref of refs) {
    if (!ISSUE_REF.test(ref)) {
      const k = ref.toLowerCase()
      if (!seenOut.has(k)) {
        seenOut.add(k)
        out.push(ref)
      }
      continue
    }
    const startState = stateOf(ref)
    if (!startState || startState.open !== false || startState.updatedAt !== undefined) {
      const k = canon(ref).toLowerCase()
      if (!seenOut.has(k)) {
        seenOut.add(k)
        out.push(ref)
      }
      continue
    }
    let current = ref
    const visited = new Set<string>([selfKey, canon(ref).toLowerCase()])
    for (let hop = 0; hop < REPLACEMENT_MAX; hop++) {
      const next = await lookup(current)
      if (next === undefined) {
        unread ??= current
        break
      }
      if (next === null) break
      const nextKey = next.toLowerCase()
      if (visited.has(nextKey)) break
      visited.add(nextKey)
      let nextState = stateOf(next)
      if (!nextState) {
        const read = await github.blockerStates([next]).catch(() => null)
        nextState = read?.get(nextKey)
        if (!nextState) {
          unread ??= next
          break
        }
        states.set(nextKey, nextState)
      }
      current = next
      added.push(next)
      if (nextState.open !== false || nextState.updatedAt !== undefined) break
    }
    if (current !== ref) changed = true
    const outKey = canon(current).toLowerCase()
    if (current !== ref && outKey === selfKey) continue
    if (!seenOut.has(outKey)) {
      seenOut.add(outKey)
      out.push(current)
    } else {
      changed = true
    }
  }
  return { refs: out, states, changed, unread, added }
}

/**
 * A removal returns the remaining holds if they still block the row. Otherwise the reason to queue the row
 * again, or `null`: `changed` ({@link ownerChanged}) says the
 * owner changed its issue after the row's own last write (a comment alone does not count while a
 * JSR version it waits on is not in `published`), or, once its issue waits are met,
 * in the order of its `waitsOn`,
 * its start date has arrived at `now` while every JSR version it waits on is in `published`, or a
 * JSR version it waits on is in `published` (with the version that met it); else, when it
 * waits on issues and on no version that is not out, what `issues` says of them ({@link anyIssueClosed} for the old engine's queue,
 * {@link allIssuesClosed} for this one). GitHub is never asked about a start date, a JSR version or
 * a pipelines hold: a met hold wakes its row through the condition wakes (`wakes.ts`). A row whose
 * issues are open but do not move is `releaseWaiting`'s (`waits.ts`).
 */
export async function requeueReason(
  issues: IssuesReason,
  row: Pick<QueueItem, `issue` | `updatedAt` | `waitsOn` | `reason`>,
  changed: OwnerChanged,
  published: ReadonlyMap<string, string>,
  now: Date,
): Promise<string | string[] | null> {
  const change = await changed(row)
  const remaining = Array.isArray(change) ? change : null
  if (remaining?.length === 0) return `the owner removed its blockers`
  const waitsOn = remaining ?? row.waitsOn
  const versionsOut = waitsOn.some((ref) => JSR_REF.test(ref) && !published.has(ref))
  if (change === `edited` || (change === `commented` && !versionsOut)) return `its issue changed`
  const refs = issueRefs(waitsOn)
  if (
    (remaining && (versionsOut || remaining.some(isPipelineHold))) ||
    ((remaining || refs.length) &&
      waitsOn.some((ref) => NOT_BEFORE_REF.test(ref) && !startDateArrived(ref, now)))
  ) return remaining
  // The shorter list survives the removal pass. Check its issue holds on later passes too.
  const closed = refs.length && !versionsOut ? await issues(refs) : null
  if (refs.length && !closed) return remaining
  for (const ref of waitsOn) {
    if (NOT_BEFORE_REF.test(ref)) {
      if (!versionsOut && startDateArrived(ref, now)) return startDateReason(ref)
    } else if (JSR_REF.test(ref)) {
      const found = published.get(ref)
      if (found) return jsrReason(ref, found)
    }
  }
  return closed ?? remaining
}

/** The entries of `waitsOn` that name an issue: no start date, JSR version or pipelines hold. */
const issueRefs = (waitsOn: readonly string[]) =>
  waitsOn.filter((ref) => !NOT_BEFORE_REF.test(ref) && !JSR_REF.test(ref) && !isPipelineHold(ref))

/** The most blockers {@link refreshBlockers} asks GitHub about in one call. */
export const BLOCKER_STATES_MAX = 100

/** Blocker states by lower-cased `owner/repo#n`, as {@link GitHub.blockerStates} answers them. */
export type BlockerStates = ReadonlyMap<string, BlockerState>

/**
 * The state of every issue a waiting item of `rows` waits on, then of each of `related` (the other
 * issues of recorded `related` links), every one each tick, read from GitHub one call after another
 * in chunks of {@link BLOCKER_STATES_MAX}, the blockers first by the items' rank. A chunk whose read
 * fails adds one line and leaves its refs out, which then count as open and keep what was recorded.
 * `null` when every chunk failed, so nothing is recorded or queued again on it.
 */
export async function refreshBlockers(
  rows: Rows,
  github: Pick<GitHub, `blockerStates`>,
  related: readonly string[] = [],
): Promise<{ states: BlockerStates | null; lines: string[] }> {
  const refs = new Map<string, string>()
  for (const item of waitingByRank(rows)) {
    for (const ref of issueRefs(item.waitsOn)) refs.set(ref.toLowerCase(), ref)
  }
  for (const ref of related) if (!refs.has(ref.toLowerCase())) refs.set(ref.toLowerCase(), ref)
  return await readStates([...refs.values()], github)
}

/** What GitHub says of `asked` now, in chunks, as {@link refreshBlockers} describes. */
export async function readStates(
  asked: readonly string[],
  github: Pick<GitHub, `blockerStates`>,
): Promise<{ states: BlockerStates | null; lines: string[] }> {
  const states = new Map<string, BlockerState>()
  const lines: string[] = []
  // At least one call, so no blockers answers the empty states GitHub gives, as before chunks.
  const chunks = Math.max(1, Math.ceil(asked.length / BLOCKER_STATES_MAX))
  for (let at = 0; at < chunks * BLOCKER_STATES_MAX; at += BLOCKER_STATES_MAX) {
    try {
      const chunk = await github.blockerStates(asked.slice(at, at + BLOCKER_STATES_MAX))
      for (const [ref, state] of chunk) states.set(ref, state)
    } catch (error) {
      lines.push(`could not refresh blocker states: ${(error as Error).message.slice(0, 300)}`)
    }
  }
  return { states: lines.length === chunks ? null : states, lines }
}

/** The issues and pull requests the waiting rows wait on that `states` does not hold. */
export const unreadWaits = (rows: Rows, states: BlockerStates) => [
  ...new Set(
    waitingByRank(rows).flatMap((item) => issueRefs(item.waitsOn))
      .filter((ref) => !states.has(ref.toLowerCase())),
  ),
]

/** The waiting rows of `rows`, lowest rank first. */
export const waitingByRank = (rows: Rows) =>
  [...rows.items.values()].filter((item) => item.status === QueueStatus.Waiting)
    .sort((a, b) => a.rank - b.rank || a.issue.localeCompare(b.issue))

/**
 * Drops each waiting or blocked item whose own issue is closed, with its `waitsOn` and handoff: its
 * repository is in `lists` (the open issues just read) and the issue is not. A blocked row of a
 * closed issue kept asking the owner on Now. Nothing else retires such a row:
 * a new plan drops only queued rows, and only an open issue's change queues a waiting one again, so
 * a closed issue's row would stay waiting for good. A list of {@link ISSUES_MAX} issues may be cut
 * short and proves nothing,
 * and an item with merges a parked run stored stays, as in {@link replan}. An issue moved to
 * another repository is missing from the old one's list too, so each item the list leaves out is
 * read once more by its reference, which GitHub redirects: closed or gone drops it, open keeps it
 * where it is, and a failed read keeps it for the next tick. Returns one line per item, by rank.
 */
export async function dropClosedWaiting(
  rows: Rows,
  github: Pick<GitHub, `issueState`>,
  lists: readonly RepoIssues[],
): Promise<string[]> {
  const open = new Map(
    lists.filter(({ issues }) => issues.length < ISSUES_MAX).map(({ repo, issues }) =>
      [repo.toLowerCase(), new Set(issues.map((issue) => issue.number))] as const
    ),
  )
  const lines: string[] = []
  const stuck = [...rows.items.values()].filter((item) =>
    item.status === QueueStatus.Waiting || item.status === QueueStatus.Blocked
  ).sort((a, b) => a.rank - b.rank || a.issue.localeCompare(b.issue))
  for (const item of stuck) {
    const at = item.issue.lastIndexOf(`#`)
    const numbers = open.get(item.issue.slice(0, at).toLowerCase())
    if (!numbers || numbers.has(Number(item.issue.slice(at + 1))) || item.merges !== null) continue
    let state
    try {
      state = await github.issueState(item.issue)
    } catch (error) {
      lines.push(`could not read ${item.issue}: ${(error as Error).message.slice(0, 300)}`)
      continue
    }
    if (state === `open`) {
      lines.push(`kept ${item.issue}: its issue is open elsewhere (moved)`)
      continue
    }
    item.status = QueueStatus.Dropped
    item.reason = `closed`
    item.waitsOn = []
    item.handoff = null
    rows.changed.add(item.issue)
    lines.push(`dropped ${item.issue}: its issue is closed`)
  }
  return lines
}

/**
 * Queues a waiting item again, its reason and `waitsOn` cleared, when {@link requeueReason} gives a
 * reason from `states` (this tick's {@link refreshBlockers}, through {@link allIssuesClosed}),
 * `lists` (the open issues just read), `published` (the JSR versions that count as published) and
 * `now`. `github` says who changed an issue updated since its row's write. A row of a `focus`
 * repository whose blockers are all closed stays: `releaseWaiting` (`waits.ts`) first reads what
 * else blocks it.
 * Returns one line per item, by rank, and one per failed read of an issue's changes.
 */
export async function requeueWaiting(
  rows: Rows,
  states: BlockerStates | null,
  lists: readonly RepoIssues[],
  published: ReadonlyMap<string, string>,
  now: Date,
  github: GitHub,
  focus: readonly string[] = [],
  canon: Canon = asIs,
): Promise<string[]> {
  const lines: string[] = []
  const waiting = waitingByRank(rows)
  const changed = ownerChanged(
    github,
    updatedTimes(lists),
    now,
    (line) => lines.push(line),
    waiting,
    canon,
    `queue`,
  )
  const cache: ReplacementCache = new Map()
  const knownStates = new Map(states ?? [])
  for (const item of waiting) {
    // Focus items go through releaseWaiting even when the remaining issues are closed.
    const isFocus = focus.includes(repoOf(item.issue))
    const closed: IssuesReason = isFocus ? () => null : async (refs) => {
      if (!allIssuesClosed(knownStates)(refs)) return null
      const resolved = await resolveReplacements(
        github,
        item.issue,
        refs,
        knownStates,
        canon,
        cache,
      )
      for (const [key, state] of resolved.states) knownStates.set(key, state)
      if (resolved.changed) {
        const holds = item.waitsOn.filter((ref) => !ISSUE_REF.test(ref))
        item.waitsOn = [...resolved.refs, ...holds]
        rows.changed.add(item.issue)
      }
      if (resolved.unread) return null
      return allIssuesClosed(knownStates)(resolved.refs)
    }
    const why = await requeueReason(closed, item, changed, published, now)
    if (Array.isArray(why)) {
      item.waitsOn = why
      rows.changed.add(item.issue)
      continue
    }
    if (!why) continue
    item.status = QueueStatus.Queued
    item.reason = null
    item.waitsOn = []
    rows.changed.add(item.issue)
    lines.push(`queued ${item.issue} again: ${why}`)
  }
  return lines
}

/**
 * Whether the list of `ref`'s repository in `lists` came back full ({@link ISSUES_MAX}), so it may
 * be cut short, and does not hold `ref`'s number: its absence then proves nothing.
 */
function missedByFullList(lists: readonly RepoIssues[], ref: string): boolean {
  const repo = repoOf(ref).toLowerCase()
  const number = Number(ref.slice(ref.lastIndexOf(`#`) + 1))
  return lists.some((list) =>
    list.issues.length >= ISSUES_MAX && list.repo.toLowerCase() === repo &&
    !list.issues.some((issue) => issue.number === number)
  )
}

/** Sources retired from the backlog plan (`spy4x/issuemill#3440`). */
const RETIRED_BACKLOG = new Set([`backlog:p4-low`, `backlog:p5-someday`])

/** Whether `item` is protected from being dropped as unplanned by {@link replan}. */
function keptWhenUnplanned(
  item: QueueItem,
  merges: MergeRuns,
  releasing: readonly string[],
  watching: ReadonlySet<string>,
  lists: readonly RepoIssues[],
): boolean {
  return keptOutsidePlan(item.source) || merges.mergeAfter.includes(item.issue) ||
    item.merges !== null || finishesStuckMerge(item) ||
    releasing.includes(item.issue) || watching.has(item.issue) ||
    missedByFullList(lists, item.issue)
}

/**
 * Whether `items` holds a queued row from a retired low-priority backlog source that
 * {@link replan} would drop now. Uses the exact same protection predicate as {@link replan}, so
 * kept rows (such as open PRs) do not trigger repeated replans.
 */
export function hasRetiredBacklog(
  items: Iterable<QueueItem>,
  merges: MergeRuns,
  releasing: readonly string[] = [],
  watching: ReadonlySet<string> = new Set(),
  lists: readonly RepoIssues[] = [],
): boolean {
  for (const item of items) {
    if (
      item.status === QueueStatus.Queued &&
      RETIRED_BACKLOG.has(item.source) &&
      !keptWhenUnplanned(item, merges, releasing, watching, lists)
    ) return true
  }
  return false
}

/**
 * Puts `plan` in the queue, ranked from 1 in its order. A new issue is queued. A queued or dropped
 * one is queued with its new rank, title and source (a dropped one loses its reason), except that
 * an unblock or unfinished item ({@link keptOutsidePlan}) that is not dropped keeps rank 0 and its
 * source. A waiting item keeps its status
 * and only gets the new title, and its stamp: {@link requeueWaiting} queues it again. A claimed,
 * blocked or done item keeps its status the same way. A queued item that finishes a merge
 * ({@link MergeRuns}) keeps its reason and `waitsOn`, and one at rank 0 keeps the `waitsOn` its
 * parked run named, so {@link queueBlockers} still walks it. A queued item the plan
 * no longer holds is dropped as `no longer a candidate` and loses its handoff, unless it is an
 * unblock or unfinished item, has `merge_after`, holds merges a parked run stored, was queued
 * because they cannot merge on green or one was closed unmerged with steps left
 * ({@link finishesStuckMerge}), is in `releasing` (a release the tick cuts) or in `watching` (a
 * pipeline watch not cleared yet, which a drop would lose with its follow-up steps);
 * `merge_stopped` alone does not keep it, as in the old `replan`. An item a full list of `lists`
 * (the open issues just read) does not hold ({@link missedByFullList}) is not dropped either.
 */
export function replan(
  rows: Rows,
  plan: readonly Candidate[],
  merges: MergeRuns,
  releasing: readonly string[] = [],
  watching: ReadonlySet<string> = new Set(),
  lists: readonly RepoIssues[] = [],
): void {
  const { items, changed } = rows
  for (const [index, candidate] of plan.entries()) {
    changed.add(candidate.issue)
    const item = items.get(candidate.issue)
    if (!item) {
      items.set(
        candidate.issue,
        newItem(candidate.issue, candidate.title, candidate.source, index + 1),
      )
      continue
    }
    item.title = candidate.title
    if (PLAN_KEEPS.includes(item.status)) continue
    const parked = item.status === QueueStatus.Queued && item.rank === 0
    const keep = keptOutsidePlan(item.source) && item.status !== QueueStatus.Dropped
    if (!keep) {
      item.rank = item.rank === 0 && item.status === QueueStatus.Queued ? 0 : index + 1
      item.source = candidate.source
    }
    if (item.status === QueueStatus.Queued && finishesMerge(merges, item.issue)) continue
    if (item.status === QueueStatus.Dropped) item.reason = null
    item.status = QueueStatus.Queued
    if (!parked) item.waitsOn = []
  }
  const planned = new Set(plan.map((candidate) => candidate.issue))
  for (const item of items.values()) {
    if (
      item.status !== QueueStatus.Queued || planned.has(item.issue) ||
      keptWhenUnplanned(item, merges, releasing, watching, lists)
    ) continue
    item.status = QueueStatus.Dropped
    item.reason = `no longer a candidate`
    item.waitsOn = []
    item.handoff = null
    changed.add(item.issue)
  }
}

/**
 * Puts each item of `plan` that {@link replan} left queued in `waiting` while GitHub's "blocked by"
 * list shows an open issue, whatever its project's room, as the old engine's replan does: its
 * `waitsOn` holds those issues under their registered names (`canon`), sorted, and its reason says
 * so. Incomplete batch answers are retried individually, {@link READ_POOL} at a time.
 * An item whose list `gh` cannot read
 * stays queued; a waiting one is not read, nor is one that finishes a merge ({@link MergeRuns}),
 * a PR that cannot merge on green or one closed unmerged with steps left
 * ({@link finishesStuckMerge}): all finish built work.
 * "Needs first" text stays with the tick's own check.
 * Returns one line per item put in `waiting`, in plan order.
 */
export async function waitOnBlockers(
  rows: Rows,
  github: GitHub,
  plan: readonly Candidate[],
  merges: MergeRuns,
  canon: Canon = asIs,
): Promise<string[]> {
  const queued = plan.map((candidate) => rows.items.get(candidate.issue))
    .filter((item): item is QueueItem =>
      item?.status === QueueStatus.Queued && !finishesMerge(merges, item.issue) &&
      !finishesStuckMerge(item)
    )
  const lists = new Map<string, string[]>()
  const batchSize = 50
  for (let at = 0; at < queued.length; at += batchSize) {
    const refs = queued.slice(at, at + batchSize).map((item) => item.issue)
    if (refs.length === 1) break
    const batch = await github.blockerLists(refs).catch(() => null)
    if (!batch) continue
    for (const [ref, list] of batch) if (Array.isArray(list)) lists.set(ref, list)
  }
  const missing = queued.filter((item) => !lists.has(item.issue))
  await Array.fromAsync(pooledMap(READ_POOL, missing, async ({ issue }) => {
    const list = await github.openBlockedBy(issue).catch(() => null)
    if (list) lists.set(issue, list)
  }))
  const lines: string[] = []
  for (const item of queued) {
    const blockers = lists.get(item.issue)
    if (!blockers?.length) continue
    item.status = QueueStatus.Waiting
    item.waitsOn = [...new Set(blockers.map(canon))].sort()
    item.reason = blockedReason(item.waitsOn)
    rows.changed.add(item.issue)
    lines.push(`${item.issue} waits: ${item.reason}`)
  }
  return lines
}

/** The rows {@link queueBlockers} never queues: a run has them, or their work has ended. */
const BLOCKERS_LEFT = [QueueStatus.Claimed, QueueStatus.Blocked, QueueStatus.Done]

/**
 * The open issue `ref` when it may be queued because other work waits on it, at any priority and on
 * a stale `in-progress` claim too, else `null`. A failed read throws.
 */
export async function queueable(
  github: GitHub,
  ref: string,
  now: Date,
): Promise<Issue | null> {
  const issue = await github.viewIssue(ref)
  if (issue.state !== `OPEN`) return null
  const stale = hasLabel(issue, `in-progress`) &&
    (await staleClaims(github, repoOf(ref), [issue], now)).length > 0
  return isCandidate(issue, stale, true) ? issue : null
}

/** Whether `state` alone says the queue may never hold its issue: closed, a PR or the owner's. */
const neverQueued = (state: BlockerState) =>
  !state.open || state.updatedAt !== undefined ||
  !!state.labels?.some((label) => OWNER_LABELS.includes(label))

/**
 * Queues what waiting work in a focus repository (`focus`, `owner/repo`) waits on and nothing else
 * would start, so no issue waits on one the queue does not hold. `needsConsumer` holds canonical
 * lower-case refs of `needs-consumer` proposals, which do not seed blocker promotion themselves
 * (including when released from `unblock:*`), though a real waiting root still walks through them.
 * Walks each waiting item's
 * `waitsOn`, each ref under its registered name (`canon`), and on through what those blockers wait
 * on. Held rows contribute their stored waits without being queued or changed.
 * A blocker of a project not in `registered` is not walked or queued, since no run can start
 * for it: a queued unblock row it already has is dropped (`no longer a candidate`), so the pass
 * stops skipping it every tick. Each open `<owner>/` issue found that may be queued
 * ({@link queueable}, at `now`) becomes an item with source `unblock:<root>` and rank 0, ahead of
 * its project's ordinary work and outside its lead limit. A queued or dropped row becomes one,
 * a dropped one without its handoff; a waiting row is walked through, as is a queued row with a
 * `waitsOn`, which a parked run left. Left alone are an unblock row; a claimed, blocked or done
 * row; a row of the root item's own repository that is not dropped, unless `staleRefs` (this
 * pass's stale claims) holds it; and an unfinished row that is not dropped, which so stays inside
 * its project's lead limit: as an unblock row its release would make it `backlog` work the next
 * replan drops. `states`, this pass's reads, spare the read of an issue that cannot be queued. A
 * blocker `gh` cannot read is passed over until the next tick and added to `unread`, lower-case, so
 * what waits on it keeps waiting. An unblock item no walk
 * reaches is released to `backlog` work ranked behind the queue, unless it is claimed or done, and
 * what it waits on is walked then.
 * Returns one line per change.
 */
export async function queueBlockers(
  rows: Rows,
  github: GitHub,
  focus: readonly string[],
  registered: ReadonlySet<string>,
  now: Date,
  canon: Canon = asIs,
  staleRefs: ReadonlySet<string> = new Set(),
  states: BlockerStates | null = null,
  unread: Set<string> = new Set(),
  heldBack: ReadonlyMap<string, QueueItem> = new Map(),
  needsConsumer: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const { items, changed } = rows
  const isNeedsConsumer = (ref: string) => needsConsumer.has(canon(ref).toLowerCase())
  const waits = (item: QueueItem) =>
    item.status === QueueStatus.Waiting ||
    (item.status === QueueStatus.Queued && item.waitsOn.length > 0)
  const work = [...items.values(), ...heldBack.values()]
    .filter((item) =>
      waits(item) && !isUnblock(item.source) && !isNeedsConsumer(item.issue) &&
      focus.includes(repoOf(item.issue))
    )
    .sort((a, b) => a.rank - b.rank || a.issue.localeCompare(b.issue))
    .map((item) => ({ root: item.issue, waitsOn: item.waitsOn }))
  const seen = new Set(work.map(({ root }) => root))
  const lines: string[] = []
  const walk = async () => {
    while (work.length > 0) {
      const { root, waitsOn } = work.shift()!
      for (const ref of waitsOn.map(canon)) {
        if (!ISSUE_REF.test(ref) || !isOwnRef(ref) || seen.has(ref)) continue
        const held = heldBack.get(ref)
        if (!held && !registered.has(projectOf(ref))) continue
        seen.add(ref)
        const row = held ?? items.get(ref)
        if (row && waits(row)) work.push({ root, waitsOn: row.waitsOn })
        if (held || row?.status === QueueStatus.Waiting) continue
        const dropped = !row || row.status === QueueStatus.Dropped
        if (!dropped && repoOf(ref) === repoOf(root) && !staleRefs.has(ref)) continue
        if (row && BLOCKERS_LEFT.includes(row.status)) continue
        if (row && row.status !== QueueStatus.Dropped && keptOutsidePlan(row.source)) continue
        const state = states?.get(ref.toLowerCase())
        if (state && neverQueued(state)) continue
        const issue = await queueable(github, ref, now).catch(() => undefined)
        if (issue === undefined) unread.add(ref.toLowerCase())
        if (!issue) continue
        const source = `${UNBLOCK}${root}`
        if (row) {
          if (row.status === QueueStatus.Dropped) {
            row.handoff = null
            rows.handoffGone.add(ref)
          }
          Object.assign(row, { title: issue.title, source, rank: 0, status: QueueStatus.Queued })
          row.reason = null
        } else {
          items.set(ref, newItem(ref, issue.title, source, 0))
        }
        changed.add(ref)
        lines.push(`queued ${ref} first: ${root} waits on it`)
      }
    }
  }
  await walk()
  const last = Math.max(0, ...[...items.values()].map((item) => item.rank))
  let next = last
  for (const item of items.values()) {
    if (!isUnblock(item.source) || seen.has(item.issue)) continue
    if (item.status === QueueStatus.Claimed || item.status === QueueStatus.Done) continue
    const root = item.source.slice(UNBLOCK.length)
    if (item.status === QueueStatus.Queued && !registered.has(item.project)) {
      Object.assign(item, {
        status: QueueStatus.Dropped,
        reason: `no longer a candidate`,
        waitsOn: [],
        handoff: null,
      })
      changed.add(item.issue)
      lines.push(`dropped ${item.issue}: its project ${item.project} is not registered`)
      continue
    }
    item.source = `backlog`
    item.rank = ++next
    changed.add(item.issue)
    lines.push(`released ${item.issue}: ${root} no longer waits on it`)
    seen.add(item.issue)
    // It waits for itself now, so what it waits on has to move too.
    if (waits(item) && !isNeedsConsumer(item.issue) && focus.includes(repoOf(item.issue))) {
      work.push({ root: item.issue, waitsOn: item.waitsOn })
    }
  }
  await walk()
  return lines
}

/**
 * Mirrors the `exclusive` label onto the queue from the open issues just read: an item whose issue
 * is open with the label is exclusive, every other item of a repository in `lists` is not. Items of
 * other repositories, and items a full list does not hold ({@link missedByFullList}), keep theirs.
 */
export function syncExclusive(rows: Rows, lists: readonly RepoIssues[]): void {
  for (const { repo, issues } of lists) {
    const labelled = new Set(
      issues.filter((issue: Issue) => hasLabel(issue, `exclusive`)).map((issue) =>
        `${repo}#${issue.number}`
      ),
    )
    for (const item of rows.items.values()) {
      if (repoOf(item.issue) !== repo) continue
      const exclusive = labelled.has(item.issue)
      if (item.exclusive === exclusive || missedByFullList(lists, item.issue)) continue
      item.exclusive = exclusive
      rows.changed.add(item.issue)
    }
  }
}
