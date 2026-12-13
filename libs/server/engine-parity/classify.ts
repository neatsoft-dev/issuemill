/**
 * Marks each queue difference of the shadow report explained or unexplained (docs/engine-parity.md,
 * "The queue"). Pure: the report, the day's decision rows, the load holds and the mirrored releases
 * come in, the lines go out.
 *
 * @module
 */
import { GATE_SOURCE } from "@server/engine-queue/gate-sweep.ts"
import {
  anotherRunWorks,
  CHECKS_RUNNING,
  CONTINUE_KINDS,
  DecisionKind,
  isWaitInQueue,
  oldQueueHolds,
  RELEASING,
  START_KINDS,
  WATCHING,
} from "@server/engine-queue/queue.ts"
import { NoSlot, noSlotIn } from "@server/engine-queue/room.ts"
import type { DecisionRow, Report, ReportLine } from "@server/engine-queue/shadow-report.ts"

/** Why one engine chose an issue the other did not. */
export enum Cause {
  /** Explained: first in line for its project's slot; the old engine took it first. */
  SlotTakenFirst = 1,
  /** Explained: the overall ceiling held the pass; the old engine took the freed slot first. */
  CeilingTakenFirst = 2,
  /** Explained: the old engine was running the issue when the new engine chose it. */
  AlreadyRunning = 3,
  /** Unexplained: skipped for its project's slot, with an issue ranked ahead of it. */
  RankedBehind = 4,
  /** Unexplained: the new engine has no row on the issue nor a stop before the start. */
  NoDecisionRow = 5,
  /** Unexplained: the new engine's latest row is some other decision. */
  OtherDecision = 6,
  /** Unexplained: the old engine was not running the issue. */
  NotRunning = 7,
  /** Unexplained: the new engine's latest pass before the start stopped, not at the ceiling. */
  NewEngineStopped = 8,
  /** Unexplained: the new engine's latest pass before the start has no row on the issue. */
  NotInLatestPass = 9,
  /** Explained: a gate-sweep start of a PR the old engine merges in code, without a run. */
  MergedInCode = 10,
  /**
   * Explained: skipped for its project's slot behind other such skips, and the old engine started
   * every one of them between the pass and this start: several slots freed at once.
   */
  SlotsFreedTogether = 11,
  /**
   * Explained: skipped as watching a pipeline or waiting in the old queue, or waiting in the new
   * queue with later rows that show it free to run, or no later row at all ({@link stillHeld}); the
   * old engine saw the condition met before the new engine's next pass.
   */
  WokenFirst = 12,
  /** Explained: the new engine's pass before the start was held for load; the old was not. */
  NewEngineHeld = 13,
  /** Explained: the old engine held its tick for load around the moment the new engine chose. */
  OldEngineHeld = 14,
  /**
   * Explained: its release ended just before the old start, and the mirror had not copied the end
   * when the new engine's latest pass ran. That pass skipped the issue for the release
   * ({@link releaseEndedFirst}), or wrote no row on it because the new queue still held it closed
   * and one of its releases reopened it unseen by that pass ({@link reopenedUnseen}): the old engine
   * reopens an issue when its release fails, or finishes with after-steps.
   */
  ReleaseEndedFirst = 15,
}

/** One held tick of the old engine. */
export interface OldHold {
  at: Date
  /** What the held tick still started: issue refs and `continue <run id>` labels. */
  letThrough: string[]
}

/** The load holds of both engines around one day. */
export interface LoadHolds {
  /** The tick ids of the new engine's held passes. */
  newTicks: ReadonlySet<string>
  old: readonly OldHold[]
}

/** One release the mirror holds, with the first pass that saw it `failed`. */
export interface ParityRelease {
  issue: string
  stage: string
  createdAt: Date
  updatedAt: Date
  /** When the tick first wrote `release of <repo> reached failed` for it, else `null`. */
  failedSeenAt: Date | null
  /** When the tick first wrote `release of <repo> reached done` for it, else `null`. */
  doneSeenAt: Date | null
  /** Whether the old engine hands the issue back to a lead run once the release is `done`. */
  hasAfterSteps: boolean
}

/** How far apart a hold and a start can belong together: the usual spacing of passes, 5 minutes. */
export const HOLD_MOMENT_MS = 5 * 60_000

