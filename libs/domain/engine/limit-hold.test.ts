import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { limitHoldUntil, nextWeeklyReset, WEEK_MS } from "./limit-hold.ts"

const RESET = new Date(`2026-11-20T09:00:00.000Z`)
/** `days` whole days into the window that ends at `RESET`. */
const into = (days: number) => new Date(RESET.getTime() - WEEK_MS + days * 24 * 3_600_000)

describe(`The end of a hold after a refusal at the usage limit`, () => {
  const now = into(2)
  it(`is the reset the refusal names, when it is ahead`, () => {
    const named = new Date(now.getTime() + 2 * 3_600_000)
    expect(limitHoldUntil(named, RESET, now)).toEqual(named)
  })

  it(`is the next weekly reset when the refusal names none, or one already past`, () => {
    expect(limitHoldUntil(null, RESET, now)).toEqual(RESET)
    expect(limitHoldUntil(new Date(now.getTime() - 1), RESET, now)).toEqual(RESET)
  })

  it(`is one hour when neither reset is known`, () => {
    expect(limitHoldUntil(null, null, now)).toEqual(new Date(now.getTime() + 3_600_000))
  })

  it(`is never more than a week ahead, however far the named reset is`, () => {
    const week = new Date(now.getTime() + WEEK_MS)
    expect(limitHoldUntil(new Date(now.getTime() + 300 * 365 * 86_400_000), null, now)).toEqual(
      week,
    )
    expect(limitHoldUntil(null, new Date(now.getTime() + 2 * WEEK_MS), now)).toEqual(week)
    expect(limitHoldUntil(week, null, now)).toEqual(week)
  })
})

describe(`An account's next weekly reset`, () => {
  it(`keeps a reset ahead, moves a past one on by whole weeks, and keeps none as none`, () => {
    expect(nextWeeklyReset(RESET, into(2))).toEqual(RESET)
    const later = new Date(RESET.getTime() + 2 * WEEK_MS + 3_600_000)
    expect(nextWeeklyReset(RESET, later)).toEqual(new Date(RESET.getTime() + 3 * WEEK_MS))
    expect(nextWeeklyReset(null, into(2))).toBeNull()
  })
})
