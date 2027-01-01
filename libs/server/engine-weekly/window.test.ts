import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { previousWeekBounds } from "./window.ts"

describe(`previousWeekBounds`, () => {
  it(`returns the previous Monday–Sunday when called on a Monday`, () => {
    const bounds = previousWeekBounds(new Date(`2027-01-04T09:00:00Z`), `UTC`)
    expect(bounds.weekStart).toBe(`2026-12-28`)
    expect(bounds.weekEnd).toBe(`2027-01-03`)
    expect(bounds.since.toISOString()).toBe(`2026-12-28T00:00:00.000Z`)
    expect(bounds.until.toISOString()).toBe(`2027-01-04T00:00:00.000Z`)
  })

  it(`returns the previous Monday–Sunday when called mid-week on Wednesday`, () => {
    const bounds = previousWeekBounds(new Date(`2027-01-06T12:30:00Z`), `UTC`)
    expect(bounds.weekStart).toBe(`2026-12-28`)
    expect(bounds.weekEnd).toBe(`2027-01-03`)
    expect(bounds.since.toISOString()).toBe(`2026-12-28T00:00:00.000Z`)
    expect(bounds.until.toISOString()).toBe(`2027-01-04T00:00:00.000Z`)
  })

  it(`returns the previous Monday–Sunday when called on a Sunday`, () => {
    const bounds = previousWeekBounds(new Date(`2027-01-03T23:59:59Z`), `UTC`)
    expect(bounds.weekStart).toBe(`2026-12-21`)
    expect(bounds.weekEnd).toBe(`2026-12-27`)
    expect(bounds.since.toISOString()).toBe(`2026-12-21T00:00:00.000Z`)
    expect(bounds.until.toISOString()).toBe(`2026-12-28T00:00:00.000Z`)
  })

  it(`handles year boundary on January 1 in a non-UTC time zone`, () => {
    // 2026-12-31T20:00:00Z is 2027-01-01T03:00:00+07:00 (Friday in Asia/Bangkok).
    const bounds = previousWeekBounds(new Date(`2026-12-31T20:00:00Z`), `Asia/Bangkok`)
    expect(bounds.weekStart).toBe(`2026-12-21`)
    expect(bounds.weekEnd).toBe(`2026-12-27`)
    expect(bounds.since.toISOString()).toBe(`2026-12-20T17:00:00.000Z`)
    expect(bounds.until.toISOString()).toBe(`2026-12-27T17:00:00.000Z`)
  })

  it(`uses exact local midnights across DST spring-forward week`, () => {
    // In America/New_York, DST springs forward on 2026-03-08 (Sunday).
    const bounds = previousWeekBounds(new Date(`2026-03-09T14:00:00Z`), `America/New_York`)
    expect(bounds.weekStart).toBe(`2026-03-02`)
    expect(bounds.weekEnd).toBe(`2026-03-08`)
    // 2026-03-02 00:00 EST (-05:00) -> 05:00Z; 2026-03-09 00:00 EDT (-04:00) -> 04:00Z.
    expect(bounds.since.toISOString()).toBe(`2026-03-02T05:00:00.000Z`)
    expect(bounds.until.toISOString()).toBe(`2026-03-09T04:00:00.000Z`)
    // Spring-forward week is 167 hours long.
    expect((bounds.until.getTime() - bounds.since.getTime()) / 3_600_000).toBe(167)
  })

  it(`uses exact local midnights across DST fall-back week`, () => {
    // In America/New_York, DST falls back on 2026-11-01 (Sunday).
    const bounds = previousWeekBounds(new Date(`2026-11-02T14:00:00Z`), `America/New_York`)
    expect(bounds.weekStart).toBe(`2026-10-26`)
    expect(bounds.weekEnd).toBe(`2026-11-01`)
    // 2026-10-26 00:00 EDT (-04:00) -> 04:00Z; 2026-11-02 00:00 EST (-05:00) -> 05:00Z.
    expect(bounds.since.toISOString()).toBe(`2026-10-26T04:00:00.000Z`)
    expect(bounds.until.toISOString()).toBe(`2026-11-02T05:00:00.000Z`)
    // Fall-back week is 169 hours long.
    expect((bounds.until.getTime() - bounds.since.getTime()) / 3_600_000).toBe(169)
  })
})
