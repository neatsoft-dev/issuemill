/**
 * The shadow queue's rows and the tick's decisions (`2026_12_16_0007_engine_queue.sql`).
 *
 * @module
 */
import type { FollowUpCause } from "@domain/engine"
import type { Candidate } from "./plan.ts"
import { ISSUE_REF } from "./refs.ts"

/** Where a queue item stands. */
export enum QueueStatus {
  /** The tick may start it, in rank order. */
  Queued = 1,
  /** It waits on the issues in `waitsOn` until `requeueWaiting` (`build.ts`) queues it again. */
  Waiting = 2,
  /** It is no candidate any more; a later plan may queue it again. */
  Dropped = 3,
  /**
   * The dispatcher's starter took it for the lead run in `run_id`. Only the starter's give-back, an
   * expired lease (`expireClaims`, `store.ts`) and the end of that run (`settle.ts`) move it on.
   */
  Claimed = 4,
  /** A run asked the owner, or the item failed {@link MAX_ATTEMPTS} times. No tick starts it. */
  Blocked = 5,
  /** A run finished it and its issue is closed. No tick starts it. */
  Done = 6,
}

/** Failed runs on one item before it is blocked: the old engine's `MAX_ATTEMPTS`. */
export const MAX_ATTEMPTS = 2

/** Where an item goes after its failed run number `attempts`. */
export const afterAttempt = (attempts: number): QueueStatus =>
  attempts >= MAX_ATTEMPTS ? QueueStatus.Blocked : QueueStatus.Queued

/** A pull request a parked run asks to merge once it is green. */
export interface RunMerge {
  /** `<owner>/repo#n`. */
  pr: string
  /** The 40-character commit the run checked. */
  head: string
  /** What to do after the merge. */
  after?: string
  /** The release to cut after the merge. */
  release?: `major` | `minor` | `patch`
}

/** What one tick decided, for the whole pass or for one item. */
export enum DecisionKind {
  /** The old engine would start a lead run on the item now. */
  WouldStart = 1,
  /** The item stays queued: no room, or `gh` could not read it. */
  Skipped = 2,
  /** The item waits on the issues in `waitsOn`. */
  Waiting = 3,
  /** The item left the queue. */
  Dropped = 4,
  /** The pass ended. */
  Stopped = 5,
  /** The old engine would continue a parked lead run, named in the reason, from its handoff. */
  WouldContinue = 6,
  /** The old engine would start a planning run on a focus repository, named in the reason. */
  WouldPlan = 7,
  /** The old engine would hold the item's merge: main of the PR's repository is red. */
  WouldHoldMerge = 8,
  /** The old engine would file a fix issue for a new red streak. */
  WouldFileFix = 9,
  /** The old engine would send the urgent alert of a new red streak. */
  WouldAlert = 10,
  /** The old engine would let merges through again: main of the repository went green. */
  WouldRelease = 11,
  /** The old engine would hold the item's queued release; the reason says why. */
  WouldHoldRelease = 12,
  /** The item's release reached the stage the reason names. */
  WouldReleaseStep = 13,
  /** The engine starts a lead run on the item now: its project is off shadow mode. */
  Start = 14,
  /** The engine continues the parked lead run `parked` from its handoff: its project is live. */
  Continue = 15,
  /** The engine starts a planning run on the focus repository in `plan`: its project is live. */
  Plan = 16,
}

/** The kinds that choose an item for a lead run, recorded in shadow mode or off it. */
export const START_KINDS = [DecisionKind.WouldStart, DecisionKind.Start]

/** The kinds that choose a parked run to continue, recorded in shadow mode or off it. */
export const CONTINUE_KINDS = [DecisionKind.WouldContinue, DecisionKind.Continue]

/** The kinds the red-main step records. */
export const RED_MAIN_KINDS = [
  DecisionKind.WouldHoldMerge,
  DecisionKind.WouldFileFix,
  DecisionKind.WouldAlert,
  DecisionKind.WouldRelease,
]

/** The kinds the release step records. */
export const RELEASE_KINDS = [DecisionKind.WouldHoldRelease, DecisionKind.WouldReleaseStep]

/**
 * The kinds the shadow report's queue comparison leaves out: they sit beside an item's other rows
 * and say nothing about whether it would start.
 */
export const UNCOMPARED_KINDS = [...RED_MAIN_KINDS, ...RELEASE_KINDS]

/**
 * Why an item the old tick merges in code is skipped: its queue row has a PR to merge once the
 * checks pass, so it takes no lead slot (spy4x/ringmaster-prototype#377).
 */
