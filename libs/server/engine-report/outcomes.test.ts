/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { countOutcomes, followUpGroups, followUpsLine, isHanded, outcomesLine } from "./outcomes.ts"

const wait = (waitMinutes: number | null, cause = `merge`, costMicros: number | null = 1) => ({
  cause,
  costMicros,
  waitMinutes,
})

Deno.test(`a parked run with a non-empty raw merge array is handed, whatever its elements`, () => {
  for (const merge of [[{}], [1], [null], [`x`]]) {
    expect(isHanded(`parked`, { merge })).toBe(true)
  }
})

Deno.test(`no other status, result or merge shape is handed`, () => {
  expect(isHanded(`done`, { merge: [{}] })).toBe(false)
  for (const result of [null, undefined, `merge`, 3, [], {}, { merge: [] }, { merge: `x` }]) {
    expect(isHanded(`parked`, result)).toBe(false)
  }
  expect(isHanded(`parked`, { merge: { length: 1 } })).toBe(false)
})

Deno.test(`a status that is no outcome counts in none, even one named like an object key`, () => {
  expect(countOutcomes([`done`, `done`, `failed`, `constructor`, `handed`])).toEqual({
    done: 2,
    handed: 1,
    parked: 0,
    waiting: 0,
    blocked: 0,
  })
})

Deno.test(`the outcomes line names every outcome in its fixed order`, () => {
  expect(outcomesLine({ done: 3, handed: 12, parked: 1, waiting: 0, blocked: 2 })).toBe(
    `3 done, 12 handed to merge, 1 parked with work left, 0 waiting, 2 blocked`,
  )
})

Deno.test(`the median of an even number of waits is the rounded mean of the middle two`, () => {
  const [group] = followUpGroups([wait(20), wait(10), wait(13), wait(99)])
  expect(group.waitMinutes).toBe(17)
  expect(followUpGroups([wait(10), wait(13)])[0].waitMinutes).toBe(12)
})

Deno.test(`the median of an odd number of waits is the middle one, runs without a wait left out`, () => {
  const [group] = followUpGroups([wait(30), wait(null), wait(5), wait(7)])
  expect([group.count, group.waitMinutes]).toEqual([4, 7])
})

Deno.test(`groups come most expensive first, an unknown cost counting as zero`, () => {
  const groups = followUpGroups([
    wait(null, `merge`, 1_000_000),
    wait(null, `merge`, null),
    wait(null, `conflict`, 3_000_000),
    wait(null, `handoff`, 2_000_000),
  ])
  expect(groups.map((group) => [group.cause, group.costMicros])).toEqual([
    [`conflict`, 3_000_000],
    [`handoff`, 2_000_000],
    [`merge`, 1_000_000],
  ])
})

Deno.test(`the follow-ups line leaves the wait out of a group that has none`, () => {
  const groups = followUpGroups([
    wait(12, `merge`, 3_100_000),
    wait(null, `conflict`, 1_050_000),
  ])
  expect(followUpsLine(groups)).toBe(`merge 1 ($3.10, median wait 12 min), conflict 1 ($1.05)`)
})
