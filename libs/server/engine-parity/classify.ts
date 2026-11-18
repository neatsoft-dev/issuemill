/**
 * Marks each queue difference of the shadow report explained or unexplained (docs/engine-parity.md,
 * "The queue"). Pure: the report and the day's decision rows come in, the lines go out.
 *
 * @module
 */
import { DecisionKind } from "@server/engine-queue/queue.ts"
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
  /** Explained: the new engine's pass before the start was held for load; the old was not. */
  NewEngineHeld = 13,
  /** Explained: the old engine held its tick for load around the moment the new engine chose. */
  OldEngineHeld = 14,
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

/** How far apart a hold and a start can belong together: the usual spacing of passes, 5 minutes. */
export const HOLD_MOMENT_MS = 5 * 60_000

/** A queue item's or a parked continuation's skip in a held pass (`tick.ts`, `parked.ts`). */
const HOLD_SKIP = /^(continue \S+: )?held: /

const EXPLAINED = [
  Cause.SlotTakenFirst,
  Cause.CeilingTakenFirst,
  Cause.AlreadyRunning,
  Cause.MergedInCode,
  Cause.SlotsFreedTogether,
  Cause.NewEngineHeld,
  Cause.OldEngineHeld,
]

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

/**
 * The cause of an issue only the old engine started, from the new engine's latest pass at or before
 * the start (`latestTick`). The decision its line names (`newDecision`: the issue's latest row at or
 * before the start, else that pass's stop) counts only when it is from that pass; else the pass's
 * own stop is read. Skipped for its project's slot with no other such skip of the project ranked
 * ahead in that pass, or stopped by the overall ceiling, is explained: the old engine took the free
 * slot before the new engine's next pass. With such skips ahead, it is explained only when the old
 * engine started each of them between the pass and this start (`oldStarts`: every old start per
 * issue, ISO): several slots freed at once.
 */
function onlyOldCause(
  line: ReportLine,
  project: string,
  byTick: Map<string, DecisionRow[]>,
  latestTick: string | undefined,
  oldStarts: Map<string, string[]>,
): { cause: Cause; detail: string | null } {
  const decision = line.newDecision
  if (!decision) return { cause: Cause.NoDecisionRow, detail: null }
  if (latestTick !== undefined && decision.tickId !== latestTick) {
    // A later pass wrote no row on the issue: it stopped before the queue, or never reached it.
    const stop = (byTick.get(latestTick) ?? []).find((row) =>
      row.kind === DecisionKind.Stopped && row.issue === null &&
      (row.project === null || row.project === project)
    )
    if (!stop) return { cause: Cause.NotInLatestPass, detail: null }
    return noSlotIn(stop.reason, stop.project) === NoSlot.Ceiling
      ? { cause: Cause.CeilingTakenFirst, detail: null }
      : { cause: Cause.NewEngineStopped, detail: stop.reason }
  }
  // A ceiling stops the pass before its first item, so no item of that tick ranks ahead.
  if (decision.kind === DecisionKind.Stopped && decision.noSlot === NoSlot.Ceiling) {
    return { cause: Cause.CeilingTakenFirst, detail: null }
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
  row.kind === DecisionKind.WouldStart || row.kind === DecisionKind.WouldContinue ||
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
 * day's rows the report was built from, `holds` the load holds around that day.
 */
export function classifyQueue(
  report: Report,
  decisions: readonly DecisionRow[],
  holds: LoadHolds,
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
      const { cause, detail } = onlyOldCause(line, project, byTick, tick, oldStarts)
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
  [Cause.NewEngineHeld]:
    `the new engine's pass before the start was held for load; the old was not`,
  [Cause.OldEngineHeld]: `the old engine held its tick for load when the new engine chose it`,
}

/** The cause of `line` in words, naming the issue ranked ahead or the stop's reason. */
export const causeText = (line: QueueLine) =>
  line.detail ? `${CAUSES[line.cause]} ${line.detail}` : CAUSES[line.cause]
