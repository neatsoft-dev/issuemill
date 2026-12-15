import { expect } from "@std/expect"
import { isWaitInQueue, waitCycle, WAITS_IN_QUEUE, waitsInQueue } from "./queue.ts"

Deno.test(`a waiting item that names nothing waits until its issue changes or for 24 hours`, () => {
  expect(waitsInQueue([])).toBe(
    `it waits in the new queue until its issue changes or for 24 hours: ` +
      `it names nothing it waits on`,
  )
})

Deno.test(`a waiting item names the one thing it waits on`, () => {
  expect(waitsInQueue([`acme/seed#4`])).toBe(`it waits in the new queue on acme/seed#4`)
})

Deno.test(`a waiting item names every wait in stored order, JSR versions included`, () => {
  expect(waitsInQueue([`jsr:@spy4x/ui@1.2.3`, `acme/seed#4`])).toBe(
    `it waits in the new queue on jsr:@spy4x/ui@1.2.3, acme/seed#4`,
  )
})

Deno.test(`a waiting item on a wait cycle names the cycle after its waits`, () => {
  const reason = waitsInQueue([`acme/seed#2`], [`acme/seed#1`, `acme/seed#2`, `acme/seed#1`])
  expect(reason).toBe(
    `it waits in the new queue on acme/seed#2; a wait cycle holds it: ` +
      `acme/seed#1 → acme/seed#2 → acme/seed#1`,
  )
  expect(isWaitInQueue(reason)).toBe(true)
})

Deno.test(`a wait in the queue is the bare reason or one that names the wait, nothing else`, () => {
  expect(isWaitInQueue(WAITS_IN_QUEUE)).toBe(true)
  expect(isWaitInQueue(waitsInQueue([`acme/seed#4`]))).toBe(true)
  expect(isWaitInQueue(waitsInQueue([]))).toBe(true)
  expect(isWaitInQueue(`${WAITS_IN_QUEUE}x`)).toBe(false)
  expect(isWaitInQueue(`no queued item`)).toBe(false)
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
