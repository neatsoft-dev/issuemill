/**
 * The dispatcher's milestone pushes (docs/engine-queue.md, "Milestone pushes"), ported from the
 * old engine's `pushStuckMilestones` and `milestoneNews` in `src/agent-run.ts`: after each pass,
 * one urgent push per focus milestone stuck on a blocker the queue cannot take, one urgent push per
 * wait cycle among the waiting rows, and one good push when a focus milestone has no open issue
 * left. Only live projects count: the old engine still sends the milestone ones for the projects in
 * shadow mode. A mark in `tick_push_marks` is written only once its push was sent, so a failed
 * push is tried again next pass. Fails open: an error is one line and never stops the pass or the
 * other pushes.
 *
 * @module
 */
import type postgres from "postgres"
import { type Pusher, PushKind } from "@server/engine-pushes/+lib.ts"
import type { Milestone } from "./github.ts"
import type { FocusState } from "./plan.ts"
import { type QueueItem, QueueStatus, waitCycle } from "./queue.ts"
import { JSR_REF, NOT_BEFORE_REF, PIPELINES_REF, repoOf } from "./refs.ts"
import { liveProjects } from "./store.ts"
import { type PushMarks, sqlMarks } from "./trouble-pushes.ts"

/** What starts every line this step logs. */
const LOG = `milestone-push:`
/** The mark of a stuck milestone's push for one blocker; it never repeats once sent. */
export const stuckKey = (repo: string, milestone: string, blocker: string) =>
  `stuck_pushed:${repo}:${milestone}:${blocker}`
/** The mark of a done milestone's push; an open issue in the milestone clears it. */
export const doneKey = (repo: string, milestone: string) => `milestone_done:${repo}:${milestone}`

/** What the milestone pushes need. */
export interface MilestoneDeps {
  marks: PushMarks
  /** The projects off shadow mode. */
  live(): Promise<ReadonlySet<string>>
  push: Pusher
  now(): Date
  log(text: string): void
}

/** A focus milestone held still by a blocker the queue cannot take: {@link stuckMilestones}. */
export interface StuckMilestone {
  repo: string
  milestone: string
  /** The issue at the end of the `waitsOn` chain, `owner/repo#n`. */
  blocker: string
  /** Why the queue cannot take the blocker. */
  why: string
  /** The milestone's issues whose chain ends at the blocker. */
  waiters: string[]
}

/**
 * The statuses a chain end moves from: queued or claimed is taken, blocked already asked the
 * owner, and done queues its waiters again.
 */
const TAKEABLE = new Set([
  QueueStatus.Queued,
  QueueStatus.Claimed,
  QueueStatus.Blocked,
  QueueStatus.Done,
])

/** The repository name of `owner/repo`, the project the queue names: `spy4x/seed` → `seed`. */
const projectOf = (repo: string) => repo.split(`/`)[1]

/** Whether `ref` is a wait that wakes its row by itself: a JSR version, a date or pipelines. */
const wakesItself = (ref: string) =>
  JSR_REF.test(ref) || NOT_BEFORE_REF.test(ref) || PIPELINES_REF.test(ref)

/**
 * The open milestones of the live focus repositories that cannot move: every open issue read in the
 * milestone waits in the queue, and every end of their `waitsOn` chains (walked through waiting
 * rows, each ref once) has no row in a {@link TAKEABLE} status. One entry per such end. A JSR
 * version, a start date and a pipelines hold are no ends: each wakes its waiter. Its `why` is the
 * row's status and reason, else `not in the queue`. The old engine named a blocker's skip reason
 * from `queueBlockers`' lines first; the new `queueBlockers` writes no such line, so none is used.
 */
export function stuckMilestones(
  focus: readonly FocusState[],
  items: readonly QueueItem[],
  live: ReadonlySet<string>,
): StuckMilestone[] {
  const rows = new Map(items.map((item) => [item.issue, item]))
  const stuck: StuckMilestone[] = []
  for (const { repo, issues, milestones } of focus) {
    if (!live.has(projectOf(repo))) continue
    for (const { title } of milestones) {
      const roots = issues.filter((issue) => issue.milestone?.title === title)
        .map((issue) => `${repo}#${issue.number}`)
      if (roots.some((ref) => rows.get(ref)?.status !== QueueStatus.Waiting)) continue
      const ends = new Map<string, string[]>()
      for (const root of roots) {
        const seen = new Set([root])
        const work = [...rows.get(root)!.waitsOn]
        while (work.length > 0) {
          const ref = work.shift()!
          if (seen.has(ref) || wakesItself(ref)) continue
          seen.add(ref)
          const row = rows.get(ref)
          if (row?.status === QueueStatus.Waiting) work.push(...row.waitsOn)
          else ends.set(ref, [...ends.get(ref) ?? [], root])
        }
      }
      const takeable = (ref: string) => {
        const row = rows.get(ref)
        return row !== undefined && TAKEABLE.has(row.status)
      }
      if ([...ends.keys()].some(takeable)) continue
      for (const [blocker, waiters] of ends) {
        const row = rows.get(blocker)
        const why = row
          ? [QueueStatus[row.status].toLowerCase(), row.reason].filter(Boolean).join(`: `)
          : `not in the queue`
        stuck.push({ repo, milestone: title, blocker, why, waiters })
      }
    }
  }
  return stuck
}