export const MERGING = `the tick merges its PR when the checks pass`

/**
 * Why an item with an unfinished release and no merge left is skipped: the old tick takes the
 * release to its end in code, so it takes no lead slot (spy4x/ringmaster-prototype#451).
 */
export const RELEASING = `the tick finishes its release`

/**
 * Why an item whose pipeline watch has not settled is skipped: the old tick handles the watch in
 * code, so it takes no lead slot (spy4x/ringmaster-prototype#449).
 */
export const WATCHING = `the tick watches its pipeline until it settles`

/**
 * How the skip of an item the queue holds as waiting begins, in a pass that never walks it; the
 * tick writes {@link waitsInQueue}, which names the wait. Rows written before
 * spy4x/issuemill#1214 hold the bare text.
 */
const WAITS_IN_QUEUE = `it waits in the new queue`

/**
 * Why a waiting item is skipped: {@link WAITS_IN_QUEUE} and what it waits on, as stored, or, when
 * it names nothing, that it waits until its issue changes or for 24 hours, as `requeueWaiting`
 * (`build.ts`) then queues it again. A `cycle` ({@link waitCycle}) is named after the waits.
 */
export function waitsInQueue(waitsOn: readonly string[], cycle?: readonly string[] | null): string {
  const reason = waitsOn.length > 0
    ? `${WAITS_IN_QUEUE} on ${waitsOn.join(`, `)}`
    : `${WAITS_IN_QUEUE} until its issue changes or for 24 hours: it names nothing it waits on`
  return cycle ? `${reason}; a wait cycle holds it: ${cycle.join(` → `)}` : reason
}

/**
 * The shortest wait cycle from `issue` back to itself, each item named as its row stores it, or
 * `null`. `waiting` holds the waiting rows only; an edge runs from a row to each `owner/repo#n` of
 * its `waitsOn` that is itself one of them, in any letter case (no JSR version, start date or
 * pipelines hold). Found breadth first, so a lead or the owner sees which wait to break.
 */
export function waitCycle(
  waiting: readonly Pick<QueueItem, `issue` | `waitsOn`>[],
  issue: string,
): string[] | null {
  const rows = new Map(waiting.map((row) => [row.issue.toLowerCase(), row]))
  const start = issue.toLowerCase()
  if (!rows.has(start)) return null
  const from = new Map<string, string>()
  const next = [start]
  for (const at of next) {
    for (const ref of rows.get(at)!.waitsOn) {
      const to = ref.toLowerCase()
      if (!ISSUE_REF.test(ref) || !rows.has(to)) continue
      if (to === start) {
        const path = [start]
        for (let step = at; step !== start; step = from.get(step)!) path.unshift(step)
        path.unshift(start)
        return path.map((key) => rows.get(key)!.issue)
      }
      if (from.has(to)) continue
      from.set(to, at)
      next.push(to)
    }
  }
  return null
}

/**
 * How the skip of a parked item whose pipeline still runs begins. The tick writes it only after
 * `check()` passed: no blocker is open, or the item finishes a merge, which no blocker holds.
 */
export const CHECKS_RUNNING = `checks still running on`

/**
 * Why an item a run already works on is skipped. The tick writes it only after `check()` passed: no
 * blocker is open, or the item finishes a merge, which no blocker holds.
 */
export const anotherRunWorks = (issue: string) => `another run works on ${issue}`

/**
 * Why an item the old engine's queue holds as `done`, `blocked` or `waiting` (and would not queue
 * again) is skipped: the old tick starts only `queued` items, so it takes no lead slot
 * (spy4x/ringmaster-prototype#394).
 */
export const oldQueueHolds = (status: string) => `the old queue holds it ${status}`

/**
 * Why an item of a project with no `queue_projects` or `projects_added` row is
 * skipped: no run can start for it, so it takes no lead slot (spy4x/ringmaster#931).
 */
export const notRegistered = (project: string) => `its project ${project} is not registered`

/** The issues whose next run finishes a merge the old tick handed over, by the old queue's flag. */
export interface MergeRuns {
  /** `merge_after`: the merge went green and has steps after it. */
  mergeAfter: readonly string[]
  /** `merge_stopped`: the merge stopped. */
  mergeStopped: readonly string[]
}

/** Whether `issue`'s next run finishes a merge: the old `finishesMerge`. */
export const finishesMerge = (runs: MergeRuns, issue: string) =>
  runs.mergeAfter.includes(issue) || runs.mergeStopped.includes(issue)

/** The source prefix of an item queued because a waiting item waits on it. */
export const UNBLOCK = `unblock:`

