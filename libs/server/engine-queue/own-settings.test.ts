/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { USAGE_MAX_AGE_MS } from "./mirror.ts"
import { ownUsage } from "./own-settings.ts"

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
