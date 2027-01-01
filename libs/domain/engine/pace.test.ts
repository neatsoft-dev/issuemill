import { expect } from "@std/expect"
import { accountWeek, weeklyPace } from "./pace.ts"

const NOW = new Date(`2026-11-30T06:43:00.000Z`)
const HOUR = 3600_000
const ahead = (hours: number) => new Date(NOW.getTime() + hours * HOUR)

Deno.test(`an unknown weekly reset gives no pace`, () => {
  expect(weeklyPace(10, null, NOW)).toBe(0)
})

Deno.test(`a weekly reset at or before now gives no pace, since the reading is stale`, () => {
  expect(weeklyPace(10, NOW, NOW)).toBe(0)
  expect(weeklyPace(10, ahead(-1), NOW)).toBe(0)
})

Deno.test(`a weekly reset more than a week ahead gives no pace`, () => {
  expect(weeklyPace(10, ahead(168.5), NOW)).toBe(0)
})

Deno.test(`a full weekly quota gives no pace`, () => {
  expect(weeklyPace(100, ahead(30), NOW)).toBe(0)
  expect(weeklyPace(120, ahead(30), NOW)).toBe(0)
})

Deno.test(`an account behind its pace must use what is left over the hours left`, () => {
  // 132 of 168 hours gone expects 78.6% used; 36% used leaves 64% for 36 hours.
  expect(weeklyPace(36, ahead(36), NOW)).toBeCloseTo(64 / 36)
})

Deno.test(`an account ahead of its pace gives no pace`, () => {
  // 116 of 168 hours gone expects 69% used; 78% is ahead.
  expect(weeklyPace(78, ahead(52), NOW)).toBe(0)
})

Deno.test(`an account exactly on its pace gives no pace`, () => {
  expect(weeklyPace(50, ahead(84), NOW)).toBe(0)
})

Deno.test(`a weekly percent that is no number gives no pace`, () => {
  expect(weeklyPace(NaN, ahead(36), NOW)).toBe(0)
})

Deno.test(`a negative weekly percent counts as nothing used`, () => {
  expect(weeklyPace(-5, ahead(36), NOW)).toBeCloseTo(100 / 36)
})

Deno.test(`the Limits week gives the reset, the percent left and the ranking's pace`, () => {
  expect(accountWeek(38, ahead(30), NOW)).toEqual({
    resetsAt: ahead(30).toISOString(),
    left: 62,
    pace: weeklyPace(38, ahead(30), NOW),
  })
  expect(accountWeek(38, ahead(30), NOW)?.pace).toBeGreaterThan(0)
})

Deno.test(`the Limits week keeps a reset already passed, with no pace`, () => {
  expect(accountWeek(38, ahead(-3), NOW)).toEqual({
    resetsAt: ahead(-3).toISOString(),
    left: 62,
    pace: 0,
  })
})

Deno.test(`the Limits week is none while the reset is unknown or more than a week ahead`, () => {
  expect(accountWeek(38, null, NOW)).toBe(null)
  expect(accountWeek(38, ahead(168.5), NOW)).toBe(null)
  expect(accountWeek(38, ahead(168), NOW)).not.toBe(null)
})

Deno.test(`a confirmed refill shortens the weekly window used for pace`, () => {
  // Refill 10 hours ago, reset in 10 hours: 20-hour window, 50% expected used.
  const refillAt = ahead(-10)
  const resetsAt = ahead(10)
  expect(weeklyPace(30, resetsAt, NOW, { refillAt })).toBeCloseTo(70 / 10)
  expect(weeklyPace(50, resetsAt, NOW, { refillAt })).toBe(0)
  expect(weeklyPace(60, resetsAt, NOW, { refillAt })).toBe(0)
})

Deno.test(`a future or invalid refill creates no urgency`, () => {
  expect(weeklyPace(10, ahead(10), NOW, { refillAt: ahead(1) })).toBe(0)
  expect(weeklyPace(10, ahead(10), NOW, { refillAt: new Date(NaN) })).toBe(0)
})

Deno.test(`an active double promotion increases remaining urgency by charge hours`, () => {
  // 100-hour window from refill: 50h elapsed at 1x (50 charge-hours), 50h left at 2x (25 charge-hours).
  // Total = 75 charge-hours, expected = 50/75 = 66.67%. 50% used leaves 50% over 25 charge-hours.
  const refillAt = ahead(-50)
  const resetsAt = ahead(50)
  const promotions = [{ start: NOW, end: resetsAt, multiplier: 2 }]
  expect(weeklyPace(50, resetsAt, NOW, { refillAt, promotions })).toBeCloseTo(50 / 25)
})

Deno.test(`an expired double promotion in the window prevents false urgency`, () => {
  // 100-hour window from refill: 50h elapsed at 2x (25 charge-hours), 50h left at 1x (50 charge-hours).
  // Total = 75 charge-hours, expected = 25/75 = 33.33%. 40% used is ahead of pace.
  const refillAt = ahead(-50)
  const resetsAt = ahead(50)
  const promotions = [{ start: refillAt, end: NOW, multiplier: 2 }]
  expect(weeklyPace(40, resetsAt, NOW, { refillAt, promotions })).toBe(0)
  expect(weeklyPace(40, resetsAt, NOW, { refillAt })).toBeGreaterThan(0)
})

Deno.test(`duplicate promotions count once and conflicting multipliers create no urgency`, () => {
  const refillAt = ahead(-50)
  const resetsAt = ahead(50)
  const promo = { start: NOW, end: resetsAt, multiplier: 2 }
  expect(weeklyPace(50, resetsAt, NOW, { refillAt, promotions: [promo, { ...promo }] }))
    .toBeCloseTo(50 / 25)
  expect(
    weeklyPace(50, resetsAt, NOW, {
      refillAt,
      promotions: [promo, { start: NOW, end: resetsAt, multiplier: 3 }],
    }),
  ).toBe(0)
})

Deno.test(`invalid or non-boosting promotions are ignored`, () => {
  const refillAt = ahead(-50)
  const resetsAt = ahead(50)
  const promotions = [
    { start: new Date(NaN), end: resetsAt, multiplier: 2 },
    { start: NOW, end: new Date(NaN), multiplier: 2 },
    { start: resetsAt, end: NOW, multiplier: 2 },
    { start: NOW, end: resetsAt, multiplier: 1 },
    { start: NOW, end: resetsAt, multiplier: NaN },
  ]
  expect(weeklyPace(40, resetsAt, NOW, { refillAt, promotions }))
    .toBeCloseTo(weeklyPace(40, resetsAt, NOW, { refillAt }))
})
