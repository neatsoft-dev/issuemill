/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { PushKind } from "@server/engine-pushes/push.ts"
import {
  failurePausePush,
  failurePauseReason,
  isFailurePause,
  nextFailureWait,
  pauseStopsMerges,
} from "./failure-pause.ts"
import { RunStatus } from "./run.ts"

const LAST = `0195f0a0-0000-7000-8000-000000000002`
const FIRST = `0195f0a0-0000-7000-8000-000000000001`

Deno.test(`the failure pause's reason names the last failed run`, () => {
  expect(failurePauseReason(LAST)).toBe(`two lead runs failed in a row, the last ${LAST}`)
})

Deno.test(`only the engine's own failure pause counts as one`, () => {
  expect(isFailurePause(failurePauseReason(LAST))).toBe(true)
  expect(isFailurePause(`owner away`)).toBe(false)
  expect(isFailurePause(`not ${failurePauseReason(LAST)}`)).toBe(false)
  expect(isFailurePause(null)).toBe(false)
})

Deno.test(`every pause but the failure pause stops merges, and no pause stops none`, () => {
  expect(pauseStopsMerges(`owner away`)).toBe(true)
  expect(pauseStopsMerges(failurePauseReason(LAST))).toBe(false)
  expect(pauseStopsMerges(null)).toBe(false)
})

const MINUTE = 60_000

Deno.test(`the first wait after failed leads is 15 minutes`, () => {
  expect(nextFailureWait(null)).toBe(15 * MINUTE)
})

Deno.test(`each wait is twice the one before it, up to 4 hours`, () => {
  const waits = [15 * MINUTE]
  for (let step = 0; step < 6; step++) waits.push(nextFailureWait(waits.at(-1)!))
  expect(waits.map((wait) => wait / MINUTE)).toEqual([15, 30, 60, 120, 240, 240, 240])
})

Deno.test(`a wait before that is a little off a step still doubles to a whole step`, () => {
  expect(nextFailureWait(15 * MINUTE + 800)).toBe(30 * MINUTE)
  expect(nextFailureWait(60 * MINUTE - 800)).toBe(120 * MINUTE)
  expect(nextFailureWait(0)).toBe(15 * MINUTE)
})

Deno.test(`the failure pause's push is urgent and names the reason, both runs, when leads start again and how to resume`, () => {
  const reason = failurePauseReason(LAST)
  const push = failurePausePush(reason, [
    { id: LAST, issue: `spy4x/seed#2`, status: RunStatus.Budget },
    { id: FIRST, issue: null, status: RunStatus.Timeout },
  ], new Date(`2026-12-06T10:00:00.000Z`))
  expect(push.kind).toBe(PushKind.Urgent)
  expect(push.title).toBe(`Issuemill paused`)
  expect(push.body.split(`\n`)).toEqual([
    reason,
    `Run ${LAST} on spy4x/seed#2: budget`,
    `Run ${FIRST} on no issue: timeout`,
    `It starts leads again by itself at 2026-12-06T10:00:00.000Z.`,
    `Resume now: engine.pause.set with { "value": null, "expected": "${reason}" } ` +
    `(docs/engine-pause.md).`,
  ])
})
