/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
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

Deno.test(`an old reading at 99% is unknown usage, though its windows have not reset`, () => {
  const later = new Date(NOW.getTime() + 60 * 60_000)
  const old: UsageRow = {
    session: 99,
    weekly: 99,
    read_at: readAt(USAGE_MAX_AGE_MS + 60_000),
    session_resets_at: later,
    weekly_resets_at: later,
  }
  expect(ownUsage(old, NOW)).toBe(null)
})

const ended = (summary: string): EndedRun => ({
  status: `parked`,
  startedAt: NOW,
  endedAt: NOW,
  result: { summary },
})
const LIVE = new Set([`shop`])

Deno.test(`a live project's issue reads only its own ended runs; another project keeps the mirror's`, () => {
  const mirrored = inputs({
    endedRuns: new Map([
      [`acme/shop#1`, [ended(`old`)]],
      [`acme/shop#2`, [ended(`old`)]],
      [`spy4x/seed#1`, [ended(`old`)]],
    ]),
  })
  const own = { idleHolds: new Map(), endedRuns: new Map([[`acme/shop#1`, [ended(`own`)]]]) }
  const runs = withOwnRuns(mirrored, LIVE, { ...own, finishing: 0 }).endedRuns
  expect([...runs]).toEqual([
    [`spy4x/seed#1`, [ended(`old`)]],
    [`acme/shop#1`, [ended(`own`)]],
  ])
})

Deno.test(`a live project's idle hold is its own; another project keeps the mirror's`, () => {
  const mirrored = inputs({ idleHolds: new Map([[`shop`, `old`], [`seed`, `old`]]) })
  const own = new Map([[`shop`, `own`], [`oko`, `own`]])
  const holds = withOwnRuns(mirrored, LIVE, { idleHolds: own, endedRuns: new Map(), finishing: 0 })
  expect([...holds.idleHolds]).toEqual([[`seed`, `old`], [`shop`, `own`]])
})

Deno.test(`the own finishing runs add to the old engine's`, () => {
  const own = { idleHolds: new Map(), endedRuns: new Map(), finishing: 2 }
  expect(withOwnRuns(inputs({ finishing: 1 }), LIVE, own).finishing).toBe(3)
})
