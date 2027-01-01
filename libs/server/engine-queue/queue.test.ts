import { expect } from "@std/expect"
import { parkHold, waitCycle } from "./queue.ts"

const retryAt = new Date(`2026-11-12T05:30:00.000Z`)

Deno.test(`a parked handoff shows its retry time and summary until the deadline`, () => {
  const item = { retryAt, reason: `Pending` }
  expect(parkHold(item, new Date(retryAt.getTime() - 1))).toBe(
    `parked again without a wake, retry at 2026-11-12T05:30:00.000Z: Pending`,
  )
})

Deno.test(`a parked handoff is eligible at and after the deadline`, () => {
  const item = { retryAt, reason: null }
  expect(parkHold(item, retryAt)).toBeNull()
  expect(parkHold(item, new Date(retryAt.getTime() + 1))).toBeNull()
})

const IM = `spy4x/issuemill`
const wait = (n: number, ...on: string[]) => ({ issue: `${IM}#${n}`, waitsOn: on })
/** spy4x/issuemill#1254's example: 1220 waits on 1227 and 1228, 1227 on 1220, 1228 on 1227. */
const ISSUE_1254 = [
  wait(1220, `${IM}#1227`, `${IM}#1228`),
  wait(1227, `${IM}#1220`),
  wait(1228, `${IM}#1227`),
]

Deno.test(`a wait cycle is the shortest way from an item back to itself`, () => {
  expect(waitCycle(ISSUE_1254, `${IM}#1220`)).toEqual([`${IM}#1220`, `${IM}#1227`, `${IM}#1220`])
  expect(waitCycle(ISSUE_1254, `${IM}#1228`)).toEqual([
    `${IM}#1228`,
    `${IM}#1227`,
    `${IM}#1220`,
    `${IM}#1228`,
  ])
})

Deno.test(`a chain of waits with no way back has no wait cycle`, () => {
  const chain = [wait(1, `${IM}#2`), wait(2, `${IM}#3`), wait(3, `acme/seed#9`)]
  expect(waitCycle(chain, `${IM}#1`)).toBe(null)
})

Deno.test(`an item that waits on a cycle it is not part of has no wait cycle`, () => {
  const rows = [wait(1, `${IM}#2`), wait(2, `${IM}#3`), wait(3, `${IM}#2`)]
  expect(waitCycle(rows, `${IM}#1`)).toBe(null)
  expect(waitCycle(rows, `${IM}#2`)).toEqual([`${IM}#2`, `${IM}#3`, `${IM}#2`])
})

Deno.test(`an item that waits on itself is a wait cycle of one`, () => {
  expect(waitCycle([wait(5, `${IM}#5`)], `${IM}#5`)).toEqual([`${IM}#5`, `${IM}#5`])
})

Deno.test(`a wait cycle matches refs in any letter case and names each item as stored`, () => {
  const rows = [wait(1, `SPY4X/Issuemill#2`), wait(2, `spy4x/ISSUEMILL#1`)]
  expect(waitCycle(rows, `SPY4X/issuemill#1`)).toEqual([`${IM}#1`, `${IM}#2`, `${IM}#1`])
})

Deno.test(`a wait cycle follows issue refs only, never a JSR version, start date or pipelines hold`, () => {
  const rows = [wait(1, `jsr:@spy4x/ui@1.2.3`, `not before 2026-12-20`, `${IM}#2`), wait(2)]
  expect(waitCycle(rows, `${IM}#1`)).toBe(null)
})
