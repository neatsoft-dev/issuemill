/**
 * One pass of the new engine's tick (docs/queue-pass.md): what the old engine's tick
 * (`src/agent-run.ts`) would start now, recorded as decision rows. A project off shadow mode gets
 * `start` rows, which the dispatcher's starter (`starter.ts`) acts on after this pass commits; the
 * tick itself starts nothing. It reads the old engine's settings and runs from the mirror, builds
 * its own queue from GitHub and writes only its own tables, in short transactions with no `gh`, CI
 * or load read inside. It takes no runner
 * but the optional pin bump ({@link TickDeps.pins}): it reaches a process only through its ports,
 * `gh` through {@link GitHub}, `cat` through {@link LoadSignals}, and `git` and `deno` through the
 * pin bump.
 *
 * @module
 */
import type postgres from "postgres"
import { isRepo } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { install, issuemillRepo } from "@server/engine-settings/install.ts"
import { checkWaiting, type WaitingOutcome } from "@server/engine-waiting/+lib.ts"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import { postAnswers, sqlCommentStore } from "./answer-comments.ts"
import {
  applyAnswers,
  applyDone,
  applyEvidence,
  closeSessionAsks,
  readyAnswers,
} from "./answered.ts"
import { applyReviewAnswers, readyReviewAnswers, type ReviewAnswer } from "./review-answers.ts"
import {
  anyIssueClosed,
  BLOCKER_STATES_MAX,
  type BlockerStates,
  dropClosedWaiting,
  hasRetiredBacklog,
  newItem,
  queueBlockers,
  readStates,
  refreshBlockers,
  replan,
  requeueReason,
  requeueWaiting,
  type Rows,
  syncExclusive,
  unreadWaits,
  updatedTimes,
  waitingByRank,
  waitOnBlockers,
} from "./build.ts"
import {
  aliasedLinks,
  type AliasMove,
  type Canon,
  canonPlan,
  type LinkMove,
  mergeAliases,
  movedLinksLine,
  moveLine,
  readableLinks,
  repoAliases,
  type RepoId,
  saveAliasMoves,
  saveLinkMoves,
  saveRepoIds,
} from "./aliases.ts"
import {
  carriedLine,
  type Carry,
  carryOldHolds,
  saveCarried,
  withoutLiveOldQueue,
} from "./carry-over.ts"
import { closeOutHold } from "./close-out-main.ts"
import { coveredHold } from "./covered.ts"
import { followUpCause } from "./follow-up.ts"
import { adoptGates, oweSweeps, saveAdoptions, sweepGates } from "./gate-sweep.ts"
import { type GitHub, readRepos } from "./github.ts"
import { type EndedRun, projectHold } from "./holds.ts"
import {
  afterMerge,
  finishesAfterMerge,
  finishesStuckMerge,
  landedReason,
  type LandingWrite,
  landMerges,
  landReleases,
  mergedRepos,
  saveLandings,
  unfinishedReleases,
} from "./landed.ts"
import {
  heldBy,
  type HeldPass,
  heldStop,
  type LoadHold,
  type LoadSignals,
  readOnce,
} from "./load-hold.ts"
import { type MergeCandidate, mergeCandidates, type RoomState } from "./merge-green.ts"
import { type Inputs, readInputs, type RunningRun } from "./mirror.ts"
import { milestoneFirst } from "./milestone-first.ts"
import { otherRunOverlap } from "./overlap.ts"
import {
  isOwnCapExempt,
  isOwnRun,
  ownCapExceeded,
  ownCapReason,
  type OwnStarts,
} from "./own-cap.ts"
import { ownerChanged } from "./owner-change.ts"
import { ownerHold } from "./owner-held.ts"
import { referencedReason } from "./referenced.ts"
import { fileNotes, sqlNoteStore } from "./owner-notes.ts"
import { continueParked } from "./parked.ts"
import {
  drainedProjects,
  type FocusState,
  hasLabel,
  isCandidate,
  planHashes,
  projectPlans,
  replanReason,
  type RepoIssues,
  settledIssues,
} from "./plan.ts"
import { planners } from "./planners.ts"
import {
  anotherRunWorks,
  blockedReason,
  CHECKS_RUNNING,
  type Decision,
  DecisionKind,
  isUnblock,
  keptOutsidePlan,
  MERGING,
  notRegistered,
  oldQueueHolds,
  type ParkedEvent,
  parkHold,
  type QueueItem,
  QueueStatus,
  RELEASING,
  UNBLOCK,
  WATCHING,
} from "./queue.ts"
import { liveMains, type RedMain, shadowStep, type StreakStep } from "./red-main.ts"
import { ISSUE_REF, neededPipelines, repoOf, startDateHold, underRepo } from "./refs.ts"
import { scheduledItems } from "./rank.ts"
import { ceilingFull, noLeadRoom, type Slot } from "./room.ts"
import { resumable, staleClaims } from "./stale.ts"
import { oneLine } from "./starter.ts"
import { ownInputs } from "./own-settings.ts"
import { NO_FOCUS, NO_QUEUED_ITEM, noneStarted, stopReason } from "./stops.ts"
import {
  checkRules,
  completedLeads,
  expireClaims,
  insertDecisions,
  keptLine,
  type LinkVersion,
  liveProjects,
  readItems,
  readLinkVersions,
  readPlan,
  readRedStreaks,
  readRelatedTargets,
  recordLoadHold,
  recordParked,
  recordPass,
  recordSkips,
  registeredProjects,
  saveBlockerStates,
  savePlan,
  saveRedStreaks,
  saveUnlessChanged,
  supersededHandoffs,
  unrecordedRefusals,
  withTickLock,
} from "./store.ts"
import type { PinBump } from "./pin-bump.ts"
import {
  addStates,
  blockersOf,
  continuationRef,
  holdsStart,
  judgeWaits,
  type Moving,
  readOwnerList,
  readWorkers,
  releaseWaiting,
  repeatedWaits,
  type WaitFacts,
  waitsFor,
} from "./waits.ts"
import {
  applyWakes,
  bumpWakes,
  type ConditionReads,
  landWatches,
  mergeRunOf,
  readWakes,
  WakeKind,
  type Wakes,
  wokenReason,
} from "./wakes.ts"
import { DiagnosticError, failureCategory } from "./failure.ts"

/** The decisions about one item's row that a pass leaves unrecorded when it keeps that row. */
const ROW_KINDS = [DecisionKind.Skipped, DecisionKind.Waiting, DecisionKind.Dropped]

/** Takes out of `list`, in place, each entry that `test` holds for. */
function remove<T>(list: T[], test: (each: T) => boolean): void {
  list.splice(0, list.length, ...list.filter((each) => !test(each)))
}

/**
 * The most distinct "Needs pipelines" lines the tick reads for one item: each costs up to 11
 * Woodpecker requests per tick.
 */
export const PIPELINES_MAX = 5

/**
 * The most new items any pass starts. Items that finish work (a handoff, a merge) are not new and
 * do not count. CPU pressure is an average that lags the starts, so a pass cannot see the load it
 * adds itself (spy4x/ringmaster#2338). It also stops a burst when a load hold lifts
 * (spy4x/ringmaster#1507).
 */
export const START_CAP = 2
export const START_CAP_REASON = `held: at most ${START_CAP} new start(s) per pass`
const START_KINDS = new Set([
  DecisionKind.Start,
  DecisionKind.WouldStart,
  DecisionKind.Continue,
  DecisionKind.WouldContinue,
  DecisionKind.Plan,
  DecisionKind.WouldPlan,
])

/** What the tick needs. */
export interface TickDeps {
  sql: postgres.Sql
  github: GitHub
  now: () => Date
  /** The dispatcher checks lease expiry as of the start of ended-run collection. */
  expireAt?: Date
  /** The load signals the hold reads. */
  signals: LoadSignals
  /** What JSR and Woodpecker say about the conditions parked items wait on. */
  conditions: ConditionReads
  /**
   * The pin bump a JSR wake of a live project runs before it is queued again (`pin-bump.ts`);
   * without it the woken item's reason says no pin moved.
   */
  pins?: PinBump
  /** The secret scan each owner's answer passes before it is posted on GitHub. */
  scan: SecretScan
  /**
   * The dispatcher's stop. A pass that finds it aborted before it saves its rows throws and keeps
   * none of its decisions. What it wrote before them stays, the answers posted, the notes filed and
   * the start writes included. Without it, a pass always keeps what it decided.
   */
  signal?: AbortSignal
  /** Whether few GitHub REST requests are left, so a full gate sweep waits. */
  restLow?(): boolean
}

/**
 * One pass's result: its id, its decisions in order, the queue changes it made, what its
 * "Waiting on you" step did, and the gate-passed PRs the dispatcher may merge once it has committed.
 */
