import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { currentMonth, daysSpan, shownDays } from "./read-spend.ts"

const TZ = `Asia/Ho_Chi_Minh`

describe(`Spend read ranges`, () => {
  it(`the current month is the engine zone's month, already November there at 17:30 UTC on 31 October`, () => {
    expect(currentMonth(new Date(`2026-10-31T17:30:00Z`), TZ)).toEqual({
      from: `2026-11-01`,
      to: `2026-11-30`,
    })
    expect(currentMonth(new Date(`2026-10-31T16:59:59Z`), TZ)).toEqual({
      from: `2026-10-01`,
      to: `2026-10-31`,
    })
  })

  it(`shown days stop at today's engine day and are none for a range after today`, () => {
    const now = new Date(`2026-11-14T03:00:00Z`)
    expect(shownDays({ from: `2026-11-01`, to: `2026-11-30` }, now, TZ)).toHaveLength(14)
    expect(shownDays({ from: `2026-11-01`, to: `2026-11-30` }, now, TZ).at(-1)).toBe(`2026-11-14`)
    expect(shownDays({ from: `2026-10-30`, to: `2026-11-02` }, now, TZ)).toEqual([
      `2026-10-30`,
      `2026-10-31`,
      `2026-11-01`,
      `2026-11-02`,
    ])
    expect(shownDays({ from: `2026-11-14`, to: `2026-11-14` }, now, TZ)).toEqual([`2026-11-14`])
    expect(shownDays({ from: `2026-11-15`, to: `2026-11-30` }, now, TZ)).toEqual([])
  })

  it(`a span of days runs from the first local midnight to the midnight after the last`, () => {
    expect(daysSpan([`2026-11-01`, `2026-11-02`], TZ)).toEqual({
      since: new Date(`2026-10-31T17:00:00Z`),
      until: new Date(`2026-11-02T17:00:00Z`),
    })
  })
})
