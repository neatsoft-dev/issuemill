/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { PushKind } from "@server/engine-pushes/push.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { IDLE_HOLD_MS, idlePush, idleStreak, type StreakRun } from "./idle-hold.ts"

const NOW = new Date(`2026-11-17T12:00:00.000Z`)
const end = (status: RunStatus, result: StreakRun[`result`] = {}, n = 1): StreakRun => ({
  issue: `acme/shop#${n}`,
  status,
  result,
})
const idle = (n: number) =>
  Array.from({ length: n }, (_, i) => end(i % 2 ? RunStatus.Blocked : RunStatus.Waiting, {}, i))

Deno.test(`three waiting or blocked ends with no PR make an idle streak`, () => {
  expect(idleStreak(idle(3))).toBe(true)
  expect(idleStreak([end(RunStatus.Waiting, null), ...idle(2)])).toBe(true)
})

Deno.test(`two idle ends make no streak`, () => {
  expect(idleStreak(idle(2))).toBe(false)
})

Deno.test(`an idle end with a PR breaks the streak`, () => {
  expect(idleStreak([end(RunStatus.Waiting, { prs: [`acme/shop#9`] }), ...idle(2)])).toBe(
    false,
  )
})

Deno.test(`an end of any other status breaks the streak`, () => {
  for (const status of [RunStatus.Done, RunStatus.Parked, RunStatus.Failed, RunStatus.Stopped]) {
    expect(idleStreak([...idle(2), end(status)])).toBe(false)
  }
})

Deno.test(`the idle push names the project, the streak's issues, the hold's end and the run`, () => {
  const until = new Date(NOW.getTime() + IDLE_HOLD_MS)
  const run = { id: `r1`, name: `lead acme/shop#2`, costMicros: 1_500_000, result: null }
  expect(idlePush(`shop`, until, idle(3), run)).toEqual({
    kind: PushKind.Ask,
    title: `shop: nothing the lead can start`,
    body: [
      `3 runs in a row could not start: acme/shop#0, acme/shop#1, acme/shop#2.`,
      `No new shop runs until 2026-11-17T18:00:00.000Z. Unblock or reorder its issues; ` +
      `resuming the engine lifts the hold now.`,
      `Cost: $1.50`,
      `Step in: claude --resume r1`,
    ].join(`\n`),
  })
})
