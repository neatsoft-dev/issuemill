import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { RunMode, RunPlace } from "@domain/engine"
import { PushKind } from "@server/engine-pushes/+lib.ts"
import { failureHoldPush, holdOnTwoFailures, nextFailureWait } from "./failure-pause.ts"
import { type Run, RunStatus } from "./run.ts"

const LAST = `0195f0a0-0000-7000-8000-000000000002`
const FIRST = `0195f0a0-0000-7000-8000-000000000001`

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

Deno.test(`the failure hold's push is urgent and names the account, the reason, both runs and when its leads start again`, () => {
  const push = failureHoldPush(`chatgpt`, [
    { id: LAST, issue: `spy4x/seed#2`, status: RunStatus.Failed, result: null },
    { id: FIRST, issue: null, status: RunStatus.Failed, result: null },
  ], new Date(`2026-12-06T10:00:00.000Z`))
  expect(push.kind).toBe(PushKind.Urgent)
  expect(push.title).toBe(`Issuemill held chatgpt`)
  expect(push.body.split(`\n`)).toEqual([
    `two lead runs of chatgpt failed in a row; it waits until 2026-12-06T10:00:00.000Z`,
    `Run ${LAST} on spy4x/seed#2: failed`,
    `Run ${FIRST} on no issue: failed`,
    `It starts leads of chatgpt again at 2026-12-06T10:00:00.000Z.`,
  ])
})

Deno.test(`holdOnTwoFailures skips cloud lead runs without querying SQL`, async () => {
  let queried = false
  const sql = (() => {
    queried = true
    return Promise.resolve([])
  }) as unknown as postgres.Sql
  let pushed = false
  const push = () => {
    pushed = true
    return Promise.resolve({ ok: true as const })
  }
  const run: Run = {
    id: LAST,
    name: `cloud-lead`,
    mode: RunMode.Lead,
    model: `opus`,
    effort: `medium`,
    cwd: `/repo`,
    deadlineSec: 3600,
    budgetMicros: 1_000_000,
    maxTurns: 50,
    allow: [],
    issue: `spy4x/seed#2`,
    startedAt: new Date(`2026-12-06T09:00:00.000Z`),
    endedAt: new Date(`2026-12-06T09:10:00.000Z`),
    status: RunStatus.Failed,
    activity: null,
    costMicros: null,
    turns: null,
    result: null,
    resumeId: null,
    place: RunPlace.Cloud,
  }
  const outcome = await holdOnTwoFailures(
    sql,
    push as unknown as Parameters<typeof holdOnTwoFailures>[1],
    run,
    new Date(`2026-12-06T09:10:00.000Z`),
  )
  expect(outcome).toBeNull()
  expect(queried).toBe(false)
  expect(pushed).toBe(false)
})
