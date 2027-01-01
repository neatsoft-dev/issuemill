/**
 * Whether a run the old engine would start gets a lead slot now: the old engine's `noLeadRoom` and
 * `LEAD_ROOM` (`src/agent-run.ts`), over both engines' running runs and what this pass would start.
 * Pure.
 *
 * @module
 */
import type { Inputs } from "./mirror.ts"
import { isUnblock, type QueueItem, QueueStatus } from "./queue.ts"

/** A run that takes a lead slot: a queue item, a continued parked run or a planning run. */
export interface Slot {
  project: string
  /** `owner/repo#n`, or `null` for a run on no issue. */
  issue: string | null
  exclusive: boolean
  source: string
  /** Whether it continues a parked run, which a queued exclusive item lets through. */
  continues?: true
}

/** Why a run had no lead slot, when a decision's reason says so: see {@link noSlotIn}. */
export enum NoSlot {
  /** Its project reached its limit or had no limit in the map. */
  Project = 1,
  /** The overall ceiling of lead runs was reached. */
  Ceiling = 2,
}

/** The reason of a run whose project is at its lead limit. */
export const projectFull = (project: string, leads: number, limit: number) =>
  `${project} has ${leads} of ${limit} lead runs`

const missingLimit = (project: string) => `no lead limit found for ${project}`

/** The reason of a pass the overall ceiling holds back. */
export const ceilingReached = (leads: number, ceiling: number) =>
  `${leads} of ${ceiling} lead runs are active overall`

/**
 * Whether `reason` is exactly one that {@link projectFull}, {@link missingLimit} (for `project`) or
 * {@link ceilingReached} builds, and which; else `null`. The numbers are read back and the reason
 * built again, so only a reason those functions made matches.
 */
export function noSlotIn(reason: string, project: string | null): NoSlot | null {
  const ceiling = /^(\d+) of (\d+) lead runs are active overall$/.exec(reason)
  if (ceiling && reason === ceilingReached(Number(ceiling[1]), Number(ceiling[2]))) {
    return NoSlot.Ceiling
  }
  if (project === null) return null
  if (reason === missingLimit(project)) return NoSlot.Project
  const prefix = `${project} has `
  if (!reason.startsWith(prefix)) return null
  const full = /^(\d+) of (\d+) lead runs$/.exec(reason.slice(prefix.length))
  return full && reason === projectFull(project, Number(full[1]), Number(full[2]))
    ? NoSlot.Project
    : null
}

/** Why the overall ceiling holds every start back, counting `started`, or `null` (also unset). */
export function ceilingFull(
  inputs: Pick<Inputs, `ceiling` | `running`>,
  started: readonly Slot[],
  reason = ceilingReached,
): string | null {
  const leads = inputs.running.filter((run) => run.lead).length + started.length
  return inputs.ceiling !== null && leads >= inputs.ceiling ? reason(leads, inputs.ceiling) : null
}

/**
 * The lower-cased refs `from` waits on, directly or through queued and waiting rows. A row of
 * another status can keep an old `waitsOn`, so the walk goes no further through it.
 */
function waitChain(from: QueueItem, rows: readonly QueueItem[]): Set<string> {
  const waits = new Map(
    rows.filter((h) => h.status === QueueStatus.Queued || h.status === QueueStatus.Waiting)
      .map((h) => [h.issue.toLowerCase(), h.waitsOn]),
  )
  const chain = new Set<string>()
  const work = [...from.waitsOn]
  while (work.length > 0) {
    const ref = work.pop()!.toLowerCase()
    if (chain.has(ref)) continue
    chain.add(ref)
    work.push(...waits.get(ref) ?? [])
  }
  return chain
}

/**
 * Why `slot` has no lead slot now, and whether that holds every run (`total`), or `null`. `items`
 * are the queue rows, `started` what this pass would start already. `mergeRun` is a run with
 * `merge_after` or a watch that passed, which no project limit holds back (the old `SKIPS_LIMIT`);
 * the ceiling and the exclusive items still do.
 */
export function noLeadRoom(
  slot: Slot,
  items: Iterable<QueueItem>,
  inputs: Pick<Inputs, `ceiling` | `limits` | `running`>,
  started: readonly Slot[],
  mergeRun = false,
): { why: string; total: boolean } | null {
  const full = ceilingFull(inputs, started)
  if (full) return { why: full, total: true }
  const leads = [...inputs.running.filter((run) => run.lead), ...started]
  const mine = leads.filter((lead) => lead.project === slot.project).length
  if (slot.exclusive && mine > 0) {
    return { why: `waits for ${mine} running lead${mine === 1 ? `` : `s`} to finish`, total: false }
  }
  // A queued item's `run_id` is a leftover of an earlier run, so it says nothing about now.
  const leftByRun = (h: QueueItem) =>
    h.runId !== null && (h.status === QueueStatus.Blocked || h.status === QueueStatus.Waiting)
  const isRunning = (h: QueueItem) =>
    started.some((s) => s.issue === h.issue) || inputs.running.some((r) => r.issue === h.issue)
  const isStarted = (h: QueueItem) =>
    h.status === QueueStatus.Claimed || leftByRun(h) || isRunning(h)
  // spy4x/ringmaster-prototype#45: an exclusive item holds its project while queued, claimed or running, and
  // while waiting or blocked after a run (the old `HOLDS_SQL`). One that never started holds back
  // no other exclusive item, so two cannot wait on each other forever.
  const rows = [...items]
  const others = rows.filter((h) =>
    h.exclusive && h.project === slot.project && h.issue !== slot.issue &&
    (h.status === QueueStatus.Queued || h.status === QueueStatus.Claimed ||
      h.status === QueueStatus.Waiting && isStarted(h) ||
      h.status === QueueStatus.Blocked && h.runId !== null)
  )
  // spy4x/issuemill#2227: a waiting one that is not running does not hold what it waits on, which
  // otherwise never starts. Then one that never started does not hold it either, as it may itself
  // be held by the waiting one. Nor does it hold a parked run's continuation, which goes first.
  const waiters = others.filter((h) =>
    h.status === QueueStatus.Waiting && !isRunning(h) && slot.issue !== null &&
    waitChain(h, rows).has(slot.issue.toLowerCase())
  )
  const holders = others.filter((h) =>
    !waiters.includes(h) &&
    (isStarted(h) || !slot.exclusive && !slot.continues && waiters.length === 0)
  ).sort((a, b) => a.rank - b.rank || a.issue.localeCompare(b.issue))
  if (holders.length > 0) {
    return {
      why: `${slot.project} runs alone: ${holders.map((h) => h.issue).join(`, `)}`,
      total: false,
    }
  }
  if (mergeRun || isUnblock(slot.source)) return null
  const limit = inputs.limits.get(slot.project)
  if (limit === undefined) return { why: missingLimit(slot.project), total: false }
  if (mine >= limit) return { why: projectFull(slot.project, mine, limit), total: false }
  return null
}
