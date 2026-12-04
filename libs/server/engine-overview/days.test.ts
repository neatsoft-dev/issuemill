import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { isoTime, localDayBounds, localDays } from "./days.ts"

describe(`engine days`, () => {
  it(`counts days in the engine's zone, not UTC`, () => {
    // 18:30 UTC is 01:30 the next day in Ho Chi Minh City (UTC+7).
    const now = new Date(`2026-11-11T18:30:00Z`)
    expect(localDays(now, 3)).toEqual([`2026-11-10`, `2026-11-11`, `2026-11-12`])
  })

  it(`lists 30 days oldest first across a month end`, () => {
    const days = localDays(new Date(`2026-03-05T05:00:00Z`), 30)
    expect(days).toHaveLength(30)
    expect(days[0]).toBe(`2026-02-04`)
    expect(days[23]).toBe(`2026-02-27`)
    expect(days[29]).toBe(`2026-03-05`)
  })

  it(`bounds today from local midnight to the next local midnight`, () => {
    expect(localDayBounds(new Date(`2026-11-11T18:30:00Z`))).toEqual({
      start: new Date(`2026-11-11T17:00:00Z`),
      end: new Date(`2026-11-12T17:00:00Z`),
    })
  })

  it(`writes a Postgres time as ISO and keeps null`, () => {
    expect(isoTime(new Date(`2026-11-11T18:30:00Z`))).toBe(`2026-11-11T18:30:00.000Z`)
    expect(isoTime(null)).toBeNull()
  })
})