/** How long the mirror can lag behind the old engine. */
export const MIRROR_LAG_MS = 5 * 60_000

/** How long after a release fails a pass first sees it: the mirror's 5 minutes, passes up to 10. */
export const RELEASE_SEEN_MS = 15 * 60_000

/** A queue item's or a parked continuation's skip in a held pass (`tick.ts`, `parked.ts`). */
const HOLD_SKIP = /^(continue \S+: )?held: /

/** The stops of a pass that walked its whole queue and was not held (`passEnd` in `tick.ts`). */
const QUEUE_WALKED = /^(no queued item|\d+ queued item\(s\) skipped, none started)$/

const EXPLAINED = [
  Cause.SlotTakenFirst,
  Cause.CeilingTakenFirst,
  Cause.AlreadyRunning,
  Cause.MergedInCode,
  Cause.SlotsFreedTogether,
  Cause.WokenFirst,
  Cause.NewEngineHeld,
  Cause.OldEngineHeld,
  Cause.ReleaseEndedFirst,
]

/** The skips that end when a condition is met: the new engine sees it at its next pass. */
const WAKE_SKIPS = [WATCHING, oldQueueHolds(`waiting`)]

/** One queue difference, classified. */
export interface QueueLine extends ReportLine {
  project: string
  /** Which engine alone chose the issue. */
  only: `old` | `new`
  cause: Cause
  explained: boolean
  /**
   * For {@link Cause.RankedBehind}: the first issue ranked ahead in the same tick that the old
   * engine did not start between that pass and this start. For
   * {@link Cause.NewEngineStopped}: the stop's reason.
   */
  detail: string | null
}

/** Whether `a` comes before `b` in a pass: by rank, then by issue, as the tick orders its queue. */
const ahead = (a: DecisionRow, b: { rank: number | null; issue: string }) =>
  a.rank !== null && b.rank !== null &&
  (a.rank < b.rank || a.rank === b.rank && (a.issue ?? ``).localeCompare(b.issue) < 0)

/** Whether `row` shows the new engine still holding its issue behind a blocker. */
const holdsItem = (row: DecisionRow) =>
  row.kind === DecisionKind.Waiting ||
  row.kind === DecisionKind.Skipped && isWaitInQueue(row.reason)

/**
 * Whether `row` shows its issue free to run: the tick's `check()` found no open blocker, or the item
 * finishes a merge, which no blocker holds, so `check()` read none. An allow-list: any other
 * reason, a future one included, says nothing. The gate sweep starts without `check()`.
 */
const clearsItem = (row: DecisionRow) =>
  START_KINDS.includes(row.kind)
    ? !row.reason.startsWith(GATE_SOURCE)
    : row.kind === DecisionKind.Skipped && (row.reason.startsWith(`${CHECKS_RUNNING} `) ||
      row.reason === anotherRunWorks(row.issue ?? ``))

/**
 * Whether the new engine's rows on an issue after the old start (`later`, oldest first) leave its
 * blockers unproven clear. The oldest pass with a row that reflects the blockers decides, and in
 * that pass a hold wins over a clear row. With no such pass, any row left means nothing proved the
 * blocker cleared; no row at all shows no disagreement.
 */
function stillHeld(later: readonly DecisionRow[]): boolean {
  const deciding = later.find((row) => holdsItem(row) || clearsItem(row))
  if (!deciding) return later.length > 0
  return later.some((row) => row.tickId === deciding.tickId && holdsItem(row))
}

/**
 * The time `release` ended by `start`, else `null`. `done` and `failed` are a row's last write at
 * that stage, so `updatedAt` is the end. `failed` later moves to `resolved`, which rewrites
 * `updatedAt`, so a `resolved` row updated after the start counts by the first pass that saw it
 * `failed`, when that pass came within {@link RELEASE_SEEN_MS} after the start.
 */
function releaseEnd(release: ParityRelease, start: number): number | null {
  const updated = release.updatedAt.getTime()
  if ([`done`, `failed`, `resolved`].includes(release.stage) && updated <= start) return updated
  if (release.stage !== `resolved` || !release.failedSeenAt) return null
  const seen = release.failedSeenAt.getTime()
  return seen >= start && seen <= start + RELEASE_SEEN_MS ? seen : null
}

