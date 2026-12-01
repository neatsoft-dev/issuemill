/// <reference lib="deno.ns" />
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