export interface TickResult {
  tickId: string
  decisions: Decision[]
  lines: string[]
  waiting: WaitingOutcome
  toMerge: MergeCandidate[]
  /**
   * The sweep this pass won and can act on: its PRs were listed and no pause stops the merges.
   * The dispatcher owes its repositories a search again if a deploy refuses its merges.
   */
  sweptAt: Date | null
  /**
   * The repositories a partial sweep searched, absent after a full one or none. `clean` when it
   * read them all and they may be merged, so one with no PR left may forget what it remembered.
   */
  searched?: { repos: string[]; clean: boolean }
  /** What this pass left of the room for lead runs, for merge on green's red pipelines. */
  room: RoomState
  /** The focus repositories this pass read; none when it read no focus (paused, ceiling, none). */
  focus: FocusState[]
  /**
   * The load hold on this pass: `null` when the load was read and does not hold, `undefined` when
   * it was not read because a pause or the ceiling ended the pass first.
   */
  hold: LoadHold | null | undefined
  /** The load signals this pass read, each at most once, for the lead briefs of the same pass. */
  signals: LoadSignals
}

/** A decision before the tick stamps it: `rank` and `waitsOn` default to none. */
type Decide = (decision: Omit<Decision, `rank` | `waitsOn`> & Partial<Decision>) => void

/** The decision fields of `item`: its project, issue and rank. */
const of = (item: QueueItem) => ({ project: item.project, issue: item.issue, rank: item.rank })

/**
 * What `item` waits on now, or a reason to drop or skip it, read live from GitHub and Woodpecker;
 * else `null` and whether it would be taken on a stale claim. An issue `gh` cannot read skips it,
 * so a passing GitHub error leaves it queued. `ours` passes over its `in-progress`
 * label (a claim of either engine's queue, or a stale one in a focus repository); an unblock or
 * unfinished item ({@link keptOutsidePlan}) that is not `ours` checks its own claim, as it may live
 * outside the focus. The recovery sweep asks it too, before it queues an unfinished item
 * (`unfinished.ts`). A `direct` item
 * finishes a merge, a PR that cannot merge on green or one closed unmerged with steps left, so
 * neither its start date, its "Needs pipelines" lines, its blockers nor its "Needs first" hold it,
 * as in the old tick. A `Not before:` date in its body that has not arrived
 * makes it wait first ({@link startDateHold}). Its "Needs pipelines" lines are read before the
 * blockers, as in the old tick: more than {@link PIPELINES_MAX}, or one Woodpecker cannot read,
 * skips it; the unmet ones make it wait, named in the reason. Last, what blocks it on GitHub and
 * what its text says it needs first make it wait while `facts` says they hold it. Recheck a
 * stored branch too and clear a stale instruction before the starter reads the row.
 */
export async function checkBeforeStart(
  github: GitHub,
  conditions: ConditionReads,
  item: QueueItem,
  ours: boolean,
  now: Date,
  direct: boolean,
  facts: WaitFacts,
): Promise<
  { kind: DecisionKind; reason: string; waitsOn?: string[] } | { stale: boolean; resume?: string }
> {
  const view = await github.viewIssue(item.issue).catch(() => null)
  if (!view) return { kind: DecisionKind.Skipped, reason: `gh could not read it` }
  if (view.state !== `OPEN`) return { kind: DecisionKind.Dropped, reason: `closed` }
  const stale = !ours && keptOutsidePlan(item.source) && hasLabel(view, `in-progress`) &&
    (await staleClaims(github, repoOf(item.issue), [view], now)).length > 0
  if (!isCandidate(view, ours || stale, isUnblock(item.source))) {
    return { kind: DecisionKind.Dropped, reason: `no longer a candidate` }
  }
  if (direct) return { stale }
  // A start date first, as in the old tick: a held item needs no other reads.
  const date = startDateHold(view.body, now)
  if (date) return { kind: DecisionKind.Waiting, reason: date, waitsOn: [date] }
  const holds = neededPipelines(view.body)
  if (holds.length > PIPELINES_MAX) {
    return {
      kind: DecisionKind.Skipped,
      reason: `it names ${holds.length} pipelines holds, over ${PIPELINES_MAX}`,
    }
  }
  const unmet: string[] = []
  for (const entry of holds) {
    const met = await conditions.pipelinesMet(entry).catch(() => null)
    if (met === null) {
      return { kind: DecisionKind.Skipped, reason: `Woodpecker could not read ${entry}` }
    }
    if (!met) unmet.push(entry)
  }
  if (unmet.length > 0) {
    return { kind: DecisionKind.Waiting, reason: unmet.join(`, `), waitsOn: unmet }
  }
  const named = await blockersOf(github, item, view, facts.moving.canon)
  if (`failed` in named) return { kind: DecisionKind.Skipped, reason: named.failed }
  const found = await holdsStart(github, item.issue, named.refs, facts)
  // An unread blocker may hold: skip the item rather than start it out of order.
  if (`unread` in found) {
    return { kind: DecisionKind.Skipped, reason: `gh could not read ${found.unread}` }
  }
  if (found.held.length > 0) {
    return { kind: DecisionKind.Waiting, reason: blockedReason(found.held), waitsOn: found.held }
  }
  const resume = continuationRef(item.reason)
  if (resume && facts.moving.canon(resume) !== found.resume) item.reason = null
  return found.resume ? { stale, resume: found.resume } : { stale }
}

/** The note a start on a stale claim carries, as the old engine's brief says. */
export const STALE_NOTE = `its claim is stale (in-progress, no commit or new claim for 24 hours)`

/** Why the old engine would start `item`: `woken` first, and whether it resumes a stale claim. */
function startReason(item: QueueItem, stale: boolean, woken: string | null): string {
  const why = woken ??
    (isUnblock(item.source)
      ? `${item.source.slice(UNBLOCK.length)} waits on it; it runs outside its project's lead limit`
      : `next in the queue: ${item.source}`)
  return stale ? `${why}; ${STALE_NOTE}` : why
}

/**
 * Runs one pass, in the old engine's order. First the "Waiting on you" step
 * (`@server/engine-waiting`), before the tick's lock and the stops, so the list
 * stays fresh while paused or at a limit; it never fails the pass. Then the gate sweep's GitHub
 * read (`gate-sweep.ts`), the owner's answers posted on their issues (`answer-comments.ts`), the owner's notes on asks
 * with no issue filed as issues (`owner-notes.ts`) and the
 * `needs-decision` removal for answered decisions (`answered.ts`),
 * before the lock too, whose lines join the pass's; under it, first the expired claims are
 * queued again (`expireClaims`) and the ready answers applied, both kept when the pass fails later,
 * then, before the stops as in the old tick,
 * each gate-passed PR it found is a `would_start` row (or `skipped` while a run holds its item)
 * that takes no lead slot. Then the red mains of the shadow repositories (`red-main.ts`), also
 * before the stops and skipped entirely while the pass is paused (by the own pause with a live
 * project, else by the old engine's): a `would_file_fix` and a `would_alert` row per new streak.
 * Then a project that just went live has its
 * old queue holds carried into the new queue (`carry-over.ts`); no live project's old hold is read.
 * Carried holds and landings change the pass's rows at once and are written in its save step; a row
 * another writer changed first keeps that change and starts nothing.
 * Then the stops (paused,
 * the overall ceiling), each one `stopped` row that ends the pass. Then the load hold (`load-hold.ts`): a held pass plans
 * nothing, lets only finishing runs and a red main's fix issue ({@link PassState.redFixes})
 * through, skips every other item, ends with its own
 * `stopped` row unless a ceiling or {@link NO_FOCUS} ended it first, and is recorded in
 * `tick_load_holds`. In each weight group, parked lead runs in focus precede queued items.
 * Other continuations wait until after the walk and stay parked if the cap held focus work.
 * Within each group the oldest goes first (`parked.ts`):
 * `would_continue` or `skipped`, and a full ceiling ends the pass, as does a ceiling those
 * continuations filled, with a `stopped` row. No project with a lead limit ends it with a
 * `stopped` row too. Then the conditions parked items wait on
 * (`wakes.ts`), read only by a pass that gets this far; the queue, built again from GitHub (waiting
 * items queued again first), with the woken items put in it. Every pass starts at most {@link START_CAP} new items. The planning runs it would
 * start (`planners.ts`), `would_plan` or `skipped`; then each queued item, by rank or
 * in the ranking's order (`rank.ts`), a project's `p1-tooling` and `tooling`
 * items behind its queued milestone items (`milestone-first.ts`): `skipped` (its project has no
 * `queue_projects` or `projects_added` row, checked before all else and any
 * GitHub read; the old tick merges its PR or finishes its release in code, its row `queued` with
 * merges or an unfinished release, or `waiting` with either and queued again by the old
 * `requeueWaiting`, checked next; its pipeline watch has not settled, checked next; its project is
 * in shadow mode and its old queue row is `done`, `blocked`, or `waiting` and not queued again,
 * checked next; no lead slot;
 * new after the pass reached its start cap, checked next; `gh` could not read its issue; its body
 * names more than {@link PIPELINES_MAX} "Needs pipelines" lines, or Woodpecker could not read one;
 * `gh` could not read its blockers, their state or its parent; a pull request its
 * handoff names still has checks running; or
 * a run started or continued earlier in the pass on its issue), `dropped` (closed or no longer a
 * candidate), `waiting` (on its unmet "Needs pipelines" lines,
 * checked first, else on its blockers that something moves, {@link holdsStart}; an item
 * that finishes a merge never waits on either),
 * else `start` (its project is off shadow mode) or `would_start`. A watch that settled in this pass
 * counts as finishing a merge. Every start or would-be start takes a slot in its project and under
 * the ceiling, as a started run would. A full ceiling ends the pass with a `stopped` row,
 * and so does a pass that would start no queued item. Answers `null` when another tick holds the lock.
 * Throws, keeping only what it wrote before its decisions, when the mirror or a GitHub list cannot
 * be read, or when `deps.signal` has aborted before the pass saves its rows. The time of a gate
 * sweep that did not fail is given back.
 */
