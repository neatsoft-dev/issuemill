import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type LimitClues, limitHoldUntil, nextWeeklyReset, WEEK_MS } from "./limit-hold.ts"

const RESET = new Date(`2026-11-20T09:00:00.000Z`)
/** `days` whole days into the window that ends at `RESET`. */
const into = (days: number) => new Date(RESET.getTime() - WEEK_MS + days * 24 * 3_600_000)

const NONE: LimitClues = { named: null, weekly: null, sessionReset: null, weeklyReset: null }

describe(`The end of a hold after a refusal at the usage limit`, () => {
  const now = into(2)
  const hours = (n: number) => new Date(now.getTime() + n * 3_600_000)

  it(`is the reset the refusal names, when it is ahead`, () => {
    expect(limitHoldUntil({ ...NONE, named: hours(2), weeklyReset: RESET }, now)).toEqual(hours(2))
  })

  it(`is no hold when the named reset passed before the run settled`, () => {
    const clues = { named: hours(-0.001), weekly: 60, sessionReset: hours(3), weeklyReset: RESET }
    expect(limitHoldUntil(clues, now)).toBeNull()
  })

  // A reading of session 97% and weekly 60%: the weekly window has room, so the session refused,
  // however far its own reading lagged behind 100%. The session percent plays no part.
  it(`is the reading's session reset when the weekly window is under 100% and the session reset is ahead`, () => {
    const clues = { ...NONE, weekly: 60, sessionReset: hours(3), weeklyReset: RESET }
    expect(limitHoldUntil(clues, now)).toEqual(hours(3))
  })

  it(`is the next weekly reset when the reading shows the weekly window at 100%`, () => {
    const clues = { ...NONE, weekly: 100, sessionReset: hours(3), weeklyReset: RESET }
    expect(limitHoldUntil(clues, now)).toEqual(RESET)
  })

  it(`is the next weekly reset with no reading or no session reset ahead`, () => {
    expect(limitHoldUntil({ ...NONE, sessionReset: hours(3), weeklyReset: RESET }, now))
      .toEqual(RESET)
    const past = { ...NONE, weekly: 60, sessionReset: hours(-1), weeklyReset: RESET }
    expect(limitHoldUntil(past, now)).toEqual(RESET)
    expect(limitHoldUntil({ ...NONE, weekly: 60, weeklyReset: RESET }, now)).toEqual(RESET)
  })

  it(`is one hour when no reset is known`, () => {
    expect(limitHoldUntil(NONE, now)).toEqual(hours(1))
  })

  it(`is never more than a week ahead, however far the reset is`, () => {
    const week = new Date(now.getTime() + WEEK_MS)
    const far = new Date(now.getTime() + 300 * 365 * 86_400_000)
    expect(limitHoldUntil({ ...NONE, named: far }, now)).toEqual(week)
    expect(limitHoldUntil({ ...NONE, weekly: 60, sessionReset: far }, now)).toEqual(week)
    expect(limitHoldUntil({ ...NONE, weeklyReset: new Date(now.getTime() + 2 * WEEK_MS) }, now))
      .toEqual(week)
    expect(limitHoldUntil({ ...NONE, named: week }, now)).toEqual(week)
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