/** The releases of `issue` that existed by `start`. */
const releasesBy = (issue: string, start: number, releases: readonly ParityRelease[]) =>
  releases.filter((release) => release.issue === issue && release.createdAt.getTime() <= start)

/**
 * Whether the issue's releases explain an old `start` after a pass at `passAt` skipped it for one:
 * it had a release by then, each had ended by then, and one ended no earlier than
 * {@link MIRROR_LAG_MS} before the pass, so the mirror may not have copied that end yet.
 */
function releaseEndedFirst(
  issue: string,
  passAt: number,
  start: number,
  releases: readonly ParityRelease[],
): boolean {
  const ends = releasesBy(issue, start, releases).map((release) => releaseEnd(release, start))
  const ended = ends.filter((end) => end !== null)
  return ended.length === ends.length && ended.some((end) => end >= passAt - MIRROR_LAG_MS)
}

/** Whether `row` is a stop of a whole pass that reaches `project`. */
const stopsProject = (row: DecisionRow, project: string) =>
  row.kind === DecisionKind.Stopped && row.issue === null &&
  (row.project === null || row.project === project)

/**
 * Whether `release` reopened its issue where the pass at `passAt` could not see it. A `failed`
 * release, or a `done` one with after-steps, reopens at its `updatedAt`, which must lie between
 * {@link MIRROR_LAG_MS} before the pass and the `start`, and no pass up to this one may have recorded
 * that end; a `done` one without after-steps leaves the issue closed. A `resolved` release reopened when it failed, and moving on to `resolved` reopens
 * nothing: the first pass that saw it `failed` must come after this pass, and within
 * {@link RELEASE_SEEN_MS} after the start. Only when no pass ever saw it `failed` does its
 * `updatedAt` stand in, inside the same window as the other two.
 */
function reopensUnseen(release: ParityRelease, passAt: number, start: number): boolean {
  const updated = release.updatedAt.getTime()
  const inLag = updated >= passAt - MIRROR_LAG_MS && updated <= start
  const unseen = (seen: Date | null) => seen === null || seen.getTime() > passAt
  if (release.stage === `failed`) return inLag && unseen(release.failedSeenAt)
  if (release.stage === `done`) {
    return release.hasAfterSteps && inLag && unseen(release.doneSeenAt)
  }
  if (release.stage !== `resolved`) return false
  if (!release.failedSeenAt) return inLag
  const seen = release.failedSeenAt.getTime()
  return seen > passAt && seen <= start + RELEASE_SEEN_MS
}

/**
 * Whether the old engine reopened the issue of `line` unseen by the new engine's latest pass
 * (`passRows`): that pass wrote no row on the issue and walked its queue rather than stopping before
 * it or for load, every release of the issue had ended by the start, and at least one of them
 * {@link reopensUnseen reopened it}.
 */
function reopenedUnseen(
  line: ReportLine,
  project: string,
  passRows: readonly DecisionRow[],
  releases: readonly ParityRelease[],
): boolean {
  if (!passRows.length || passRows.some((row) => row.issue === line.issue)) return false
  if (passRows.some((row) => stopsProject(row, project) && !QUEUE_WALKED.test(row.reason))) {
    return false
  }
  const start = new Date(line.oldAt ?? ``).getTime()
  const passAt = passRows[0].at.getTime()
  const own = releasesBy(line.issue, start, releases)
  return own.every((release) => releaseEnd(release, start) !== null) &&
    own.some((release) => reopensUnseen(release, passAt, start))
}

/**
 * The cause of an issue only the old engine started, from the new engine's latest pass at or before
 * the start (`latestTick`). An issue that pass has no row on, reopened by its release's end, is
 * explained first ({@link reopenedUnseen}), whatever older row its line names. The decision its line
 * names (`newDecision`: the issue's latest row at or before the start, else that pass's stop) counts
 * only when it is from that pass; else the pass's own stop is read. Skipped for its project's slot
 * with no other such skip of the project ranked
 * ahead in that pass, or stopped by the overall ceiling, is explained: the old engine took the free
 * slot before the new engine's next pass. With such skips ahead, it is explained only when the old
 * engine started each of them between the pass and this start (`oldStarts`: every old start per
 * issue, ISO): several slots freed at once. Skipped for exactly a reason of {@link WAKE_SKIPS} is
 * explained too: the old engine saw the condition before the new engine's next pass. So is a skip
 * for a wait in the new queue ({@link isWaitInQueue}), unless the issue's rows after the start
 * leave it {@link stillHeld} (`heldLater`): then nothing shows the new engine agrees that the
 * condition was met. A skip for {@link RELEASING} is explained only when {@link releaseEndedFirst}
 * holds.
 */