export async function tick(deps: TickDeps): Promise<TickResult | null> {
  const now = deps.now()
  const waiting = await checkWaiting(deps, now)
  const swept = await sweepGates(deps, now)
  let result: TickResult | null | undefined
  try {
    result = await onePass(deps, now, { waiting, swept })
    return result
  } finally {
    // The reservation predates the save step. A later sweep may already have replaced it.
    // A pause that stops the merges, or a pass that throws, leaves a listed sweep unused, so the
    // next pass sweeps again. A failed search keeps its wait. A partial one owes its repositories
    // again; a failed partial one waits for the next full sweep.
    const unused = result === null || (!result && deps.signal?.aborted) ||
      (!result?.sweptAt && !swept.failed)
    if (swept.reserved && unused && !(swept.searched && swept.failed)) {
      const back = swept.searched
        ? oweSweeps(deps.sql, swept.searched, now)
        : deps.sql`DELETE FROM gate_sweep WHERE swept_at = ${now}`
      // `undefined` is a pass that is throwing: its error must reach the caller, not this one's.
      await back.then(undefined, (error) => {
        if (result !== undefined) throw error
      })
    }
  }
}

/** The steps before the start writes, which a dry pass skips: none of them ran. */
const NOT_READ: WaitingOutcome = {
  read: false,
  repos: 0,
  rows: 0,
  opened: 0,
  closed: 0,
  stale: 0,
  errors: [],
}

/** Thrown after a dry pass's start reads, so its transaction rolls back and keeps none of its writes. */
class DryPass extends Error {
  constructor(readonly start: Start) {
    super(`a dry pass keeps nothing`)
  }
}

/**
 * What one {@link tick} would decide now, decided by the tick's own code, with nothing kept: its
 * start writes roll back once the start reads have seen them and it skips the save step, so no
 * decision, queue row or claim stays, and no change notice is sent. It skips the steps before the
 * start writes, which write on their own or on GitHub (the "Waiting on you" read, the gate sweep,
 * the owner's answers and notes and the `needs-decision` removal), and runs no
 * pin bump, so a pending answer or a newly gate-passed PR shows only on the next real pass.
 * `deps.github` must refuse writes (`readOnlyGitHub`): a write the pass would make throws, and the
 * dry pass with it. It takes no tick lock, so it runs while a real tick holds it. Its start is one
 * REPEATABLE READ transaction, which can fail with a serialization error when another writer
 * commits a change to a row its start writes touch; a real pass only waits for that short
 * transaction's rollback and never fails from it.
 */
export async function dryTick(deps: TickDeps): Promise<TickResult> {
  return (await onePass({ ...deps, pins: undefined }, deps.now()))!
}

/** Records the pass decided at its start and writes in its save step, with their decisions. */
interface StartRecords {
  adopted: Awaited<ReturnType<typeof adoptGates>>[`adopted`]
  /** The shadow repositories' red streaks to write and remove. */
  reds: Pick<StreakStep, `write` | `remove`>
  /** The red streaks and issue links as read: the save step writes none changed since. */
  redsRead: RedMain[]
  links: LinkVersion[]
}

/** What a pass knows after its start writes and start reads. */
interface Start {
  lines: string[]
  live: Set<string>
  inputs: Inputs
  /** The gate and red main decisions, made before the stops. */
  decisions: Decision[]
  records: StartRecords
  /** The recorded red streaks, with `records.reds` applied. */
  streaks: RedMain[]
  rows: Rows
  /** Each row's `updated_at` as read, by id: the save step writes no row changed since. */
  versions: Map<string, Date | null>
  carry: Carry
}

/**
 * The pass's start writes, in one short transaction: the expired claims, queued again, and the
 * answers of the `ready` issues, applied. They read nothing outside Postgres. Before the stops, so
 * a paused pass does both, and before {@link startReads}, which shows the result. They stay when
 * the pass fails later, so they announce their own change. Answers one line per change.
 */
async function startWrites(
  tx: postgres.TransactionSql,
  now: Date,
  ready: ReadonlySet<string>,
  reviews: readonly ReviewAnswer[],
  expireAt = now,
): Promise<string[]> {
  const lines = [
    ...(await expireClaims(tx, expireAt)).map((issue) => `lease expired: ${issue}`),
    ...await applyAnswers(tx, now, ready),
    ...await applyReviewAnswers(tx, now, reviews),
    ...await applyDone(tx, now, ready),
    ...await applyEvidence(tx, now, ready),
    ...await closeSessionAsks(tx, now),
  ]
  await announceEngineChange(tx, lines.length > 0 ? 1 : 0)
  return lines
}

/**
 * Everything the pass decides on in Postgres, read in one snapshot (`tx` is REPEATABLE READ), so a
 * mirror pass is seen whole or not at all, with the decisions those rows alone give. Writes
 * nothing.
 */
async function startReads(
  tx: postgres.TransactionSql,
  now: Date,
  found: Parameters<typeof adoptGates>[1],
): Promise<Omit<Start, `lines`>> {
  const live = await liveProjects(tx)
  const mirrored = await readInputs(tx, live.size > 0)
  const inputs = live.size > 0
    ? withoutLiveOldQueue(await ownInputs(tx, mirrored, now, live), live)
    : mirrored
  // Before the stops, as in the old tick: a gate-passed PR is adopted at any limit.
  const items = await readItems(tx, now)
  const { decisions, adopted } = await adoptGates(tx, found, inputs.running, items)
  let streaks = await readRedStreaks(tx)
  const records: StartRecords = {
    adopted,
    reds: { write: [], remove: [] },
    redsRead: streaks,
    links: await readLinkVersions(tx),
  }
  // Before the stops too: the old `mergeReady` returns at once only while paused.
  if (!inputs.paused) {
    // A live repository's red main is the dispatcher's (`live-red-main.ts`).
    const { write, remove, decisions: red } = shadowStep(inputs.redMains, streaks, live)
    const changed = new Set([...remove, ...write.map((main) => main.repo)])
    streaks = [...streaks.filter((main) => !changed.has(main.repo)), ...write]
    records.reds = { write, remove }
    decisions.push(...red)
  }
  const rows: Rows = {
    items: new Map(items.map((item) => [item.issue, item])),
    changed: new Set(),
    handoffGone: new Set(),
  }
  // Before the carry, which gives a waiting item the old row's time.
  const versions = new Map([...rows.items.values()].map((item) => [item.id, item.updatedAt]))
  const carry = await carryOldHolds(tx, rows, mirrored.held)
  return { live, inputs, decisions, records, streaks, rows, versions, carry }
}

/**
 * {@link startWrites}, committed, then {@link startReads} in a snapshot that can lose no write
 * race as it writes nothing. A `dry` pass runs both in one transaction and rolls it back.
 */
async function startPass(
  { sql, expireAt }: TickDeps,
  now: Date,
  ready: ReadonlySet<string>,
  found: Parameters<typeof adoptGates>[1],
  dry: boolean,
  reviews: readonly ReviewAnswer[] = [],
): Promise<Start> {
  if (!dry) {
    const lines = await sql.begin((tx) =>
      startWrites(tx, now, ready, reviews, expireAt)
    ) as string[]
    const read = await sql.begin(
      `ISOLATION LEVEL REPEATABLE READ READ ONLY`,
      (tx) => startReads(tx, now, found),
    ) as Omit<Start, `lines`>
    return { lines, ...read }
  }
  return await sql.begin(`ISOLATION LEVEL REPEATABLE READ`, async (tx): Promise<never> => {
    const lines = await startWrites(tx, now, ready, reviews)
    throw new DryPass({ lines, ...await startReads(tx, now, found) })
  }).catch((error) => {
    if (error instanceof DryPass) return error.start
    throw error
  })
}

/**
 * One pass of {@link tick}, or of {@link dryTick} without `reads`.
 */