/** Whether an item with `source` was queued to unblock another one. */
export const isUnblock = (source: string) => source.startsWith(UNBLOCK)

/** The source of an item queued to continue its idle unfinished pull request (`unfinished.ts`). */
export const UNFINISHED = `unfinished`

/** Whether the queue keeps an item with `source`, its rank and its source outside the plan. */
export const keptOutsidePlan = (source: string) => isUnblock(source) || source === UNFINISHED

/**
 * The reason a waiting item records: `blocked by a, b`. With `unsure`, the pull requests of `refs`
 * that wait on the item too and hold it only because they may change the same files
 * (`cyclicPulls`), it also says how to start the item.
 */
export function blockedReason(refs: readonly string[], unsure: readonly string[] = []): string {
  const plain = `blocked by ${refs.join(`, `)}`
  if (unsure.length === 0) return plain
  const them = unsure.join(`, `)
  return `${plain}; ${them} also ${unsure.length > 1 ? `wait` : `waits`} on this issue, but may ` +
    `change the same files: comment "Independent of ${them}" to start it`
}

/**
 * Whether `reason` is {@link blockedReason}'s own words for `refs`, with or without its hint; a
 * run's summary is not. The hint's refs are read between its quotes, so the match is linear.
 */
export function isBlockedReason(reason: string | null, refs: readonly string[]): boolean {
  const unsure = /comment "Independent of ([^"]*)" to start it$/.exec(reason ?? ``)?.[1]
  return reason === blockedReason(refs, unsure?.split(`, `))
}

/** One queue row. */
export interface QueueItem {
  id: string
  /** `owner/repo#n`. */
  issue: string
  /** The repository name: `spy4x/seed#3` → `seed`. */
  project: string
  title: string
  source: string
  /** Lower goes first; 0 is an unblock item. */
  rank: number
  status: QueueStatus
  reason: string | null
  waitsOn: string[]
  exclusive: boolean
  /** When the row was last written; `null` for a row this tick made. */
  updatedAt: Date | null
  /** What the last run left for the next one. Only `settle.ts` writes it. */
  handoff: string | null
  /** Failed runs on this item. Only `settle.ts` and `expireClaims` write it. */
  attempts: number
  /** The pull requests a parked run asks to merge. Only `settle.ts` writes it. */
  merges: RunMerge[] | null
  /**
   * The run that claimed the item, kept while it waits or is blocked after that run, when an answer
   * to that run's decision queues it again, and after a failed start or an expired lease.
   */
  runId: string | null
}

/** What the engine did with a parked run of a live project (`tick_parked_events.kind`). */
export enum ParkedEventKind {
  /** A run continues it; the detail is that run's id. */
  Continued = 1,
  /** A refusal that lasts; the detail says why. Two of them give the run up. */
  Refused = 2,
  /** Its issue is closed, which ends it; the detail is the issue. */
  IssueClosed = 3,
  /** Its chain holds the most continuations, so it stays parked; the detail says so. */
  ChainEnded = 4,
}

/** A refusal, a closed issue or a chain's end the tick found on a parked run. */
export interface ParkedEvent {
  parked: string
  kind: Exclude<ParkedEventKind, ParkedEventKind.Continued>
  detail: string
}

/** One decision row. */
export interface Decision {
  kind: DecisionKind
  reason: string
  project: string | null
  issue: string | null
  rank: number | null
  waitsOn: string[]
  /** The parked run a `continue` decision continues; not stored, the starter reads it. */
  parked?: string
  /**
   * A `start` decision whose run continues from a handoff or finishes a merge; not stored, the
   * starter marks the run (`runs.finishing`).
   */
  finishing?: true
  /** The starter reserves the CI backlog's one red-main fix slot for this run. */
  redFix?: true
  /** What a `plan` decision's planning run plans; not stored, the starter briefs it. */
  plan?: PlanStart
  /**
   * A `skipped` row for a plan the starter would refuse; not stored, the tick writes it only once
   * per project and reason while the row is kept (`unrecordedRefusals`).
   */
  refusal?: true
  /** Why a `start` decision's run is a follow-up run; not stored, the starter records it. */
  cause?: FollowUpCause
  /** A `start` on a stale claim; not stored, the starter's brief says so. */
  stale?: boolean
  /** A `start` whose merge's checks went green (`MergeRun.after`); not stored, the brief says so. */
  mergeRun?: boolean
}

/** The repository a planning run orders and its candidates, in the queue's order now. */
export interface PlanStart {
  /** `owner/repo`, from the projects registry. */
  repo: string
  candidates: readonly Candidate[]
}
