import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type } from "arktype"
import { dayCount, rangeDays, SpendQuery, spendRange } from "./spend.ts"

describe(`Spend range`, () => {
  it(`a range's days include both ends and cross a month and a year`, () => {
    expect(rangeDays({ from: `2026-12-30`, to: `2027-01-02` })).toEqual([
      `2026-12-30`,
      `2026-12-31`,
      `2027-01-01`,
      `2027-01-02`,
    ])
    expect(dayCount({ from: `2026-03-01`, to: `2026-03-01` })).toBe(1)
    expect(dayCount({ from: `2026-03-02`, to: `2026-03-01` })).toBe(0)
  })

  it(`the Spend query is both days or neither, real, in order, at most 62 days`, () => {
    const ok = (query: Record<string, string>) => !(SpendQuery(query) instanceof type.errors)
    expect(ok({})).toBe(true)
    expect(ok({ other: `x` })).toBe(true)
    expect(ok({ from: `2026-01-01`, to: `2026-03-03` })).toBe(true)
    expect(ok({ from: `2028-02-29`, to: `2028-02-29` })).toBe(true)
    expect(ok({ from: `2026-01-01`, to: `2026-03-04` })).toBe(false)
    expect(ok({ from: `2026-11-01` })).toBe(false)
    expect(ok({ to: `2026-11-01` })).toBe(false)
    expect(ok({ from: `2026-02-29`, to: `2026-03-01` })).toBe(false)
    expect(ok({ from: `2026-11-02`, to: `2026-11-01` })).toBe(false)
    expect(ok({ from: ` 2026-11-01`, to: `2026-11-02` })).toBe(false)
  })

  it(`a query with no days asks for the current month`, () => {
    expect(spendRange({})).toBeNull()
    expect(spendRange({ from: `2026-11-01`, to: `2026-11-30` })).toEqual({
      from: `2026-11-01`,
      to: `2026-11-30`,
    })
  })
})