async function onePass(
  deps: TickDeps,
  now: Date,
  reads?: { waiting: WaitingOutcome; swept: Awaited<ReturnType<typeof sweepGates>> },
): Promise<TickResult | null> {
  const dry = !reads
  const tickId = uuidV7()
  const parkedEvents: ParkedEvent[] = []
  const decisions: Decision[] = []
  const lines: string[] = []
  let ownStarts: OwnStarts | null = null
  const decide: Decide = (decision) => {
    decisions.push({ rank: null, waitsOn: [], ...decision })
    if (ownStarts && START_KINDS.has(decision.kind)) {
      ownStarts.total++
      if (
        decision.plan
          ? isRepo(decision.plan.repo, issuemillRepo())
          : decision.project && isOwnRun(decision.issue, decision.project)
      ) {
        ownStarts.own++
      }
    }
  }
  const stop = (reason: string) =>
    decide({ kind: DecisionKind.Stopped, reason, project: null, issue: null })
  const waiting = reads?.waiting ?? NOT_READ
  const swept = reads?.swept ?? { found: [], lines: [] }
  lines.push(...swept.lines)
  if (!dry) {
    lines.push(...await postAnswers(sqlCommentStore(deps.sql), deps.github, deps.scan))
    lines.push(...await fileNotes(sqlNoteStore(deps.sql), deps.github, deps.scan))
  }
  const answers = dry
    ? { ready: new Set<string>(), lines: [] }
    : await readyAnswers(deps.sql, deps.github)
  lines.push(...answers.lines)
  const reviews = dry
    ? { ready: [], lines: [] }
    : await readyReviewAnswers(deps.sql, deps.github, now)
  lines.push(...reviews.lines)
  const run = async (): Promise<TickResult> => {
    const start = await startPass(deps, now, answers.ready, swept.found, dry, reviews.ready)
    const { live, inputs, records, streaks, rows, versions, carry } = start
    ownStarts = inputs.ranking?.starts ? { ...inputs.ranking.starts } : null
    lines.push(...start.lines)
    decisions.push(...start.decisions)
    const redFixes = new Set(streaks.flatMap(({ issue }) => issue ? [issue] : []))
    const started: Slot[] = []
    const reason = stopReason(inputs)
    let genericEnd = false
    const signals = readOnce(deps.signals)
    // A pass the pause or the ceiling stops reads no load: `undefined`, not `null` (not held).
    const hold = reason ? undefined : await heldBy(inputs.loadLimits, signals)
    const held: HeldPass | null = hold ? { hold, letThrough: [] } : null
    let read: FocusState[] = []
    // One per pass, shared with merge on green's red lead runs, so each GitHub read happens once.
    const overlap = otherRunOverlap(deps.github, inputs.running)
    // In each group resume focus runs before its queue and outside runs after it.
    // All walks share the same shadow reservations.
    const spare = new Set(
      inputs.ranking?.standings.filter((s) => s.weight === 0).map((s) => s.name),
    )
    const focus = new Set(inputs.focus.map((repo) => repo.split(`/`)[1]))
    const weightedOutside: Inputs[`parked`] = []
    const spareOutside: Inputs[`parked`] = []
    const spareRuns: Inputs[`parked`] = []
    const shadow: Slot[] = []
    const continueRuns = async (runs?: Inputs[`parked`]) => {
      if (runs?.length === 0) return false
      const ended = await continueParked(
        runs ? { ...inputs, parked: runs } : inputs,
        [...rows.items.values()],
        deps.github,
        started,
        live,
        decide,
        held,
        (event) => parkedEvents.push(event),
        shadow,
        runs ? undefined : (project, parked) => {
          if (focus.size && !focus.has(project)) {
            const outside = spare.has(project) ? spareOutside : weightedOutside
            outside.push(parked)
          } else if (spare.has(project)) spareRuns.push(parked)
          else return false
          return true
        },
      )
      if (ended) return true
      const full = ceilingFull(inputs, started)
      if (full) stop(full)
      return !!full
    }
    // What the walk below leaves for the save step; a pass that builds no queue leaves nothing.
    let repoIds: RepoId[] = []
    let moves: AliasMove[] = []
    let linkMoves: LinkMove[] = []
    const landings: LandingWrite[] = []
    let built: Awaited<ReturnType<typeof buildQueue>> | null = null
    if (reason) {
      stop(reason)
    } else if (await continueRuns() || (!focus.size && await continueRuns(spareRuns))) {
      // The ceiling ended the pass with its own row: it reads no project and plans nothing.
    } else if (inputs.focus.length === 0) {
      stop(NO_FOCUS)
    } else {
      // Renamed repositories first: every later step sees refs under their registered names.
      const repositories = await repoAliases(deps.sql, deps.github, lines)
      const { canon, ids, identified } = repositories
      repoIds = ids
      const merged = await mergeAliases(deps.sql, rows, canon)
      moves = merged.moves
      linkMoves = aliasedLinks(records.links, canon)
      lines.push(...merged.lines)
      // Read before the landings read their releases: one that ends in between is held as releasing
      // for this pass, never started without its landing.
      const unfinished = await unfinishedReleases(deps.sql, live)
      const at = { now, canon, unread: identified !== null }
      const landedMerges = await landMerges(rows, deps.github, inputs, live, at)
      const recording = new Set(landedMerges.releasing)
      const landedReleases = await landReleases(deps.sql, rows, deps.github, live, recording)
      landings.push(...landedMerges.writes, ...landedReleases.writes)
      lines.push(...landedMerges.lines, ...landedReleases.lines)
      inputs.mergeAfter.push(...afterMerge(rows))
      // After the landing, which records releases: an item whose release the tick cuts takes no
      // lead slot and stays in the plan, as the old `RELEASING` (the mirror's is dropped for live
      // projects).
      // The table does not hold the releases this pass records yet: the save step writes them.
      // A failed read must retry before the plan can drop a closed issue.
      const releasing = [...new Set([...unfinished, ...recording, ...landedReleases.retrying])]
        .sort()
      inputs.merging.push(...releasing)
      inputs.releasing.push(...releasing)
      const wakes = await readWakes(deps.sql, deps.conditions, now, rows)
      const registered = await registeredProjects(deps.sql)
      built = await buildQueue(
        deps.sql,
        rows,
        deps.github,
        inputs,
        wakes,
        now,
        releasing,
        repositories,
        registered,
        decide,
        linkMoves.filter((move) => move.open).map((move) => move.newTo ?? move.to),
      )
      read = built.focus
      lines.push(...wakes.lines, ...built.lines, ...await bumpWakes(wakes, live, deps.pins))
      lines.push(...applyWakes(rows, wakes))
      landings.push(...landWatches(rows, wakes))
      // A planning run is new work: a held pass starts none.
      const plans = held ? [] : projectPlans(
        built.focus,
        built.tooling,
        settledIssues(rows.items.values(), inputs),
        inputs.orders,
        built.ours,
        inputs.repoGroups,
      )
      const ownCritical = new Set<string>()
      const ownTooling = new Set<string>()
      for (const { repo, issues } of [...built.focus, ...built.tooling]) {
        if (!isRepo(repo, issuemillRepo())) continue
        for (const issue of issues) {
          const ref = canon(`${repo}#${issue.number}`)
          if (hasLabel(issue, `p1-critical`)) ownCritical.add(ref)
          if (hasLabel(issue, `p1-tooling`)) ownTooling.add(ref)
        }
      }
      const deferredPlans: typeof plans = []
      const runPlans = async (group: typeof plans) => {
        if (!group.length) return
        const planned = planners(group, inputs, rows.items.values(), started, live, now)
        for (const decision of await unrecordedRefusals(deps.sql, planned)) decide(decision)
      }
      const planGroup = async (isSpare: boolean) => {
        const group = plans.filter(({ repo }) => spare.has(repo.split(`/`)[1]) === isSpare)
        if (!group.length) return
        if (ownStarts && ownCapExceeded(ownStarts.own, ownStarts.total)) {
          deferredPlans.push(...group.filter(({ repo }) => isRepo(repo, issuemillRepo())))
          await runPlans(group.filter(({ repo }) => !isRepo(repo, issuemillRepo())))
          return
        }
        await runPlans(group)
      }
      await planGroup(false)
      const counts = await pass(rows, deps.github, inputs, live, {
        spare,
        ownStarts,
        ownCritical,
        ownTooling,
        runDeferredPlans: () => runPlans(deferredPlans.splice(0)),
        async finishWeighted(focusCapped, weightedCapped) {
          if (!focusCapped && await continueRuns(weightedOutside)) return true
          if (weightedCapped) return false
          if (await continueRuns(spareRuns)) return true
          await planGroup(true)
          return false
        },
        signal: deps.signal,
        registered,
        redFixes,
        canon,
        started,
        ours: built.ours,
        stale: built.stale,
        facts: built.facts,
        updated: updatedTimes([...built.focus, ...built.tooling]),
        now,
        held,
        wakes,
        conditions: deps.conditions,
        overlap,
        running: inputs.running,
        lines,
      }, decide)
      for (const item of built.heldBack.values()) rows.items.set(item.issue, item)
      // A full ceiling ended the pass with its own row.
      if (counts && (counts.capped || !await continueRuns(spareOutside))) {
        const end = passEnd(counts, held)
        genericEnd = !held
        if (end) stop(end)
      }
    }
    // Recorded only, as a measure of CI: a held or stopped pass spends no time on it.
    const backlog = hold === null ? await signals.ciBacklog() : null
    const rules = await checkRules(deps.sql)
    // A stop saves no decision: a read the stop refused (`stoppingGitHub`) reads as a failed `gh`
    // call, which would save its item as dropped or skipped. No GitHub, CI or load read follows.
    if (deps.signal?.aborted) {
      throw new DiagnosticError(`the dispatcher is stopping: the tick keeps no decision`)
    }
    const stopped = reason ?? (inputs.focus.length === 0 ? NO_FOCUS : null)
    const save = async (tx: postgres.TransactionSql) => {
      await saveAdoptions(tx, records.adopted, now)
      const reds = await saveRedStreaks(tx, records.reds, records.redsRead)
      lines.push(...reds.lines)
      remove(decisions, (d) => d.kind === DecisionKind.WouldRelease && reds.taken.has(d.project!))
      await saveRepoIds(tx, repoIds)
      const kept = new Set<string>()
      // The items a refused carry or landing left as another writer has them: they start nothing.
      const refused = new Set<QueueItem>()
      const carried = await saveCarried(tx, carry, now)
      lines.push(...carried.lines)
      for (const { item, row } of carried.refused) {
        lines.push(keptLine(row.issue))
        kept.add(row.issue).add(item.issue)
        refused.add(item)
      }
      const aliased = await saveAliasMoves(tx, moves, now)
      // A renamed row whose carry was refused has its kept line already.
      lines.push(...aliased.lines.filter((line) => !lines.includes(line)))
      for (const { alias, issue, drop } of aliased.refused) {
        kept.add(alias)
        // A refused rename left no row under the registered name; a refused delete left its own.
        if (!drop) kept.add(issue)
      }
      const landed = await saveLandings(tx, landings, now, kept)
      lines.push(...landed.lines)
      for (const item of landed.refused) {
        refused.add(item)
        if (kept.has(item.issue)) continue
        kept.add(item.issue)
        lines.push(keptLine(item.issue))
      }
      for (const issue of rows.changed) {
        const item = rows.items.get(issue)!
        const reopened = built?.reopened.has(issue)
        // A lead run that ends during the pass settles its row; losing that one write keeps the pass.
        if (
          !kept.has(issue) &&
          !await saveUnlessChanged(tx, item, now, rows.handoffGone.has(issue), reopened)
        ) {
          kept.add(issue)
          lines.push(keptLine(issue))
        }
        if (reopened && kept.has(issue)) refused.add(item)
      }
      // A refused reopen must not start with the previous assignment's instructions.
      const stays = new Set([...refused].map((item) => item.issue))
      remove(decisions, (each) => each.kind === DecisionKind.Start && stays.has(each.issue!))
      remove(started, (slot) => refused.has(slot as QueueItem))
      if (held) remove(held.letThrough, (issue) => stays.has(issue))
      if (built?.links) {
        const { waiting, states } = built.links
        const moved = await saveLinkMoves(tx, records.links, readableLinks(linkMoves, states))
        lines.push(...moved.lines)
        lines.push(...await saveBlockerStates(tx, waiting, states, moved.links, now))
      }
      if (built?.hashes) await savePlan(tx, built.hashes, now)
      // A kept row's skip, wait or drop was not saved, so it is not recorded either; a start is, as
      // the starter still acts on it, guarded by its conditional claim.
      const recorded = decisions.filter((decision) =>
        !(decision.issue && kept.has(decision.issue) && ROW_KINDS.includes(decision.kind))
      )
      await insertDecisions(tx, tickId, recorded, now, live)
      // Held items need a reason without adding decisions or changing the daily project alert.
      const skips = built?.heldSkips.length ? [...built.heldSkips, ...recorded] : recorded
      await recordSkips(tx, skips, kept, versions, now, built === null)
      await recordParked(tx, parkedEvents, now)
      if (held) await recordLoadHold(tx, tickId, held, now)
      // A pass that ended on a full ceiling or with work held has a stopped row with its reason.
      const ended = decisions.find((decision) => decision.kind === DecisionKind.Stopped)
      const summaryStop = ended?.reason ?? reason ?? (hold ? `held: ${hold.why}` : stopped)
      const firstSkip = recorded.find((decision) =>
        decision.kind === DecisionKind.Skipped && decision.project && live.has(decision.project)
      )
      await recordPass(tx, {
        tickId,
        open: swept.open,
        startedAt: now,
        endedAt: deps.now(),
        decisions,
        stop: summaryStop,
        idleReason: (genericEnd ? null : summaryStop) ?? firstSkip?.reason ??
          `live work is waiting`,
        ciPending: backlog?.pending ?? null,
        ciPendingByRepo: backlog?.byRepo ?? null,
      })
      await announceEngineChange(tx, 1)
    }
    if (dry) {
      // The lines the save step gives when no other writer interferes, in its order.
      lines.push(...carry.holds.map(({ row }) => carriedLine(row)), ...moves.map(moveLine))
      lines.push(...landings.flatMap((landing) => landing.lines))
      const count = built?.links ? readableLinks(linkMoves, built.links.states).length : 0
      if (count) lines.push(movedLinksLine(count))
    } else await deps.sql.begin(save)
    const own = liveMains(streaks, live)
    const toMerge = mergeCandidates(
      swept.found,
      inputs,
      live,
      decisions,
      rows.items.values(),
      own,
      rules,
    )
    // Only repairs ask for this room, and the load holds only new work.
    const room: RoomState = {
      stop: stopped,
      items: [...rows.items.values()],
      inputs,
      started,
      overlap,
    }
    const result = {
      tickId,
      decisions,
      lines,
      waiting,
      toMerge,
      sweptAt: reads?.swept.reserved && !reads.swept.failed && inputs.paused === null ? now : null,
      ...reads?.swept.searched && {
        searched: {
          repos: reads.swept.searched,
          clean: !reads.swept.failed && !reads.swept.lines.length && inputs.paused === null,
        },
      },
      room,
      focus: read,
      hold,
      signals,
    }
    return result
  }
  return dry ? await run() : await withTickLock(deps.sql, run, (line) => lines.push(line))
}

