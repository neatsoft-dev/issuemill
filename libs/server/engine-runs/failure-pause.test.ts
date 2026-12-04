/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { PushKind } from "@server/engine-pushes/push.ts"
import {
  failurePausePush,
  failurePauseReason,
  isFailurePause,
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

Deno.test(`the failure pause's push is urgent and names the reason, both runs and how to resume`, () => {
  const reason = failurePauseReason(LAST)
  const push = failurePausePush(reason, [
    { id: LAST, issue: `spy4x/seed#2`, status: RunStatus.Budget },
    { id: FIRST, issue: null, status: RunStatus.Timeout },
  ])
  expect(push.kind).toBe(PushKind.Urgent)
  expect(push.title).toBe(`Issuemill paused`)
  expect(push.body.split(`\n`)).toEqual([
    reason,
    `Run ${LAST} on spy4x/seed#2: budget`,
    `Run ${FIRST} on no issue: timeout`,
    `Resume: engine.pause.set with { "value": null, "expected": "${reason}" } ` +
    `(docs/engine-pause.md).`,
  ])
})
