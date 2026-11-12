/**
 * Whether a run the old engine would start gets a lead slot now: the old engine's `noLeadRoom` and
 * `LEAD_ROOM` (`src/agent-run.ts`), over the mirror's running runs and what this pass would start.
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
}

/** Why the overall ceiling holds every start back, counting `started`, or `null` (also unset). */
export function ceilingFull(
  inputs: Pick<Inputs, `ceiling` | `running`>,
  started: readonly Slot[],
): string | null {
  const leads = inputs.running.filter((run) => run.lead).length + started.length
  return inputs.ceiling !== null && leads >= inputs.ceiling
    ? `${leads} of ${inputs.ceiling} lead runs are active overall`
    : null
}

/**
 * Why `slot` has no lead slot now, and whether that holds every run (`total`), or `null`. `items`
 * are the queue rows, `started` what this pass would start already.
 */
export function noLeadRoom(
  slot: Slot,
  items: Iterable<QueueItem>,
  inputs: Pick<Inputs, `ceiling` | `limits` | `running`>,
  started: readonly Slot[],
): { why: string; total: boolean } | null {
  const full = ceilingFull(inputs, started)
  if (full) return { why: full, total: true }
  const leads = [...inputs.running.filter((run) => run.lead), ...started]
  const mine = leads.filter((lead) => lead.project === slot.project).length
  if (slot.exclusive && mine > 0) {
    return { why: `waits for ${mine} running lead${mine === 1 ? `` : `s`} to finish`, total: false }
  }
  const isStarted = (h: QueueItem) =>
    started.some((s) => s.issue === h.issue) || inputs.running.some((r) => r.issue === h.issue)
  // spy4x/ringmaster#45: an exclusive item holds its project while queued or running. One that
  // never started holds back no other exclusive item, so two cannot wait on each other forever.
  const holders = [...items].filter((h) =>
    h.exclusive && h.project === slot.project && h.issue !== slot.issue &&
    (h.status === QueueStatus.Queued || h.status === QueueStatus.Waiting && isStarted(h)) &&
    (isStarted(h) || !slot.exclusive)
  ).sort((a, b) => a.rank - b.rank || a.issue.localeCompare(b.issue))
  if (holders.length > 0) {
    return {
      why: `${slot.project} runs alone: ${holders.map((h) => h.issue).join(`, `)}`,
      total: false,
    }
  }
  const limit = inputs.limits.get(slot.project) ?? 0
  if (mine >= limit && !isUnblock(slot.source)) {
    return { why: `${slot.project} has ${mine} of ${limit} lead runs`, total: false }
  }
  return null
}