/** A condition read before the queue was built cannot bypass an open or unread issue hold. */
export function deferBlockedWakes(rows: Rows, wakes: Wakes, states: BlockerStates | null) {
  wakes.woken = new Map([...wakes.woken].filter(([issue, wake]) => {
    const item = rows.items.get(issue)
    return wake.kind === WakeKind.Watch || item?.status !== QueueStatus.Waiting ||
      !item.waitsOn.some((ref) =>
        ISSUE_REF.test(ref) && states?.get(ref.toLowerCase())?.open !== false
      )
  }))
}

/**
 * Reads the focus repositories (with their stale claims) and the tooling repositories and builds
 * the queue: queues waiting items again ({@link requeueWaiting}); plans it again only when
 * {@link replanReason} gives a reason, and then puts each planned item GitHub shows blocked in
 * `waiting` ({@link waitOnBlockers}), else keeps its order; then queues what waiting work waits
 * on ({@link queueBlockers}), moves on what nothing holds ({@link releaseWaiting}) and copies the
 * `exclusive` label, every tick. The plan keeps the items of `releasing`
 * ({@link unfinishedReleases}) and those with a pipeline watch in `wakes`. Answers what it read,
 * the issues whose `in-progress` label may be passed over (`ours`), the stale claims, and what the
 * pass's save step writes: the blocker states (`links`, `null` when unread) and the plan's input
 * `hashes` (`null` when not planned again). The caller restores unread repositories' rows
 * (`heldBack`) after the walk, before saving earlier changes such as landings.
 */
