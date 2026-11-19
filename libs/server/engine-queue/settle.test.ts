/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { RunStatus } from "@server/engine-runs/run.ts"
import { QueueStatus } from "./queue.ts"
import { RUN_WAITS_MAX, TEXT_MAX } from "./refs.ts"
import { type ClaimedItem, parseMerges, RUN_MERGES_MAX, settlement } from "./settle.ts"

const ISSUE = `spy4x/seed#7`
const HEAD = `a`.repeat(40)
const MERGE = { pr: `spy4x/seed#8`, head: HEAD }

const claimed = (over: Partial<ClaimedItem> = {}): ClaimedItem => ({
  issue: ISSUE,
  handoff: `stored`,
  attempts: 0,
  lastRunStatus: null,
  ...over,
})

/** The row a run with `status` and `result` leaves on `item`; the issue is open unless told. */
const settle = (
  status: RunStatus,
  result: Record<string, unknown> | null,
  item = claimed(),
  issueOpen = true,
) => settlement({ status, result }, item, issueOpen)

const ANSWER = { summary: `S`, handoff: `H` }

Deno.test(`a done run whose issue is closed makes the item done and clears its handoff`, () => {
  expect(settle(RunStatus.Done, ANSWER, claimed(), false)).toMatchObject({
    status: QueueStatus.Done,
    reason: `S`,
    handoff: null,
    attempts: 0,
  })
})

Deno.test(`a first done run on an open issue queues the item with no attempt counted`, () => {
  expect(settle(RunStatus.Done, ANSWER)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `S`,
    handoff: `H`,
    attempts: 0,
  })
})

Deno.test(`a done run with no handoff carries its summary, else the stored handoff`, () => {
  expect(settle(RunStatus.Done, { summary: `S` })?.handoff).toBe(`S`)
  expect(settle(RunStatus.Done, {})?.handoff).toBe(`stored`)
})

Deno.test(`a second done run on an open issue counts a failed attempt`, () => {
  const item = claimed({ lastRunStatus: RunStatus.Done })
  expect(settle(RunStatus.Done, ANSWER, item)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `done twice, issue still open: S`,
    handoff: `H`,
    attempts: 1,
  })
  expect(settle(RunStatus.Done, null, item)?.reason).toBe(
    `done twice, issue still open: no answer`,
  )
})

Deno.test(`a parked run queues the item first, with its waits and valid merges`, () => {
  const result = {
    ...ANSWER,
    waits_on: [`#9`, `spy4x/oko#1`, `jsr:@spy4x/ui@1.2.3`, `not a ref`],
    merge: [MERGE, { pr: `other/seed#8`, head: HEAD }],
  }
  expect(settle(RunStatus.Parked, result)).toEqual({
    status: QueueStatus.Queued,
    reason: `S`,
    handoff: `H`,
    attempts: 0,
    rank: 0,
    waitsOn: [`spy4x/seed#9`, `spy4x/oko#1`],
    merges: [MERGE],
  })
})

Deno.test(`a parked run with no handoff keeps the stored one and stores no empty merges`, () => {
  expect(settle(RunStatus.Parked, { summary: `S`, merge: [] })).toMatchObject({
    handoff: `stored`,
    merges: null,
  })
})

Deno.test(`a blocked run's reason is its question, else what it needs, else its summary`, () => {
  const decision = { question: `Which one?`, options: [{ label: `A`, detail: `` }], context: `` }
  const needs = { summary: `S`, needs_owner: `A token` }
  expect(settle(RunStatus.Blocked, { ...needs, decision })).toMatchObject({
    status: QueueStatus.Blocked,
    reason: `Which one?`,
    handoff: `stored`,
    attempts: 0,
  })
  expect(settle(RunStatus.Blocked, needs)?.reason).toBe(`A token`)
  expect(settle(RunStatus.Blocked, { summary: `S` })?.reason).toBe(`S`)
})