function onlyOldCause(
  line: ReportLine,
  project: string,
  byTick: Map<string, DecisionRow[]>,
  latestTick: string | undefined,
  heldLater: boolean,
  oldStarts: Map<string, string[]>,
  releases: readonly ParityRelease[],
): { cause: Cause; detail: string | null } {
  if (reopenedUnseen(line, project, byTick.get(latestTick ?? ``) ?? [], releases)) {
    return { cause: Cause.ReleaseEndedFirst, detail: null }
  }
  const decision = line.newDecision
  if (!decision) return { cause: Cause.NoDecisionRow, detail: null }
  if (latestTick !== undefined && decision.tickId !== latestTick) {
    // A later pass wrote no row on the issue: it stopped before the queue, or never reached it.
    const stop = (byTick.get(latestTick) ?? []).find((row) => stopsProject(row, project))
    if (!stop) return { cause: Cause.NotInLatestPass, detail: null }
    return noSlotIn(stop.reason, stop.project) === NoSlot.Ceiling
      ? { cause: Cause.CeilingTakenFirst, detail: null }
      : { cause: Cause.NewEngineStopped, detail: stop.reason }
  }
  // A ceiling stops the pass before its first item, so no item of that tick ranks ahead.
  if (decision.kind === DecisionKind.Stopped && decision.noSlot === NoSlot.Ceiling) {
    return { cause: Cause.CeilingTakenFirst, detail: null }
  }
  const wokenFirst = decision.kind === DecisionKind.Skipped &&
    (byTick.get(decision.tickId) ?? []).some((row) =>
      row.issue === line.issue && row.kind === DecisionKind.Skipped &&
      WAKE_SKIPS.includes(row.reason)
    )
  if (wokenFirst) return { cause: Cause.WokenFirst, detail: null }
  const waitedInQueue = decision.kind === DecisionKind.Skipped &&
    (byTick.get(decision.tickId) ?? []).some((row) =>
      row.issue === line.issue && row.kind === DecisionKind.Skipped &&
      isWaitInQueue(row.reason)
    )
  if (waitedInQueue) {
    return { cause: heldLater ? Cause.OtherDecision : Cause.WokenFirst, detail: null }
  }
  const skippedForRelease = decision.kind === DecisionKind.Skipped &&
    (byTick.get(decision.tickId) ?? []).some((row) =>
      row.issue === line.issue && row.kind === DecisionKind.Skipped && row.reason === RELEASING
    )
  const start = new Date(line.oldAt ?? ``).getTime()
  if (
    skippedForRelease &&
    releaseEndedFirst(line.issue, new Date(decision.at).getTime(), start, releases)
  ) {
    return { cause: Cause.ReleaseEndedFirst, detail: null }
  }
  if (decision.kind !== DecisionKind.Skipped || decision.noSlot !== NoSlot.Project) {
    return { cause: Cause.OtherDecision, detail: null }
  }
  const aheadSkips = (byTick.get(decision.tickId) ?? []).filter((row) =>
    row.kind === DecisionKind.Skipped && row.issue !== null && row.issue !== line.issue &&
    row.project === decision.project && noSlotIn(row.reason, row.project) === NoSlot.Project &&
    ahead(row, { rank: decision.rank, issue: line.issue })
  )
  if (!aheadSkips.length) return { cause: Cause.SlotTakenFirst, detail: null }
  // ISO times of one format compare as strings.
  const from = new Date(decision.at).toISOString()
  const to = line.oldAt ?? ``
  const unstarted = aheadSkips.find((row) =>
    !(oldStarts.get(row.issue ?? ``) ?? []).some((t) => t >= from && t <= to)
  )
  return unstarted
    ? { cause: Cause.RankedBehind, detail: unstarted.issue }
    : { cause: Cause.SlotsFreedTogether, detail: null }
}

