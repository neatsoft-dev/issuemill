import { expect } from "@std/expect"
import { compareWeek, QUOTA_GAP_MS, type WeekReading, WeekState } from "./quota-week.ts"

const NOW = new Date(`2026-12-30T12:00:00.000Z`)
const hours = (n: number) => new Date(NOW.getTime() + n * 3600_000)
const iso = (n: number) => hours(n).toISOString()

/** 40% used, read now, 42 of 168 hours before the reset: 75% of the plain week is gone. */
const reading: WeekReading = {
  at: iso(0),
  percent: 40,
  resetsAt: iso(42),
  refillAt: null,
  promotions: [],
}

Deno.test(`a current reading gives the week elapsed, the even pace and the percent per hour to use`, () => {
  expect(compareWeek(reading, NOW)).toEqual({
    state: WeekState.Current,
    elapsed: 75,
    expected: 75,
    pace: 60 / 42,
  })
})

Deno.test(`a confirmed refill moves the pace and leaves the week elapsed`, () => {
  // 14 hours into a window of 56: 25% expected, so 40% used is ahead.
  expect(compareWeek({ ...reading, refillAt: iso(-14) }, NOW))
    .toEqual({ state: WeekState.Current, elapsed: 75, expected: 25, pace: 0 })
})

Deno.test(`the same inputs follow a promotion past its end`, () => {
  // Double allowance for the week's last 42 hours but 21: those 21 hours cost half.
  const promotions = [{ start: iso(0), end: iso(21), multiplier: 2 }]
  const promoted = { ...reading, promotions }
  const before = compareWeek(promoted, NOW)
  expect(before.expected).toBeCloseTo(126 / 157.5 * 100)
  expect(before.pace).toBeCloseTo(60 / 31.5)
  const after = compareWeek({ ...promoted, at: iso(21) }, hours(21))
  expect(after.elapsed).toBe(87.5)
  expect(after.expected).toBeCloseTo(136.5 / 157.5 * 100)
  expect(after.pace).toBeCloseTo(60 / 21)
})

Deno.test(`conflicting promotions leave the pace unknown`, () => {
  expect(compareWeek({ ...reading, promotions: null }, NOW))
    .toEqual({ state: WeekState.Current, elapsed: 75, expected: null, pace: null })
})

Deno.test(`missing, stale and unknown-reset readings differ from a measured zero`, () => {
  const unknown = { elapsed: null, expected: null, pace: null }
  expect(compareWeek(null, NOW)).toEqual({ state: WeekState.Missing, ...unknown })
  for (const resetsAt of [null, iso(169)]) {
    expect(compareWeek({ ...reading, resetsAt }, NOW))
      .toEqual({ state: WeekState.ResetUnknown, ...unknown })
  }
  expect(compareWeek({ ...reading, percent: 0 }, NOW))
    .toEqual({ state: WeekState.Current, elapsed: 75, expected: 75, pace: 100 / 42 })
})

Deno.test(`a reading goes stale right after fifteen minutes, at its reset and when dated ahead`, () => {
  const state = (at: number, now: number, resetsAt: string | null = reading.resetsAt) =>
    compareWeek({ ...reading, at: new Date(at).toISOString(), resetsAt }, new Date(now)).state
  const now = NOW.getTime()
  expect(state(now - QUOTA_GAP_MS, now)).toBe(WeekState.Current)
  expect(state(now - QUOTA_GAP_MS - 1, now)).toBe(WeekState.Stale)
  expect(state(now - QUOTA_GAP_MS - 1, now, null)).toBe(WeekState.Stale)
  expect(state(now + 1, now)).toBe(WeekState.Stale)
  expect(compareWeek({ ...reading, at: iso(42) }, hours(42)))
    .toEqual({ state: WeekState.Stale, elapsed: null, expected: null, pace: null })
})
