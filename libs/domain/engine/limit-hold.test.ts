import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import {
  holdRefilled,
  type LimitClues,
  limitHoldUntil,
  type LimitSnapshot,
  type LimitWindow,
  nextWeeklyReset,
  type PlanLimits,
  WEEK_MS,
  WEEKLY_MINUTES,
} from "./limit-hold.ts"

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

describe(`Whether a plan's limits, read again, show its held allowance refilled`, () => {
  const now = into(2)
  const until = RESET
  const at = (minutes: number) => new Date(until.getTime() + minutes * 60_000)
  const later = at(6 * 24 * 60)
  const hourAhead = new Date(now.getTime() + 3_600_000)
  const weekly = (percent: number, resetsAt: Date | null = later): LimitWindow => ({
    percent,
    durationMins: WEEKLY_MINUTES,
    resetsAt,
  })
  const session = (percent: number, resetsAt: Date | null = hourAhead): LimitWindow => ({
    percent,
    durationMins: 300,
    resetsAt,
  })
  const snapshot = (...windows: LimitWindow[]): LimitSnapshot => ({
    windows,
    limitReached: false,
    spendControlReached: false,
  })
  const limits = (main: LimitSnapshot, extra: Partial<PlanLimits> = {}): PlanLimits => ({
    ordinaryUsageAllowed: true,
    main,
    others: [],
    ...extra,
  })
  const fresh = snapshot(weekly(0))

  const cases: [string, PlanLimits, boolean][] = [
    [`1: an empty weekly window that resets later`, limits(fresh), true],
    [`2: and a part-used session window`, limits(snapshot(weekly(0), session(40))), true],
    [`3: a weekly reset equal to the hold's end`, limits(snapshot(weekly(3, until))), false],
    [`3: a weekly reset 3 s after the hold's end`, limits(snapshot(weekly(3, at(0.05)))), false],
    [`3: a weekly reset 2 min after the hold's end`, limits(snapshot(weekly(3, at(2)))), false],
    [`3: a weekly reset 2 min before the hold's end`, limits(snapshot(weekly(3, at(-2)))), false],
    [`4: a weekly reset before the hold's end`, limits(snapshot(weekly(0, at(-60)))), false],
    [`5: a full weekly window`, limits(snapshot(weekly(100))), false],
    [`6: a full session window`, limits(snapshot(weekly(0), session(100))), false],
    [
      `7: a session window that resets at the hold's end`,
      limits(snapshot(weekly(0), session(10, at(1)))),
      false,
    ],
    [`8: a window with no reset`, limits(snapshot(weekly(0), session(0, null))), false],
    [`8: a window whose reset passed`, limits(snapshot(weekly(0), session(0, now))), false],
    [`9: no window at all`, limits(snapshot()), false],
    [`9: only a session window`, limits(snapshot(session(0, later))), false],
    [`10: a limit reached`, limits({ ...fresh, limitReached: true }), false],
    [
      `10: a limit reached in another snapshot`,
      limits(fresh, { others: [{ ...snapshot(), limitReached: true }] }),
      false,
    ],
    [`11: spend control reached`, limits({ ...fresh, spendControlReached: true }), false],
    [
      `11: spend control reached in another snapshot`,
      limits(fresh, { others: [{ ...snapshot(), spendControlReached: true }] }),
      false,
    ],
    [`12: ordinary use refused`, limits(fresh, { ordinaryUsageAllowed: false }), false],
    [`13: ordinary use not said`, limits(fresh, { ordinaryUsageAllowed: null }), false],
    [`14: another limit full`, limits(fresh, { others: [snapshot(weekly(100))] }), false],
    [`15: another limit with no window`, limits(fresh, { others: [snapshot()] }), true],
    [
      `16: a full window of unknown length`,
      limits(snapshot(weekly(0), { percent: 100, durationMins: null, resetsAt: later })),
      false,
    ],
    [`17: a weekly window at 99%`, limits(snapshot(weekly(99))), true],
  ]
  for (const [name, read, lifted] of cases) {
    it(`${lifted ? `lifts` : `keeps`} the hold, row ${name}`, () => {
      expect(holdRefilled(read, until, now)).toBe(lifted)
    })
  }
})