/** Whether `row` shows the new engine chose its issue, or only waited for a lead slot. */
const startable = (row: DecisionRow) =>
  START_KINDS.includes(row.kind) || CONTINUE_KINDS.includes(row.kind) ||
  row.kind === DecisionKind.Skipped && noSlotIn(row.reason, row.project) !== null

/**
 * Whether the new engine would have started `issue` but for the hold, read from the issue's latest
 * pass before `heldAt` that was not held (`byTime`: the day's rows, oldest first). A pass can write
 * several rows on one issue, so each must be {@link startable}. With no such pass that day the
 * report cannot prove the issue was startable, so the answer is no.
 */
function startableBeforeHold(
  issue: string,
  heldAt: Date,
  byTime: readonly DecisionRow[],
  heldTicks: ReadonlySet<string>,
): boolean {
  const earlier = byTime.filter((row) =>
    row.issue === issue && row.at.getTime() < heldAt.getTime() && !heldTicks.has(row.tickId)
  )
  const latest = earlier.at(-1)?.at.getTime()
  return latest !== undefined &&
    earlier.filter((row) => row.at.getTime() === latest).every(startable)
}

/**
 * Whether the load hold explains an issue only the old engine started: the new engine's latest pass
 * before the start (`latestTick`) was held, wrote at least one row on the issue, all of them hold
 * skips, the issue was startable but for the hold ({@link startableBeforeHold}), and the old engine
 * was not held for this start itself. With no row the hold explains nothing: the issue was not
 * queued, or the pass ended before reaching it. A held pass writes its hold skip
 * before the checks that would have stopped the item anyway, such as the old queue holding it
 * `waiting`, so that skip alone does not prove the hold caused the difference.
 */
function newEngineHeld(
  line: ReportLine,
  byTick: Map<string, DecisionRow[]>,
  byTime: readonly DecisionRow[],
  latestTick: string | undefined,
  holds: LoadHolds,
): boolean {
  if (latestTick === undefined || !holds.newTicks.has(latestTick)) return false
  const rows = (byTick.get(latestTick) ?? []).filter((row) => row.issue === line.issue)
  const onlyHeld = rows.length > 0 &&
    rows.every((row) => row.kind === DecisionKind.Skipped && HOLD_SKIP.test(row.reason))
  if (!onlyHeld) return false
  if (!startableBeforeHold(line.issue, rows[0].at, byTime, holds.newTicks)) return false
  const start = new Date(line.oldAt ?? ``).getTime()
  // A `continue ` label names a run, not an issue: it may be this start, so it cannot explain it.
  return !holds.old.some(({ at, letThrough }) =>
    at.getTime() >= start - HOLD_MOMENT_MS && at.getTime() <= start &&
    letThrough.some((label) => label === line.issue || label.startsWith(`continue `))
  )
}

/**
 * Whether the load hold explains an issue only the new engine chose: it is no gate-sweep choice
 * (neither engine's hold stops the gate sweep), its pass was not held (a held pass that let a
 * finishing run through differs by rule, not by sampling), and the old engine held a tick within
 * {@link HOLD_MOMENT_MS} of the choice without letting this issue through.
 */
function oldEngineHeld(line: ReportLine, tick: string | undefined, holds: LoadHolds): boolean {
  if (line.newGateSweep) return false
  if (tick !== undefined && holds.newTicks.has(tick)) return false
  const chosen = new Date(line.newAt ?? ``).getTime()
  return holds.old.some(({ at, letThrough }) =>
    Math.abs(at.getTime() - chosen) <= HOLD_MOMENT_MS && !letThrough.includes(line.issue)
  )
}

/**
 * Every `onlyOld` and `onlyNew` line of `report`, per project, with its cause. `decisions` are the
 * day's rows the report was built from, `holds` the load holds around that day, `releases` every
 * release the mirror holds.
 */
