import { expect } from "@std/expect"
import { calendarDayBounds, isLiveBoundary, missedEngineDates } from "./day-window.ts"

const HOUR = 3_600_000

Deno.test(`calendarDayBounds returns exact 24h bounds on a normal day`, () => {
  const { start, end } = calendarDayBounds(`2026-06-15`, `UTC`)
  expect(start.toISOString()).toBe(`2026-06-15T00:00:00.000Z`)
  expect(end.toISOString()).toBe(`2026-06-16T00:00:00.000Z`)
  expect(end.getTime() - start.getTime()).toBe(24 * HOUR)
})

Deno.test(`calendarDayBounds handles DST spring-forward (23h) and fall-back (25h) with adjacent bounds`, () => {
  const springPrev = calendarDayBounds(`2026-03-07`, `America/New_York`)
  const springDay = calendarDayBounds(`2026-03-08`, `America/New_York`)
  const springNext = calendarDayBounds(`2026-03-09`, `America/New_York`)
  expect(springDay.end.getTime() - springDay.start.getTime()).toBe(23 * HOUR)
  expect(springPrev.end.getTime()).toBe(springDay.start.getTime())
  expect(springDay.end.getTime()).toBe(springNext.start.getTime())

  const fallPrev = calendarDayBounds(`2026-10-31`, `America/New_York`)
  const fallDay = calendarDayBounds(`2026-11-01`, `America/New_York`)
  const fallNext = calendarDayBounds(`2026-11-02`, `America/New_York`)
  expect(fallDay.end.getTime() - fallDay.start.getTime()).toBe(25 * HOUR)
  expect(fallPrev.end.getTime()).toBe(fallDay.start.getTime())
  expect(fallDay.end.getTime()).toBe(fallNext.start.getTime())
})

Deno.test(`missedEngineDates handles first run, late start, catch-up, cap, and idempotent rerun`, () => {
  const nowMorning = new Date(`2026-06-10T09:00:00.000Z`)
  const nowLate = new Date(`2026-06-10T23:55:00.000Z`)

  // First run returns yesterday only.
  expect(missedEngineDates(nowMorning, null, `UTC`)).toEqual([`2026-06-09`])
  // Late start still targets yesterday.
  expect(missedEngineDates(nowLate, null, `UTC`)).toEqual([`2026-06-09`])
  // Three missed days returned in chronological order.
  expect(missedEngineDates(nowMorning, `2026-06-06`, `UTC`)).toEqual([
    `2026-06-07`,
    `2026-06-08`,
    `2026-06-09`,
  ])
  // Capped at maxCatchUpDays ending at yesterday.
  expect(missedEngineDates(nowMorning, `2026-05-01`, `UTC`, 3)).toEqual([
    `2026-06-07`,
    `2026-06-08`,
    `2026-06-09`,
  ])
  // Rerun on the same day when yesterday is already stored recomputes yesterday cleanly.
  expect(missedEngineDates(nowMorning, `2026-06-09`, `UTC`)).toEqual([`2026-06-09`])
  expect(missedEngineDates(nowMorning, `2026-06-10`, `UTC`)).toEqual([`2026-06-09`])
})

Deno.test(`isLiveBoundary is true only for yesterday in the engine timezone`, () => {
  const now = new Date(`2026-06-10T02:00:00.000Z`)
  expect(isLiveBoundary(`2026-06-09`, now, `UTC`)).toBe(true)
  expect(isLiveBoundary(`2026-06-08`, now, `UTC`)).toBe(false)
  expect(isLiveBoundary(`2026-06-10`, now, `UTC`)).toBe(false)
  // In UTC+7 (Asia/Bangkok), 2026-06-10T02:00Z is already 09:00 on June 10.
  expect(isLiveBoundary(`2026-06-09`, now, `Asia/Bangkok`)).toBe(true)
  // In America/New_York (UTC-4), 2026-06-10T02:00Z is still June 9 at 22:00, so yesterday is June 8.
  expect(isLiveBoundary(`2026-06-08`, now, `America/New_York`)).toBe(true)
  expect(isLiveBoundary(`2026-06-09`, now, `America/New_York`)).toBe(false)
})