async function buildQueue(
  sql: postgres.Sql,
  rows: Rows,
  github: GitHub,
  inputs: Inputs,
  wakes: Wakes,
  now: Date,
  releasing: readonly string[],
  { canon, identified, aliases }: Awaited<ReturnType<typeof repoAliases>>,
  registered: ReadonlySet<string>,
  decide: Decide,
  linkTargets: readonly string[],
) {
  const { published } = wakes
  const focus: FocusState[] = []
  const unread: string[] = []
  const reads = readRepos(inputs.focus, async (repo) => {
    const issues = await github.listIssues(repo)
    return {
      repo,
      issues,
      milestones: await github.listMilestones(repo),
      stale: await staleClaims(github, repo, issues, now, (line) => unread.push(line)),
    }
  })
  const failed = new Map<string, unknown>()
  for await (const [repo, result] of reads) {
    if (result.status === `rejected`) failed.set(repo, result.reason)
    else focus.push(result.value)
  }
  if (!focus.length) throw failed.get(inputs.focus[0])
  const tooling: RepoIssues[] = []
  for (const repo of install().toolingRepos.filter((repo) => repo !== inputs.focus[0])) {
    // A tooling repository that is also a later focus project is read once.
    if (failed.has(repo)) continue
    try {
      tooling.push(
        focus.find((state) => state.repo === repo) ??
          { repo, issues: await github.listIssues(repo) },
      )
    } catch (error) {
      failed.set(repo, error)
    }
  }
  // A lead's `in-progress` label outlives its run, so an item that names a run claims its issue.
  const held = [...rows.items.values()].filter((item) =>
    item.runId !== null && item.status !== QueueStatus.Done
  )
    .map((item) => item.issue)
  // Set these rows aside through the walk. Neither a replan nor a wake may change them.
  const heldBack = new Map<string, QueueItem>()
  const heldSkips: Decision[] = []
  const readable = new Set(registered)
  if (failed.size) {
    // A readable project's blocker must not put an unread item back in the queue.
    const reasons = new Map<string, string>()
    for (const [repo, error] of failed) {
      const project = repo.split(`/`)[1]
      const reason = `gh could not read ${repo}`
      const detail = `${reason}: ${failureCategory(error)}`
      reasons.set(repo, detail)
      unread.push(detail)
      decide({ kind: DecisionKind.Skipped, reason, project, issue: null })
      readable.delete(project)
    }
    for (const item of rows.items.values()) {
      const reason = reasons.get(repoOf(item.issue))
      if (!reason || item.status === QueueStatus.Claimed) continue
      if (item.status === QueueStatus.Queued || item.status === QueueStatus.Waiting) {
        const { project, issue, rank, waitsOn } = item
        heldSkips.push({ kind: DecisionKind.Skipped, project, issue, rank, waitsOn, reason })
      }
      heldBack.set(item.issue, item)
      rows.items.delete(item.issue)
    }
    wakes.woken = new Map([...wakes.woken].filter(([ref]) => !failed.has(repoOf(ref))))
  }
  const stale = new Set(focus.flatMap((state) => state.stale ?? []))
  const ours = resumable([...inputs.claimed, ...held], [...stale], inputs.running)
  const related = await readRelatedTargets(sql, BLOCKER_STATES_MAX)
  const refreshed = await refreshBlockers(rows, github, [...related, ...linkTargets])
  // A copy of what waits now: `requeueWaiting` changes the items before the save step.
  const links = refreshed.states && {
    waiting: [...rows.items.values()].filter((item) => item.status === QueueStatus.Waiting)
      .map(({ issue, waitsOn }) => ({ issue, waitsOn: [...waitsOn] })),
    states: refreshed.states,
  }
  const repeats = await repeatedWaits(sql, [...rows.items.keys()], canon)
  const lines = [
    ...unread,
    ...refreshed.lines,
    ...await dropClosedWaiting(rows, github, [...focus, ...tooling]),
    ...await requeueWaiting(
      rows,
      refreshed.states,
      [...focus, ...tooling],
      published,
      now,
      github,
      inputs.focus,
      canon,
    ),
  ]
  // Only an explicit reopen after the last completed lead makes a done row unsettled.
  const candidates = new Map<string, string>()
  const former = Map.groupBy(aliases.keys(), (alias) => aliases.get(alias)!)
  const addNames = (names: Map<string, string>, ref: string) => {
    names.set(ref, ref)
    const repo = repoOf(ref)
    for (const alias of former.get(repo) ?? []) names.set(underRepo(ref, alias, repo), ref)
  }
  const busy = new Set(
    [...inputs.taken, ...inputs.running.flatMap((r) => r.issue ?? [])].map(canon),
  )
  for (const { repo, issues } of [...focus, ...tooling]) {
    for (const issue of issues) {
      const ref = canon(`${repo}#${issue.number}`)
      if (
        rows.items.get(ref)?.status !== QueueStatus.Done || busy.has(ref) ||
        !isCandidate(issue, stale.has(ref))
      ) continue
      addNames(candidates, ref)
    }
  }
  const confirmed = new Set<string>()
  const settled = settledIssues(rows.items.values(), inputs)
  const leads = candidates.size ? await completedLeads(sql, candidates) : []
  for (let i = 0; i < leads.length; i += BLOCKER_STATES_MAX) {
    const batch = leads.slice(i, i + BLOCKER_STATES_MAX)
    try {
      const events = await github.latestReopens(batch.map((lead) => lead.issue))
      for (const { issue, ended } of batch) {
        const event = events.get(issue)
        if (typeof event === `number` && event > ended.getTime()) {
          confirmed.add(issue)
          settled.delete(issue)
        }
      }
    } catch (error) {
      lines.push(`could not read reopen events: ${failureCategory(error)}`)
    }
  }
  const plans = projectPlans(
    focus,
    tooling,
    settled,
    inputs.orders,
    ours,
    inputs.repoGroups,
  )
  const hashes = await planHashes(focus, tooling)
  const drained = drainedProjects(plans, rows.items, canon)
  const reopened = new Set<string>()
  // A watch read this pass, settled or not, still sits on its row until `landWatches` clears it.
  const settledWatches = [...wakes.woken.values()].filter((wake) => wake.kind === WakeKind.Watch)
  const watching = new Set([...wakes.unsettled, ...settledWatches.map((w) => w.issue)])
  const lists = [...focus, ...tooling]
  const why =
    confirmed.size && plans.some((p) => p.plan.some(({ issue }) => confirmed.has(canon(issue))))
      ? `issue reopened`
      : replanReason(drained, await readPlan(sql), hashes, now) ??
        (hasRetiredBacklog(rows.items.values(), inputs, releasing, watching, lists)
          ? `low-priority backlog retired`
          : null)
  if (why) {
    const plan = canonPlan(plans.flatMap((p) => p.plan), canon)
    for (const [index, { issue, title, source }] of plan.entries()) {
      if (!confirmed.has(issue)) continue
      const { id, updatedAt } = rows.items.get(issue)!
      rows.items.set(issue, { ...newItem(issue, title, source, index + 1), id, updatedAt })
      inputs.handoffs.delete(issue)
      reopened.add(issue)
    }
    replan(rows, plan, inputs, releasing, watching, lists)
    lines.push(`planned ${plan.length} item(s): ${why}`)
    lines.push(...await waitOnBlockers(rows, github, plan, inputs, canon))
  }
  const mirrored = new Map<string, string>()
  for (const ref of inputs.handoffs.keys()) {
    if (rows.items.has(ref)) addNames(mirrored, ref)
  }
  if (mirrored.size) {
    for (const { issue } of await supersededHandoffs(sql, mirrored)) inputs.handoffs.delete(issue)
  }
  let { states } = refreshed
  const missed = new Set<string>()
  const needsConsumer = new Set(
    lists.flatMap(({ repo, issues }) =>
      issues.filter((issue) => hasLabel(issue, `needs-consumer`))
        .map((issue) => canon(`${repo}#${issue.number}`).toLowerCase())
    ),
  )
  lines.push(
    ...await queueBlockers(
      rows,
      github,
      inputs.focus,
      readable,
      now,
      canon,
      stale,
      states,
      missed,
      heldBack,
      needsConsumer,
    ),
  )
  if (states) {
    // What the plan just put in `waiting` may wait on refs nobody asked GitHub about yet.
    const more = await readStates(unreadWaits(rows, states), github)
    states = new Map([...states, ...more.states ?? []])
    lines.push(...more.lines)
    // An open blocker in an unread repository cannot enter this pass's queue.
    if (failed.size) {
      for (const ref of states.keys()) if (failed.has(repoOf(ref))) missed.add(ref)
    }
  }
  deferBlockedWakes(rows, wakes, states)
  const moving: Moving = {
    items: rows.items,
    owner: await readOwnerList(sql, canon),
    running: new Set(
      inputs.running.flatMap((run) => run.issue ? canon(run.issue).toLowerCase() : []),
    ),
    registered,
    live: await liveProjects(sql),
    stopped: new Set(inputs.stops.keys()),
    focus: inputs.focus,
    stale: new Set([...stale].map((ref) => ref.toLowerCase())),
    // `applyWakes` moves the woken rows after this.
    watched: new Set([...inputs.watching, ...wakes.unsettled, ...wakes.woken.keys()]),
    unread: missed,
    needsConsumer,
    identified,
    now,
    canon,
  }
  let facts: WaitFacts = {
    moving,
    blockers: { states: null, workers: new Map(), failed: new Map() },
    workers: (read) => readWorkers(sql, read, canon),
  }
  if (states) {
    // Not the other issues of `related` links, which hold nothing.
    const named = new Set(
      waitingByRank(rows).flatMap(({ waitsOn }) => waitsOn.map((ref) => ref.toLowerCase())),
    )
    facts = await addStates(github, facts, new Map([...states].filter(([ref]) => named.has(ref))))
  }
  const released = await releaseWaiting(github, rows, facts, repeats)
  lines.push(...released.lines)
  syncExclusive(rows, [...focus, ...tooling])
  return {
    lines,
    focus,
    tooling,
    ours,
    stale,
    links,
    heldBack,
    heldSkips,
    facts: released.facts,
    reopened,
    hashes: why ? hashes : null,
  }
}

