import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import { RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { QueueStatus } from "./queue.ts"
import { RUN_WAITS_MAX, TEXT_MAX } from "./refs.ts"
import {
  type ClaimedItem,
  needsRescue,
  parseMerges,
  parseWatches,
  RUN_MERGES_MAX,
  RUN_WATCHES_MAX,
  settlement,
} from "./settle.ts"

const ISSUE = `acme/seed#7`
const HEAD = `a`.repeat(40)
const MERGE = { pr: `acme/seed#8`, head: HEAD }

const claimed = (over: Partial<ClaimedItem> = {}): ClaimedItem => ({
  issue: ISSUE,
  handoff: `stored`,
  attempts: 0,
  previousEnd: null,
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

const REFUSAL = `design not approved: the decision has no answer`

Deno.test(`a refused done run is a failed attempt with the refusal as its reason and a section`, () => {
  const row = settlement({ status: RunStatus.Failed, result: ANSWER }, claimed(), true, [], REFUSAL)
  expect(row).toMatchObject({ status: QueueStatus.Queued, reason: REFUSAL, attempts: 1 })
  expect(row?.handoff).toMatch(/^H\n\n/)
  expect(row?.handoff).toContain(`Approve as the first option`)
  expect(row?.handoff).toContain(`never close`)
})

Deno.test(`a second refused done run blocks the item`, () => {
  const item = claimed({ attempts: 1 })
  const row = settlement({ status: RunStatus.Failed, result: ANSWER }, item, true, [], REFUSAL)
  expect(row).toMatchObject({ status: QueueStatus.Blocked, reason: REFUSAL, attempts: 2 })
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

Deno.test(`a done run on an open issue after a failed lead run counts no attempt`, () => {
  expect(settle(RunStatus.Done, ANSWER, claimed({ previousEnd: RunStatus.Failed })))
    .toMatchObject({ status: QueueStatus.Queued, reason: `S`, attempts: 0 })
})

Deno.test(`a done run on a closed issue after a done lead run makes the item done`, () => {
  expect(settle(RunStatus.Done, ANSWER, claimed({ previousEnd: RunStatus.Done }), false))
    .toMatchObject({ status: QueueStatus.Done, reason: `S`, attempts: 0 })
})

Deno.test(`a done run on an open issue after a done lead run counts a failed attempt`, () => {
  const item = claimed({ previousEnd: RunStatus.Done })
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
    waits_on: [`#9`, `acme/oko#1`, `jsr:@spy4x/ui@1.2.3`, `not a ref`],
    merge: [MERGE, { pr: `other/seed#8`, head: HEAD }],
  }
  expect(settle(RunStatus.Parked, result)).toEqual({
    status: QueueStatus.Queued,
    reason: `S`,
    handoff: `H`,
    attempts: 0,
    rank: 0,
    waitsOn: [`acme/seed#9`, `acme/oko#1`],
    merges: [MERGE],
    watches: null,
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
    waitsOn: [`acme/seed#9`, `jsr:@spy4x/ui@1.2.3`],
    merges: null,
  })
})

Deno.test(`a waiting run that names nothing it waits on says so first, then its summary`, () => {
  expect(settle(RunStatus.Waiting, { ...ANSWER, waits_on: [] })).toMatchObject({
    status: QueueStatus.Waiting,
    reason: `waits until its issue changes or for 24 hours, its run named nothing it waits on: S`,
    waitsOn: [],
  })
})

Deno.test(`a waiting run with no waits and no summary is named by its wait alone`, () => {
  expect(settle(RunStatus.Waiting, { handoff: `H` })?.reason).toBe(
    `waits until its issue changes or for 24 hours, its run named nothing it waits on`,
  )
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

Deno.test(`a run refused at the usage limit queues the item with no attempt counted, even its second`, () => {
  expect(settle(RunStatus.Limited, null)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `refused by its provider (usage limit or sign-in), no attempt spent`,
    handoff: `stored`,
    attempts: 0,
  })
  expect(settle(RunStatus.Limited, null, claimed({ attempts: 1 }))).toMatchObject({
    status: QueueStatus.Queued,
    attempts: 1,
  })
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

const RESCUED = [
  `## Unpushed work`,
  `- \`/w/fix/a\` on branch \`fix/a\`: 2 commits pushed to origin.`,
]

Deno.test(`only a failed, timeout, budget, turns or limited end with no summary and no handoff is rescued`, () => {
  for (
    const status of [
      RunStatus.Failed,
      RunStatus.Timeout,
      RunStatus.Budget,
      RunStatus.Turns,
      RunStatus.Limited,
    ]
  ) {
    expect(needsRescue({ status, result: null }), STATUS_NAMES[status]).toBe(true)
    expect(needsRescue({ status, result: { summary: ` `, handoff: `\n` } })).toBe(true)
    expect(needsRescue({ status, result: { summary: `S` } })).toBe(false)
    expect(needsRescue({ status, result: { handoff: `H` } })).toBe(false)
  }
  for (
    const status of [
      RunStatus.Running,
      RunStatus.Done,
      RunStatus.Parked,
      RunStatus.Blocked,
      RunStatus.Waiting,
      RunStatus.Stopped,
    ]
  ) {
    expect(needsRescue({ status, result: null }), STATUS_NAMES[status]).toBe(false)
  }
})

Deno.test(`a rescued failed run keeps the stored handoff, a blank line, then the section`, () => {
  const row = settlement({ status: RunStatus.Failed, result: null }, claimed(), true, RESCUED)
  expect(row).toMatchObject({ reason: `failed: no answer`, attempts: 1 })
  expect(row?.handoff).toBe(`stored\n\n${RESCUED.join(`\n`)}`)
  const fresh = settlement(
    { status: RunStatus.Timeout, result: null },
    claimed({ handoff: null }),
    true,
    RESCUED,
  )
  expect(fresh?.handoff).toBe(RESCUED.join(`\n`))
})

Deno.test(`a rescued run refused at the usage limit keeps the section and still costs no attempt`, () => {
  const row = settlement({ status: RunStatus.Limited, result: null }, claimed(), true, RESCUED)
  expect(row).toMatchObject({
    reason: `refused by its provider (usage limit or sign-in), no attempt spent`,
    attempts: 0,
  })
  expect(row?.handoff).toBe(`stored\n\n${RESCUED.join(`\n`)}`)
})

Deno.test(`a rescue section is kept whole after a stored handoff at the text limit`, () => {
  const item = claimed({ handoff: `x`.repeat(TEXT_MAX) })
  const row = settlement({ status: RunStatus.Failed, result: null }, item, true, RESCUED)
  expect(row?.handoff?.length).toBe(TEXT_MAX)
  expect(row?.handoff?.endsWith(`\n\n${RESCUED.join(`\n`)}`)).toBe(true)
})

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
  expect(row?.waitsOn[1]).toBe(`acme/seed#1`)
})

Deno.test(`a reference over the length limit is dropped before any pattern reads it`, () => {
  const long = `${`a`.repeat(1_000_000)}/b#1`
  expect(settle(RunStatus.Waiting, { waits_on: [long] })?.waitsOn).toEqual([])
})

Deno.test(`the longest list of merges keeps the first entries up to the limit`, () => {
  const merges = Array.from({ length: 10_000 }, (_, i) => ({ pr: `acme/seed#${i}`, head: HEAD }))
  expect(parseMerges(merges).length).toBe(RUN_MERGES_MAX)
})

Deno.test(`a merge entry keeps only a usable after and a known release`, () => {
  expect(parseMerges([
    { ...MERGE, after: `deploy`, release: `minor` },
    { ...MERGE, after: `  `, release: `huge` },
    { ...MERGE, after: 7 },
  ])).toEqual([{ ...MERGE, after: `deploy`, release: `minor` }, MERGE, MERGE])
})

Deno.test(`a merge entry outside acme, or without a full commit, is dropped`, () => {
  expect(parseMerges([
    { pr: `other/seed#8`, head: HEAD },
    { pr: `acme/seed#8`, head: `abc123` },
    { pr: 8, head: HEAD },
    null,
    `acme/seed#8`,
  ])).toEqual([])
  expect(parseMerges(`acme/seed#8`)).toEqual([])
})

const PIPELINE = `https://ci.example.com/repos/7/pipeline/41`
const WATCH = { pipeline: PIPELINE, after: `deploy` }

Deno.test(`a parked run stores its pipeline watches; another end stores none`, () => {
  expect(settle(RunStatus.Parked, { ...ANSWER, watch: [WATCH] })?.watches).toEqual([WATCH])
  expect(settle(RunStatus.Parked, { ...ANSWER, watch: [] })?.watches).toBeNull()
  expect(settle(RunStatus.Waiting, { ...ANSWER, watch: [WATCH] })?.watches).toBeNull()
})

Deno.test(`a watch address on any other host is dropped`, () => {
  expect(parseWatches([
    { pipeline: `https://evil.example/repos/7/pipeline/41`, after: `deploy` },
    { pipeline: `https://ci.example.com.evil.example/repos/7/pipeline/41`, after: `deploy` },
    { pipeline: `http://ci.example.com/repos/7/pipeline/41`, after: `deploy` },
    { pipeline: `https://user@ci.example.com/repos/7/pipeline/41`, after: `deploy` },
  ])).toEqual([])
})

Deno.test(`without a Woodpecker no watch is kept`, () => {
  setInstall({ ...TEST_INSTALL, woodpeckerUrl: null })
  try {
    expect(parseWatches([WATCH])).toEqual([])
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`a watch keeps only its pipeline's address and needs steps`, () => {
  expect(parseWatches([
    { pipeline: `${PIPELINE}/steps\n## Injected`, after: `deploy`, pendingSince: `x` },
    { pipeline: PIPELINE, after: `  ` },
    { pipeline: PIPELINE },
    { pipeline: `${PIPELINE}/${`a`.repeat(300)}`, after: `deploy` },
    null,
  ])).toEqual([WATCH])
  expect(parseWatches(WATCH)).toEqual([])
})

Deno.test(`the longest list of watches keeps the first entries, each step cut to the limit`, () => {
  const watches = Array.from(
    { length: 1_000 },
    () => ({ ...WATCH, after: `a`.repeat(TEXT_MAX + 9) }),
  )
  const kept = parseWatches(watches)
  expect(kept.length).toBe(RUN_WATCHES_MAX)
  expect(kept[0].after?.length).toBe(TEXT_MAX)
})
