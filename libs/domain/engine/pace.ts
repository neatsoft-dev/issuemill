/**
 * How far an account lags behind its weekly quota (spy4x/ringmaster#566): the ranking prefers,
 * among projects it otherwise ranks alike, the one whose account would lose the most unused
 * quota at the weekly reset (docs/queue-limits.md, "The ranking"). Pure.
 *
 * @module
 */
import type { AccountWeek } from "./account.ts"
import { WEEK_MS } from "./limit-hold.ts"

const HOUR_MS = 3600_000

/** One promotion interval whose multiplier makes each hour cost `1 / multiplier` charge-hours. */
export interface PacePromotion {
  start: Date
  end: Date
  multiplier: number
}

/** Optional adjustments to {@link weeklyPace}'s window and charge rate. */
export interface WeeklyPaceOptions {
  /** Confirmed refill time inside the current week; shortens the window start. */
  refillAt?: Date | null
  /** Non-provider-adjusted promotion intervals overlapping the current window. */
  promotions?: readonly PacePromotion[]
}

/** What a confirmed refill and promotions make of a weekly window at one moment. */
export interface WeekCharge {
  /** The percent an even pace would have used by now, 0 to 100. */
  expected: number
  /** Hours left before the reset, an hour under a promotion counting `1 / multiplier`. */
  remaining: number
}

/**
 * The {@link WeekCharge} of the window ending at `resetsAt`, flat over 168 hours without `options`.
 * `null` when the reset is unknown, at or before `now` (the window has reset) or more than a week
 * ahead (implausible), when `options.refillAt` is invalid or in the future, or when overlapping
 * promotions disagree on their multiplier.
 */
export function weekCharge(
  resetsAt: Date | null,
  now: Date,
  options?: WeeklyPaceOptions,
): WeekCharge | null {
  if (resetsAt === null) return null
  const resetMs = resetsAt.getTime()
  const nowMs = now.getTime()
  const left = resetMs - nowMs
  if (!(left > 0) || left > WEEK_MS) return null
  const weekStart = resetMs - WEEK_MS
  let windowStart = weekStart
  if (options?.refillAt != null) {
    const refillMs = options.refillAt.getTime()
    if (!Number.isFinite(refillMs) || refillMs > nowMs) return null
    windowStart = Math.max(weekStart, refillMs)
  }
  if (windowStart >= resetMs) return null

  const clipped: { start: number; end: number; multiplier: number }[] = []
  for (const promo of options?.promotions ?? []) {
    const start = promo.start.getTime()
    const end = promo.end.getTime()
    if (
      !Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
      !Number.isFinite(promo.multiplier) || promo.multiplier <= 1
    ) continue
    const s = Math.max(windowStart, start)
    const e = Math.min(resetMs, end)
    if (s < e) clipped.push({ start: s, end: e, multiplier: promo.multiplier })
  }

  if (clipped.length === 0) {
    const windowMs = resetMs - windowStart
    return { expected: (1 - left / windowMs) * 100, remaining: left / HOUR_MS }
  }

  const points = [
    ...new Set([windowStart, nowMs, resetMs, ...clipped.flatMap((p) => [p.start, p.end])]),
  ].sort((a, b) => a - b)

  let elapsedCharge = 0
  let remainingCharge = 0
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    if (!(a < b) || a < windowStart || b > resetMs) continue
    let multiplier = 1
    let seen = false
    for (const promo of clipped) {
      if (promo.start <= a && promo.end >= b) {
        if (seen && promo.multiplier !== multiplier) return null
        multiplier = promo.multiplier
        seen = true
      }
    }
    const chargeHours = (b - a) / HOUR_MS / multiplier
    if (b <= nowMs) elapsedCharge += chargeHours
    else remainingCharge += chargeHours
  }
  const totalCharge = elapsedCharge + remainingCharge
  if (!(totalCharge > 0) || !(remainingCharge > 0)) return null
  return { expected: (elapsedCharge / totalCharge) * 100, remaining: remainingCharge }
}

/**
 * The percent per hour (or per charge-hour under a promotion) an account must use to spend what is
 * left of its weekly quota before the reset, `(100 - weekly) / remaining`, when its use `weekly`
 * (percent) lags the even pace of the window ({@link weekCharge}); else 0, also when on or ahead of
 * that pace.
 *
 * A reading's percent only rises within one window, so a stored reading of any age still counts
 * while its reset `resetsAt` lies after `now`. It reads 0 when {@link weekCharge} is `null` or
 * `weekly` is no number. A `weekly` outside 0 to 100 is clamped, so the result is always finite.
 */
export function weeklyPace(
  weekly: number,
  resetsAt: Date | null,
  now: Date,
  options?: WeeklyPaceOptions,
): number {
  const charge = Number.isFinite(weekly) ? weekCharge(resetsAt, now, options) : null
  if (charge === null) return 0
  const used = Math.min(100, Math.max(0, weekly))
  return used < charge.expected ? (100 - used) / charge.remaining : 0
}

/**
 * The weekly window the Limits page shows for a stored reading `weekly` (percent) of any age, at
 * `now`: its reset, the percent left and {@link weeklyPace}. A reset already passed still shows, so
 * the page can say no run has read the new week; an unknown one, or one more than a week ahead,
 * gives `null`, as the ranking ignores them.
 */
export function accountWeek(weekly: number, resetsAt: Date | null, now: Date): AccountWeek | null {
  if (resetsAt === null || !(resetsAt.getTime() - now.getTime() <= WEEK_MS)) return null
  const used = Number.isFinite(weekly) ? Math.min(100, Math.max(0, weekly)) : 0
  return {
    resetsAt: resetsAt.toISOString(),
    left: Math.round(100 - used),
    pace: weeklyPace(weekly, resetsAt, now),
  }
}