/** One urgent push for a stuck milestone's blocker, unless it went out before. */
async function pushStuck(deps: MilestoneDeps, entry: StuckMilestone): Promise<void> {
  const { repo, milestone, blocker, why, waiters } = entry
  const key = stuckKey(repo, milestone, blocker)
  if (await deps.marks.get(key)) return
  const outcome = await deps.push({
    kind: PushKind.Urgent,
    title: `${projectOf(repo)}: milestone "${milestone}" stuck on ${blocker}`,
    body: [
      `Every open issue of the milestone waits, and the chain ends at ${blocker}.`,
      `The queue cannot take it: ${why}`,
      `Waiting on it: ${waiters.join(`, `)}`,
    ].join(`\n`),
  }, null)
  deps.log(`${LOG} ${repo} "${milestone}" stuck on ${blocker}: ${outcome.detail}`)
  if (outcome.sent) await deps.marks.set(key, deps.now().toISOString())
}

/**
 * The wait cycles among the waiting rows of `items` with a member in a `live` project, each once
 * under its mark's key, as its path (first and last element the same). A row that waits on
 * something that wakes it by itself is in no cycle.
 */
function waitCycles(
  items: readonly QueueItem[],
  live: ReadonlySet<string>,
): Map<string, string[]> {
  const waiting = items.filter((item) =>
    item.status === QueueStatus.Waiting && !item.waitsOn.some(wakesItself)
  )
  const cycles = new Map<string, string[]>()
  for (const { issue } of waiting) {
    const path = waitCycle(waiting, issue)
    if (!path || !path.some((ref) => live.has(projectOf(repoOf(ref))))) continue
    // The same cycle found from another member starts elsewhere: begin it at its smallest one.
    const members = path.slice(1)
    const names = members.map((ref) => ref.toLowerCase())
    const first = names.indexOf(names.reduce((a, b) => a < b ? a : b))
    const circle = [...members.slice(first), ...members.slice(0, first)]
    const key = `wait_cycle_pushed:${circle.join(`,`).toLowerCase()}`
    cycles.set(key, [...circle, circle[0]])
  }
  return cycles
}

/** One urgent push for a wait cycle, unless it went out before. */
async function pushCycle(
  deps: MilestoneDeps,
  live: ReadonlySet<string>,
  key: string,
  path: readonly string[],
): Promise<void> {
  if (await deps.marks.get(key)) return
  const member = path.find((ref) => live.has(projectOf(repoOf(ref))))!
  const circle = path.join(` → `)
  const outcome = await deps.push({
    kind: PushKind.Urgent,
    title: `${projectOf(repoOf(member))}: issues wait on each other in a circle`,
    body: [
      `Each waits on the next: ${circle}.`,
      `No run can start for them until one of these waits is removed.`,
    ].join(`\n`),
  }, null)
  deps.log(`${LOG} wait cycle ${circle}: ${outcome.detail}`)
  if (outcome.sent) await deps.marks.set(key, deps.now().toISOString())
}

/**
 * The good push once an open milestone of `repo` has no open issue left and at least one closed,
 * sent once until an open issue clears its mark. An empty milestone sends nothing.
 */
async function pushDone(
  deps: MilestoneDeps,
  repo: string,
  milestone: Milestone,
): Promise<void> {
  const key = doneKey(repo, milestone.title)
  if (milestone.open_issues > 0) return await deps.marks.clear(key)
  if (milestone.closed_issues === 0 || await deps.marks.get(key)) return
  const outcome = await deps.push({
    kind: PushKind.Good,
    title: `Milestone done: ${milestone.title}`,
    body: `${repo} milestone "${milestone.title}" has no open issue left.`,
  }, null)
  deps.log(`${LOG} ${repo} "${milestone.title}" done: ${outcome.detail}`)
  if (outcome.sent) await deps.marks.set(key, deps.now().toISOString())
}

/**
 * The milestone pushes for one pass: the `focus` it read and its queue `items`. With no focus or
 * no live project nothing is sent. Each push fails open: its error is one line and the others
 * still run.
 */
export async function milestonePushes(
  focus: readonly FocusState[],
  items: readonly QueueItem[],
  deps: MilestoneDeps,
): Promise<void> {
  const failed = (what: string) => (error: unknown) =>
    deps.log(`${LOG} ${what} failed: ${error instanceof Error ? error.message : error}`)
  if (focus.length === 0) return
  let live: ReadonlySet<string>
  try {
    live = await deps.live()
  } catch (error) {
    return failed(`reading the live projects`)(error)
  }
  for (const entry of stuckMilestones(focus, items, live)) {
    await pushStuck(deps, entry).catch(failed(`the stuck push of ${entry.blocker}`))
  }
  for (const [key, path] of waitCycles(items, live)) {
    await pushCycle(deps, live, key, path)
      .catch(failed(`the wait cycle push of ${path.join(` → `)}`))
  }
  for (const { repo, milestones } of focus.filter(({ repo }) => live.has(projectOf(repo)))) {
    for (const milestone of milestones) {
      await pushDone(deps, repo, milestone).catch(failed(`the done push of "${milestone.title}"`))
    }
  }
}

/** {@link MilestoneDeps} on this host's Postgres. */
export function hostMilestoneDeps(
  sql: postgres.Sql,
  push: Pusher,
  now: () => Date,
  log: (text: string) => void,
): MilestoneDeps {
  return { marks: sqlMarks(sql), live: () => liveProjects(sql), push, now, log }
}