/** What {@link pass} carries over: the slots taken so far, the claims and the time. */
interface PassState {
  spare: ReadonlySet<string>
  ownStarts: OwnStarts | null
  ownCritical: ReadonlySet<string>
  ownTooling: ReadonlySet<string>
  runDeferredPlans: () => Promise<void>
  /** Resume weighted outside runs, then open the spare group unless the cap held weighted work. */
  finishWeighted: (focusCapped: boolean, weightedCapped: boolean) => Promise<boolean>
  signal?: AbortSignal
  /** The projects registered in either table ({@link registeredProjects}). */
  registered: ReadonlySet<string>
  /** The queued fix issues of red mains: repairs, which a held pass starts too. */
  redFixes: ReadonlySet<string>
  /** Brings a ref under its registered repository's name ({@link repoAliases}). */
  canon: Canon
  started: Slot[]
  ours: ReadonlySet<string>
  /** The focus repositories' stale claims. */
  stale: ReadonlySet<string>
  /** The listed issues' GitHub `updatedAt` ({@link updatedTimes}), for old waiting rows. */
  updated: ReadonlyMap<string, number>
  now: Date
  /** The load hold on this pass, or `null`. */
  held: HeldPass | null
  /** What the blockers of the waiting items, and of an item about to start, are judged by. */
  facts: WaitFacts
  /** What JSR and Woodpecker say about the conditions items wait on. */
  conditions: ConditionReads
  /** What the conditions woke in this pass. */
  wakes: Wakes
  /** Why a running run already works on an item, or `null` ({@link otherRunOverlap}). */
  overlap: (issue: string) => Promise<string | null>
  /** The runs of either engine that are still running. */
  running: readonly RunningRun[]
  /** The pass's output lines, for a read that failed open. */
  lines: string[]
}

/** How {@link pass} went through the queue, for the row that ends the pass. */
interface PassCounts {
  capped: boolean
  starts: number
  skipped: number
}

/** The reason of the `stopped` row that ends a pass with `counts`, or `null` when it needs none. */
function passEnd(counts: PassCounts, held: HeldPass | null): string | null {
  if (held) return heldStop(held)
  if (counts.starts > 0) return null
  return counts.skipped ? noneStarted(counts.skipped) : NO_QUEUED_ITEM
}

/**
 * Records each item already waiting as a `skipped` row that takes no slot and counts in no total,
 * then decides each queued item, in the order `scheduledItems` gives the `milestoneFirst` order: see {@link tick}. The ranking charges a project only for an
 * item put in `state.started`. Answers `null` when a full ceiling ended the pass, with its
 * `stopped` row written.
 */
async function pass(
  rows: Rows,
  github: GitHub,
  inputs: Inputs,
  live: ReadonlySet<string>,
  state: PassState,
  decide: Decide,
): Promise<PassCounts | null> {
  let starts = 0
  let newStarts = 0
  let focusCapped = false
  let weightedCapped = false
  let weightedDone = false
  let skipped = 0
  const deferredOwn: { item: QueueItem; at: Ahead }[] = []
  const skipDeferredOwn = () => {
    if (!state.ownStarts || deferredOwn.length === 0) return
    const reason = ownCapReason(state.ownStarts.own, state.ownStarts.total)
    for (const { item } of deferredOwn) {
      decide({ kind: DecisionKind.Skipped, reason, ...of(item) })
      skipped++
    }
    deferredOwn.length = 0
  }
  const watching = new Set([...inputs.watching, ...state.wakes.unsettled])
  // Before the walk, whose own moves to `waiting` get a `waiting` row instead. An open watch is
  // named, because the old tick clears it when it wakes the item, whatever else the item waits on.
  const judge = judgeWaits(state.facts.moving, state.facts.blockers)
  const waiting = [...rows.items.values()].filter((item) => item.status === QueueStatus.Waiting)
  for (const item of waiting) {
    const reason = watching.has(item.issue) ? WATCHING : waitsFor(item, judge, state.now)
    decide({ kind: DecisionKind.Skipped, reason, ...of(item) })
  }
  const byRank = [...rows.items.values()].filter((item) => item.status === QueueStatus.Queued)
    .sort((a, b) => a.rank - b.rank || a.issue.localeCompare(b.issue))
  // The ranking keeps unblock items first within each project.
  const milestonesFirst = milestoneFirst(
    byRank,
    rows.items.values(),
    inputs,
    (issue) => mergeRunOf(issue, state.wakes, inputs) !== undefined,
  )
  // The walk below asks for one item at a time, so the ranking learns which ones took a slot.
  let lastFinishing: QueueItem | undefined
  const queued = scheduledItems(
    milestonesFirst,
    inputs.ranking,
    state.now,
    (item) => item === lastFinishing ? `finishing` : state.started.includes(item),
  )
  const merging = new Set(inputs.merging)
  const waitingMerges = new Set(inputs.waitingMerges)
  const releasing = new Set(inputs.releasing)
  const withMerges = new Set(inputs.pendingMerges)
  const loadHeld = state.held
  const checks = new Map<string, boolean>()
  const mains = new Map<string, string | null>()
  const changed = ownerChanged(
    github,
    state.updated,
    state.now,
    (line) => state.lines.push(line),
    inputs.held.values().filter((row) => row.status === `waiting`),
    state.canon,
    `held`,
  )
  for (const item of queued) {
    const spare = state.spare.has(item.project)
    if (spare && !weightedDone) {
      if (await state.finishWeighted(focusCapped, weightedCapped)) {
        skipDeferredOwn()
        return null
      }
      weightedDone = true
    }
    // First of all, before any GitHub read: no run can start for it, so it takes no slot.
    if (!state.registered.has(item.project)) {
      decide({ kind: DecisionKind.Skipped, reason: notRegistered(item.project), ...of(item) })
      skipped++
      continue
    }
    const handoff = item.handoff ?? inputs.handoffs.get(item.issue)
    const storedMerges = item.merges !== null
    const wake = state.wakes.woken.get(item.issue)
    const mergeRun = mergeRunOf(item.issue, state.wakes, inputs)
    const direct = mergeRun !== undefined
    const waitingMerge = waitingMerges.has(item.issue)
    // The old tick starts only items its own queue holds as `queued`, after its `requeueWaiting`
    // queued waiting ones again. Dates and versions still need the held row's issue check.
    // A held pass asks only about a row that could pass or merge.
    const held = inputs.held.get(item.issue)
    const redFix = state.redFixes.has(item.issue)
    const conditional = wake?.kind === WakeKind.Jsr || wake?.kind === WakeKind.StartDate
    const requeued = held?.status === `waiting` && (
      (wake && (!conditional || !held.waitsOn.some((ref) => ISSUE_REF.test(ref)))) ||
      (!loadHeld || redFix || handoff !== undefined || direct || waitingMerge) &&
        typeof await requeueReason(
            anyIssueClosed(github),
            held,
            changed,
            state.wakes.published,
            state.now,
          ) === `string`
    )
    // Next, as in the old tick: an item it merges in code takes no slot, even past the ceiling.
    if (merging.has(item.issue) || storedMerges || (requeued && waitingMerge)) {
      const reason = releasing.has(item.issue) && !withMerges.has(item.issue) && !storedMerges
        ? RELEASING
        : MERGING
      decide({ kind: DecisionKind.Skipped, reason, ...of(item) })
      skipped++
      continue
    }
    // The old `merging` holds a watch too, until the watch settles; no slot is asked for.
    if (watching.has(item.issue) && wake?.kind !== WakeKind.Watch) {
      decide({ kind: DecisionKind.Skipped, reason: WATCHING, ...of(item) })
      skipped++
      continue
    }
    const retry = !wake && !direct && parkHold(item, state.now)
    if (retry) {
      decide({ kind: DecisionKind.Skipped, reason: retry, ...of(item) })
      skipped++
      continue
    }
    const finishing = (handoff !== undefined || direct) && (!held || requeued)
    // The load holds new work only: a red main's fix is a repair.
    const isNew = !finishing && !redFix
    if (loadHeld && isNew) {
      decide({ kind: DecisionKind.Skipped, reason: `held: ${loadHeld.hold.why}`, ...of(item) })
      skipped++
      continue
    }
    if (held && !requeued) {
      decide({ kind: DecisionKind.Skipped, reason: oldQueueHolds(held.status), ...of(item) })
      skipped++
      continue
    }
    const stop = projectHold(inputs, item.project)
    if (stop !== null) {
      decide({ kind: DecisionKind.Skipped, reason: stop, ...of(item) })
      skipped++
      continue
    }
    const ended = inputs.endedRuns.get(item.issue) ?? []
    const passesLimit = mergeRun?.after === true
    const room = noLeadRoom(item, rows.items.values(), inputs, state.started, passesLimit)
    if (room?.total) {
      skipDeferredOwn()
      decide({ kind: DecisionKind.Stopped, reason: room.why, project: null, issue: null })
      return null
    }
    if (room) {
      decide({ kind: DecisionKind.Skipped, reason: room.why, ...of(item) })
      skipped++
      continue
    }
    const at: Ahead = {
      handoff,
      direct,
      finishing,
      passesLimit,
      wake,
      mergeRun,
      ended,
      checks,
      mains,
    }
    if (
      state.ownStarts &&
      !isOwnCapExempt(item, {
        finishing,
        redFix,
        standstill: Boolean(inputs.standstill),
        p1Critical: state.ownCritical.has(item.issue),
        p1Tooling: state.ownTooling.has(item.issue),
      }) &&
      ownCapExceeded(state.ownStarts.own, state.ownStarts.total)
    ) {
      deferredOwn.push({ item, at })
      continue
    }
    // Before {@link startCheck}, so a capped item costs no GitHub read there.
    if ((!finishing && newStarts >= START_CAP) || (spare && weightedCapped)) {
      if (!spare) weightedCapped = true
      if (inputs.focus.includes(repoOf(item.issue))) focusCapped = true
      decide({
        kind: DecisionKind.Skipped,
        reason: START_CAP_REASON,
        ...of(item),
      })
      skipped++
      continue
    }
    const previous = item.reason
    const { decision, lines } = await startCheck(item, github, live, state, state.started, at)
    if (item.reason !== previous) rows.changed.add(item.issue)
    state.lines.push(...lines)
    if (decision.kind === DecisionKind.Dropped || decision.kind === DecisionKind.Waiting) {
      item.status = decision.kind === DecisionKind.Dropped
        ? QueueStatus.Dropped
        : QueueStatus.Waiting
      if (decision.kind === DecisionKind.Dropped) item.handoff = null
      item.reason = decision.reason
      item.waitsOn = decision.waitsOn
      rows.changed.add(item.issue)
      decide(decision)
      continue
    }
    if (decision.kind !== DecisionKind.Start && decision.kind !== DecisionKind.WouldStart) {
      decide(decision)
      skipped++
      continue
    }
    decide(decision)
    state.started.push(item)
    loadHeld?.letThrough.push(item.issue)
    starts++
    if (finishing) lastFinishing = item
    else newStarts++
  }
  // Spare projects can have parked runs or plans without any queued items.
  if (!weightedDone && await state.finishWeighted(focusCapped, weightedCapped)) {
    skipDeferredOwn()
    return null
  }
  if (!focusCapped && !weightedCapped) await state.runDeferredPlans()
  if (state.ownStarts) {
    for (const { item, at } of deferredOwn) {
      const room = noLeadRoom(item, rows.items.values(), inputs, state.started, at.passesLimit)
      if (room || (!at.finishing && newStarts >= START_CAP)) {
        decide({
          kind: DecisionKind.Skipped,
          reason: ownCapReason(state.ownStarts.own, state.ownStarts.total),
          ...of(item),
        })
        skipped++
        continue
      }
      const previous = item.reason
      const { decision, lines } = await startCheck(item, github, live, state, state.started, at)
      if (item.reason !== previous) rows.changed.add(item.issue)
      state.lines.push(...lines)
      if (decision.kind === DecisionKind.Dropped || decision.kind === DecisionKind.Waiting) {
        item.status = decision.kind === DecisionKind.Dropped
          ? QueueStatus.Dropped
          : QueueStatus.Waiting
        if (decision.kind === DecisionKind.Dropped) item.handoff = null
        item.reason = decision.reason
        item.waitsOn = decision.waitsOn
        rows.changed.add(item.issue)
        decide(decision)
        continue
      }
      if (decision.kind !== DecisionKind.Start && decision.kind !== DecisionKind.WouldStart) {
        decide(decision)
        skipped++
        continue
      }
      decide(decision)
      state.started.push(item)
      loadHeld?.letThrough.push(item.issue)
      starts++
      if (at.finishing) lastFinishing = item
      else newStarts++
    }
  }
  return { starts, skipped, capped: focusCapped || weightedCapped }
}