Deno.test(`a waiting run stores its waits, JSR versions included`, () => {
  const result = { ...ANSWER, waits_on: [`#9`, `jsr:@spy4x/ui@1.2.3`, `not before 2026-11-23`] }
  expect(settle(RunStatus.Waiting, result)).toMatchObject({
    status: QueueStatus.Waiting,
    reason: `S`,
    handoff: `H`,
    waitsOn: [`spy4x/seed#9`, `jsr:@spy4x/ui@1.2.3`],
    merges: null,
  })
})

Deno.test(`a stopped run queues the item with no attempt counted`, () => {
  expect(settle(RunStatus.Stopped, ANSWER)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `stopped`,
    handoff: `H`,
    attempts: 0,
  })
  expect(settle(RunStatus.Stopped, null)?.handoff).toBe(`stored`)
})

for (
  const [status, name] of [
    [RunStatus.Failed, `failed`],
    [RunStatus.Timeout, `timeout`],
    [RunStatus.Budget, `budget`],
    [RunStatus.Turns, `turns`],
  ] as const
) {
  Deno.test(`a ${name} run counts a failed attempt and queues the item again`, () => {
    expect(settle(status, ANSWER)).toMatchObject({
      status: QueueStatus.Queued,
      reason: `${name}: S`,
      handoff: `H`,
      attempts: 1,
    })
    expect(settle(status, null)).toMatchObject({ reason: `${name}: no answer`, handoff: `stored` })
  })

  Deno.test(`a ${name} run that is the item's second failed attempt blocks it`, () => {
    expect(settle(status, ANSWER, claimed({ attempts: 1 }))).toMatchObject({
      status: QueueStatus.Blocked,
      attempts: 2,
    })
  })
}

Deno.test(`a run still running settles nothing`, () => {
  expect(settle(RunStatus.Running, ANSWER)).toBe(null)
})

Deno.test(`a blank handoff or summary never replaces what is stored`, () => {
  const row = settle(RunStatus.Parked, { summary: `  `, handoff: ` \n` })
  expect(row).toMatchObject({ reason: null, handoff: `stored` })
})

Deno.test(`the largest handoff and reason are cut to the text limit`, () => {
  const big = `x`.repeat(TEXT_MAX * 2)
  const row = settle(RunStatus.Failed, { summary: big, handoff: big })
  expect(row?.handoff?.length).toBe(TEXT_MAX)
  expect(row?.reason?.length).toBe(TEXT_MAX)
})

Deno.test(`the longest list of waits keeps its first different entries up to the limit`, () => {
  const refs = Array.from({ length: 10_000 }, (_, i) => `#${i}`)
  const row = settle(RunStatus.Parked, { waits_on: [`#0`, ...refs] })
  expect(row?.waitsOn.length).toBe(RUN_WAITS_MAX)
  expect(row?.waitsOn[1]).toBe(`spy4x/seed#1`)
})

Deno.test(`a reference over the length limit is dropped before any pattern reads it`, () => {
  const long = `${`a`.repeat(1_000_000)}/b#1`
  expect(settle(RunStatus.Waiting, { waits_on: [long] })?.waitsOn).toEqual([])
})

Deno.test(`the longest list of merges keeps the first entries up to the limit`, () => {
  const merges = Array.from({ length: 10_000 }, (_, i) => ({ pr: `spy4x/seed#${i}`, head: HEAD }))
  expect(parseMerges(merges).length).toBe(RUN_MERGES_MAX)
})

Deno.test(`a merge entry keeps only a usable after and a known release`, () => {
  expect(parseMerges([
    { ...MERGE, after: `deploy`, release: `minor` },
    { ...MERGE, after: `  `, release: `huge` },
    { ...MERGE, after: 7 },
  ])).toEqual([{ ...MERGE, after: `deploy`, release: `minor` }, MERGE, MERGE])
})

Deno.test(`a merge entry outside spy4x, or without a full commit, is dropped`, () => {
  expect(parseMerges([
    { pr: `other/seed#8`, head: HEAD },
    { pr: `spy4x/seed#8`, head: `abc123` },
    { pr: 8, head: HEAD },
    null,
    `spy4x/seed#8`,
  ])).toEqual([])
  expect(parseMerges(`spy4x/seed#8`)).toEqual([])
})
