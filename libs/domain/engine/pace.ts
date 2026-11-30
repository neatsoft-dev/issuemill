/**
 * How far an account lags behind its weekly quota (spy4x/ringmaster#566): the ranking prefers,
 * among projects it otherwise ranks alike, the one whose account would lose the most unused
 * quota at the weekly reset (docs/engine-queue.md, "The ranking"). Pure.
 *
 * @module
 */
import { WEEK_MS } from "./limit-hold.ts"

const HOUR_MS = 3600_000

/**
 * The percent per hour an account must use to spend what is left of its weekly quota before the
 * reset, `(100 - weekly) / hoursLeft`, when its use `weekly` (percent) lags the even pace of the
 * week (the share of the 168 hours already gone); else 0, also when on or ahead of that pace.
 *
 * A reading's percent only rises within one window, so a stored reading of any age still counts
 * while its reset `resetsAt` lies after `now`. It reads 0 when the reset is unknown (`null`), at or
 * before `now` (the window has reset and the reading is stale) or more than a week ahead
 * (implausible), and when `weekly` is no number. A `weekly` outside 0 to 100 is clamped, so the
 * result is always finite.
 */
export function weeklyPace(weekly: number, resetsAt: Date | null, now: Date): number {
  if (resetsAt === null || !Number.isFinite(weekly)) return 0
  const left = resetsAt.getTime() - now.getTime()
  if (!(left > 0) || left > WEEK_MS) return 0
  const used = Math.min(100, Math.max(0, weekly))
  const expected = (1 - left / WEEK_MS) * 100
  return used < expected ? (100 - used) / (left / HOUR_MS) : 0
}
