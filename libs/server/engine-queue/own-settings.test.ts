/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type { EndedRun } from "./holds.ts"
import { USAGE_MAX_AGE_MS } from "./mirror.ts"
import { ownUsage, type UsageRow, withOwnRuns } from "./own-settings.ts"
import { inputs } from "./testing/inputs.ts"

const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const readAt = (ageMs: number) => new Date(NOW.getTime() - ageMs)
const row = (ageMs: number) => ({ session: 40, weekly: 50, read_at: readAt(ageMs) })

Deno.test(`no usage row is unknown usage`, () => {
  expect(ownUsage(undefined, NOW)).toBe(null)
})

Deno.test(`a reading taken just now is the usage`, () => {
  expect(ownUsage(row(0), NOW)).toEqual({ session: 40, weekly: 50 })
})

Deno.test(`a reading a millisecond under the maximum age is still the usage`, () => {
  expect(ownUsage(row(USAGE_MAX_AGE_MS - 1), NOW)).toEqual({ session: 40, weekly: 50 })
})

Deno.test(`a reading exactly the maximum age old is unknown usage`, () => {
  expect(ownUsage(row(USAGE_MAX_AGE_MS), NOW)).toBe(null)
})

Deno.test(`a reading dated a millisecond in the future is unknown usage`, () => {
  expect(ownUsage(row(-1), NOW)).toBe(null)
})

const LATER = new Date(NOW.getTime() + 60 * 60_000)
const EARLIER = new Date(NOW.getTime() - 60_000)
const stale = (resets: Partial<UsageRow>, session = 95, weekly = 50): UsageRow => ({
  session,
  weekly,
  read_at: readAt(USAGE_MAX_AGE_MS + 60_000),
  ...resets,
})

Deno.test(`an old reading at the session stop holds until the session resets`, () => {
  expect(ownUsage(stale({ session_resets_at: LATER }), NOW)).toEqual({ session: 95, weekly: 0 })
})

Deno.test(`an old reading at the weekly stop holds until the week resets`, () => {
  expect(ownUsage(stale({ weekly_resets_at: LATER }, 10, 96), NOW))
    .toEqual({ session: 0, weekly: 96 })
})

Deno.test(`an old reading whose held window has reset is unknown usage`, () => {
  expect(ownUsage(stale({ session_resets_at: EARLIER, weekly_resets_at: LATER }), NOW)).toBe(null)
})

Deno.test(`an old reading at the stop with no reset time is unknown usage`, () => {
  expect(ownUsage(stale({}), NOW)).toBe(null)
})

Deno.test(`an old reading under the stops is unknown usage, though its windows are open`, () => {
  expect(ownUsage(stale({ session_resets_at: LATER, weekly_resets_at: LATER }, 80), NOW))
    .toBe(null)
})

const ended = (summary: string): EndedRun => ({
  status: `parked`,
  startedAt: NOW,
  endedAt: NOW,
  result: { summary },
})
const LIVE = new Set([`financy`])

Deno.test(`a live project's issue reads only its own ended runs; another project keeps the mirror's`, () => {
  const mirrored = inputs({
    endedRuns: new Map([
      [`spy4x/financy#1`, [ended(`old`)]],
      [`spy4x/financy#2`, [ended(`old`)]],
      [`spy4x/seed#1`, [ended(`old`)]],
    ]),
  })
  const own = { idleHolds: new Map(), endedRuns: new Map([[`spy4x/financy#1`, [ended(`own`)]]]) }
  const runs = withOwnRuns(mirrored, LIVE, { ...own, finishing: 0 }).endedRuns
  expect([...runs]).toEqual([
    [`spy4x/seed#1`, [ended(`old`)]],
    [`spy4x/financy#1`, [ended(`own`)]],
  ])
})

Deno.test(`a live project's idle hold is its own; another project keeps the mirror's`, () => {
  const mirrored = inputs({ idleHolds: new Map([[`financy`, `old`], [`seed`, `old`]]) })
  const own = new Map([[`financy`, `own`], [`oko`, `own`]])
  const holds = withOwnRuns(mirrored, LIVE, { idleHolds: own, endedRuns: new Map(), finishing: 0 })
  expect([...holds.idleHolds]).toEqual([[`seed`, `old`], [`financy`, `own`]])
})

Deno.test(`the own finishing runs add to the old engine's`, () => {
  const own = { idleHolds: new Map(), endedRuns: new Map(), finishing: 2 }
  expect(withOwnRuns(inputs({ finishing: 1 }), LIVE, own).finishing).toBe(3)
})
