import { expect } from "@std/expect"
import { nextMorning } from "./next-morning.ts"

const LONDON = `Europe/London`
const next = (iso: string) => nextMorning(new Date(iso), LONDON).toISOString()

Deno.test(`next morning after an afternoon is 07:00 the next day`, () => {
  expect(next(`2026-12-04T15:00:00Z`)).toBe(`2026-12-05T07:00:00.000Z`)
})

Deno.test(`next morning before 07:00 is today's 07:00, so the window holds now`, () => {
  expect(next(`2026-12-04T05:30:00Z`)).toBe(`2026-12-04T07:00:00.000Z`)
})

Deno.test(`next morning at exactly 07:00 is the next day's 07:00`, () => {
  expect(next(`2026-12-04T07:00:00Z`)).toBe(`2026-12-05T07:00:00.000Z`)
})

Deno.test(`next morning counts hours in London, not in UTC`, () => {
  // 06:30 UTC on 15 July is 07:30 in London (summer time, UTC+1): that day's 07:00 has passed.
  expect(next(`2026-07-15T06:30:00Z`)).toBe(`2026-07-16T06:00:00.000Z`)
})

Deno.test(`next morning across the March clock change is 07:00 summer time`, () => {
  // Clocks go forward on Sunday 28 March 2027.
  expect(next(`2027-03-27T20:00:00Z`)).toBe(`2027-03-28T06:00:00.000Z`)
})

Deno.test(`next morning across the October clock change is 07:00 winter time`, () => {
  // Clocks go back on Sunday 25 October 2026.
  expect(next(`2026-10-24T20:00:00Z`)).toBe(`2026-10-25T07:00:00.000Z`)
})