/** What {@link pass} knows of an item when it asks for its lead slot. */
interface Ahead {
  checks: Map<string, boolean>
  /** {@link mainHold} of each repository this pass read, an issue's or a merged PR's. */
  mains: Map<string, string | null>
  handoff: string | undefined
  /** The item finishes a merge ({@link mergeRunOf}). */
  direct: boolean
  finishing: boolean
  /** No project limit holds the item back (`MergeRun.after`). */
  passesLimit: boolean
  wake: ReturnType<Wakes[`woken`][`get`]>
  mergeRun: ReturnType<typeof mergeRunOf>
  /** The issue's ended runs, so its own claim or PR holds nothing ({@link coveredHold}). */
  ended: readonly EndedRun[]
}

/** Why `repo`'s main holds a close-out ({@link closeOutHold}), naming it; a failed read holds too. */
async function mainHold(github: GitHub, repo: string): Promise<string | null> {
  try {
    return closeOutHold(await github.mainCommits(repo), repo)
  } catch (error) {
    return `main of ${repo} could not be read: ${
      oneLine(error instanceof Error ? error.message : `${error}`)
    }`
  }
}

/**
 * The decision {@link pass} writes for `item` once it has a lead slot, and the pass's lines for
 * the reads that failed open; it changes nothing. In order: its issue read live
 * ({@link checkBeforeStart}), which may drop it, make it wait or skip it, or for a close-out
 * ({@link finishesAfterMerge}) the main of its repository and of each repository of its merged PRs
 * instead ({@link mainHold}), which may skip it; a pull request of its handoff with checks running;
 * a run in `slots` on its issue; a running run that works on it; the owner's hold on new work; else
 * `start` (its project is live) or `would_start`, with the merged-reference note.
 */
async function startCheck(
  item: QueueItem,
  github: GitHub,
  live: ReadonlySet<string>,
  state: PassState,
  slots: readonly Slot[],
  at: Ahead,
): Promise<{ decision: Decision; lines: string[] }> {
  const lines: string[] = []
  const skip = (reason: string) => ({
    decision: { kind: DecisionKind.Skipped, reason, ...of(item), waitsOn: [] },
    lines,
  })
  const ours = state.ours.has(item.issue)
  if (finishesAfterMerge(item)) {
    // The issue's repository, then each repository of its merged PRs.
    const repos = new Set([
      repoOf(item.issue),
      ...mergedRepos(item.handoff).map((repo) => repoOf(state.canon(`${repo}#1`))),
    ])
    for (const repo of repos) {
      let held = at.mains.get(repo)
      if (held === undefined) at.mains.set(repo, held = await mainHold(github, repo))
      if (held) return skip(held)
    }
  }
  // Its issue closed with the merge, and the run only does the steps after it.
  const checked = finishesAfterMerge(item) ? { stale: false } : await checkBeforeStart(
    github,
    state.conditions,
    item,
    ours,
    state.now,
    at.direct || finishesStuckMerge(item),
    state.facts,
  )
  // One merged PR may have closed the issue while the steps of another are still left.
  const closed = `kind` in checked && checked.reason === `closed` && finishesStuckMerge(item)
  const found = closed ? { stale: false } : checked
  if (`kind` in found) {
    const waitsOn = found.kind === DecisionKind.Skipped ? [] : found.waitsOn ?? []
    return { decision: { kind: found.kind, reason: found.reason, ...of(item), waitsOn }, lines }
  }
  // A parked item whose pipeline still runs can only wait, so it takes no slot and no cap place.
  const pending = at.handoff ? await github.pendingChecks(at.handoff, at.checks, state.signal) : []
  if (pending.length > 0) return skip(`${CHECKS_RUNNING} ${pending.join(`, `)}`)
  // A continuation decided earlier in the pass works on its issue as a running run does.
  const mine = item.issue.toLowerCase()
  const taken = slots.find((slot) => slot.issue?.toLowerCase() === mine)
  if (taken?.issue) return skip(anotherRunWorks(taken.issue))
  const overlap = await state.overlap(item.issue)
  if (overlap) return skip(overlap)
  // New work on a live project only: a run that continues a handoff or a merge is past this.
  const fresh = live.has(item.project) && at.handoff === undefined && !at.direct
  const ownerHeld = fresh ? await ownerHold(github, item.issue) : null
  if (ownerHeld?.line) lines.push(ownerHeld.line)
  if (ownerHeld?.reason) return skip(ownerHeld.reason)
  const covered = fresh ? await coveredHold(github, item.issue, at.ended, state.now) : null
  if (covered?.line) lines.push(covered.line)
  if (covered?.reason) return skip(covered.reason)
  const stale = state.stale.has(item.issue) || found.stale
  const why = startReason(item, stale, wokenReason(at.wake) ?? landedReason(item)) +
    (found.resume ? `. Continue on the branch of ${found.resume} if still open.` : ``)
  const { line, reason } = await referencedReason(fresh, github, item.issue, why)
  if (line) lines.push(line)
  const cause = followUpCause(at.mergeRun, at.handoff)
  const decision: Decision = {
    kind: live.has(item.project) ? DecisionKind.Start : DecisionKind.WouldStart,
    reason,
    ...of(item),
    waitsOn: [],
    ...(at.finishing ? { finishing: true } : {}),
    ...(cause ? { cause } : {}),
    ...(stale ? { stale } : {}),
    ...(at.passesLimit ? { mergeRun: true } : {}),
  }
  return { decision, lines }
}