export function classifyQueue(
  report: Report,
  decisions: readonly DecisionRow[],
  holds: LoadHolds,
  releases: readonly ParityRelease[],
): QueueLine[] {
  const byTick = new Map<string, DecisionRow[]>()
  for (const row of decisions) byTick.set(row.tickId, [...byTick.get(row.tickId) ?? [], row])
  // The best-ranked row first, so `find` names the issue first in line.
  for (const rows of byTick.values()) {
    rows.sort((a, b) =>
      (a.rank ?? Infinity) - (b.rank ?? Infinity) || (a.issue ?? ``).localeCompare(b.issue ?? ``)
    )
  }
  // A tick writes all its rows at one time, so the latest row at or before a time names its pass.
  const byTime = [...decisions].sort((a, b) => a.at.getTime() - b.at.getTime())
  const latestTick = (iso: string) =>
    byTime.findLast((row) => row.at.getTime() <= new Date(iso).getTime())?.tickId
  // A pass that stopped before the queue wrote no row on the issue, so it says nothing about it.
  const rowsAfter = (iso: string, issue: string) =>
    byTime.filter((row) => row.at.getTime() > new Date(iso).getTime() && row.issue === issue)
  const oldStarts = new Map<string, string[]>()
  for (const { both, onlyOld } of report.projects) {
    for (const line of [...both, ...onlyOld]) oldStarts.set(line.issue, line.oldStartedAt)
  }
  const out: QueueLine[] = []
  const add = (
    project: string,
    only: `old` | `new`,
    line: ReportLine,
    cause: Cause,
    detail: string | null,
  ) => out.push({ ...line, project, only, cause, explained: EXPLAINED.includes(cause), detail })
  for (const { project, onlyOld, onlyNew } of report.projects) {
    for (const line of onlyOld) {
      const tick = latestTick(line.oldAt ?? ``)
      if (newEngineHeld(line, byTick, byTime, tick, holds)) {
        add(project, `old`, line, Cause.NewEngineHeld, null)
        continue
      }
      const { cause, detail } = onlyOldCause(
        line,
        project,
        byTick,
        tick,
        stillHeld(rowsAfter(line.oldAt ?? ``, line.issue)),
        oldStarts,
        releases,
      )
      add(project, `old`, line, cause, detail)
    }
    for (const line of onlyNew) {
      const cause = line.oldRunningSince
        ? Cause.AlreadyRunning
        : line.oldMergedInCode
        ? Cause.MergedInCode
        : oldEngineHeld(line, latestTick(line.newAt ?? ``), holds)
        ? Cause.OldEngineHeld
        : Cause.NotRunning
      add(project, `new`, line, cause, null)
    }
  }
  return out
}

/** Each cause in words, for the report. */
export const CAUSES: Record<Cause, string> = {
  [Cause.SlotTakenFirst]:
    `first in line for its project's lead slot; the old engine took the free slot before the new engine's next pass`,
  [Cause.CeilingTakenFirst]:
    `the overall ceiling held the pass; the old engine took the freed slot before the new engine's next pass`,
  [Cause.AlreadyRunning]: `the old engine was already running it`,
  [Cause.RankedBehind]: `skipped for its project's lead slot, ranked behind`,
  [Cause.NoDecisionRow]: `the new engine has no decision row for it`,
  [Cause.OtherDecision]: `the new engine's latest decision on it was not a skip for a lead slot`,
  [Cause.NotRunning]: `the old engine was not running it`,
  [Cause.NewEngineStopped]: `the new engine's latest pass before the start stopped:`,
  [Cause.NotInLatestPass]: `the new engine's latest pass before the start has no row for it`,
  [Cause.MergedInCode]: `a gate-sweep start of a PR the old engine merges in code, without a run`,
  [Cause.SlotsFreedTogether]:
    `several slots freed at once; the old engine started the issues ranked ahead too, before this one`,
  [Cause.WokenFirst]:
    `the condition it waited on was met; the old engine saw it before the new engine's next pass`,
  [Cause.NewEngineHeld]:
    `the new engine's pass before the start was held for load; the old was not`,
  [Cause.OldEngineHeld]: `the old engine held its tick for load when the new engine chose it`,
  [Cause.ReleaseEndedFirst]:
    `its release ended just before the old start; the new engine's latest pass had not seen that yet`,
}

/** The cause of `line` in words, naming the issue ranked ahead or the stop's reason. */
export const causeText = (line: QueueLine) =>
  line.detail ? `${CAUSES[line.cause]} ${line.detail}` : CAUSES[line.cause]
