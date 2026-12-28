import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import { RunStatus, STATUS_NAMES } from "@server/engine-runs/+lib.ts"
import { QueueStatus } from "./queue.ts"
import { RUN_WAITS_MAX, TEXT_MAX } from "./refs.ts"
import {
  type ClaimedItem,
  failedWithNoAnswer,
  LIMITED_REASON,
  namesNoWait,
  parseMerges,
  parseWatches,
  RUN_MERGES_MAX,
  RUN_WATCHES_MAX,
  settlement,
  watchesWithoutAfter,
} from "./settle.ts"

const ISSUE = `acme/seed#7`
const HEAD = `a`.repeat(40)
const MERGE = { pr: `acme/seed#8`, head: HEAD }

const claimed = (over: Partial<ClaimedItem> = {}): ClaimedItem => ({
  issue: ISSUE,
  handoff: `stored`,
  attempts: 0,
  previousEnd: null,
  reason: null,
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

const REFUSAL = `design not approved: the decision has no answer`

Deno.test(`a refused done run is a failed attempt with the refusal as its reason and a section`, () => {
  const row = settlement(
    { status: RunStatus.Failed, result: ANSWER },
    claimed(),
    true,
    undefined,
    REFUSAL,
  )
  expect(row).toMatchObject({ status: QueueStatus.Queued, reason: REFUSAL, attempts: 1 })
  expect(row?.handoff).toMatch(/^H\n\n/)
  expect(row?.handoff).toContain(`Approve as the first option`)
  expect(row?.handoff).toContain(`never close`)
})

Deno.test(`a second refused done run blocks the item`, () => {
  const item = claimed({ attempts: 1 })
  const row = settlement(
    { status: RunStatus.Failed, result: ANSWER },
    item,
    true,
    undefined,
    REFUSAL,
  )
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

Deno.test(`a sample wait keeps the checkpoint for the next lead`, () => {
  const sample = `sample acme/seed 600 after 8676`
  expect(settle(RunStatus.Waiting, { ...ANSWER, waits_on: [sample] })).toMatchObject({
    status: QueueStatus.Waiting,
    handoff: `H`,
    waitsOn: [sample],
  })
})

Deno.test(`sample prose and even a sample entry on a park leave it first in the queue`, () => {
  const sample = `sample acme/seed 600 after 8676`
  for (const waits_on of [[], [sample]]) {
    expect(settle(RunStatus.Parked, { handoff: sample, waits_on })).toMatchObject({
      status: QueueStatus.Queued,
      rank: 0,
      handoff: sample,
      waitsOn: [],
    })
  }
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
    reason: `its run ended waiting but named nothing it waits on: S`,
    waitsOn: [],
  })
})

Deno.test(`a waiting run with no waits and no summary is named by its wait alone`, () => {
  expect(settle(RunStatus.Waiting, { handoff: `H` })?.reason).toBe(
    `its run ended waiting but named nothing it waits on`,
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

  Deno.test(`a ${name} run with no answer past the retry limit says how many runs failed`, () => {
    // Attempts so far, the run's answer, the reason. Recovery takes only the second row.
    for (
      const [attempts, answer, reason] of [
        [0, null, `${name}: no answer`],
        [1, null, `${name}: no answer`],
        [2, null, `${name}: 3 runs failed, the last with no answer`],
        [3, null, `${name}: 4 runs failed, the last with no answer`],
        [2, ANSWER, `${name}: S`],
      ] as const
    ) {
      expect(settle(status, answer, claimed({ attempts }))).toMatchObject({ reason })
    }
  })
}

const SECTION = [
  `## Unpushed work`,
  `- \`/w/fix/a\` on branch \`fix/a\`: 2 commits pushed to origin.`,
]

/** A rescue that pushed everything. */
const RESCUED = { lines: SECTION, unpushed: [] as string[] }

Deno.test(`only a failed, timeout, budget or turns end with no summary and no handoff is unanswered`, () => {
  const failed = [RunStatus.Failed, RunStatus.Timeout, RunStatus.Budget, RunStatus.Turns]
  for (const status of failed) {
    expect(failedWithNoAnswer({ status, result: null }), STATUS_NAMES[status]).toBe(true)
    expect(failedWithNoAnswer({ status, result: { summary: ` `, handoff: `\n` } })).toBe(true)
    expect(failedWithNoAnswer({ status, result: { summary: `S` } })).toBe(false)
    expect(failedWithNoAnswer({ status, result: { handoff: `H` } })).toBe(false)
  }
  for (
    const status of [
      RunStatus.Running,
      RunStatus.Done,
      RunStatus.Parked,
      RunStatus.Blocked,
      RunStatus.Waiting,
      RunStatus.Stopped,
      RunStatus.Limited,
    ]
  ) {
    expect(failedWithNoAnswer({ status, result: null }), STATUS_NAMES[status]).toBe(false)
  }
})

Deno.test(`a rescued failed run keeps the stored handoff, a blank line, then the section`, () => {
  const row = settlement({ status: RunStatus.Failed, result: null }, claimed(), true, RESCUED)
  expect(row).toMatchObject({ reason: `failed: no answer`, attempts: 1 })
  expect(row?.handoff).toBe(`stored\n\n${SECTION.join(`\n`)}`)
  const fresh = settlement(
    { status: RunStatus.Timeout, result: null },
    claimed({ handoff: null }),
    true,
    RESCUED,
  )
  expect(fresh?.handoff).toBe(SECTION.join(`\n`))
})

Deno.test(`a rescued run refused at the usage limit keeps the section and still costs no attempt`, () => {
  const row = settlement({ status: RunStatus.Limited, result: null }, claimed(), true, RESCUED)
  expect(row).toMatchObject({
    reason: `refused by its provider (usage limit or sign-in), no attempt spent`,
    attempts: 0,
  })
  expect(row?.handoff).toBe(`stored\n\n${SECTION.join(`\n`)}`)
})

Deno.test(`a rescue section is kept whole after a stored handoff at the text limit`, () => {
  const item = claimed({ handoff: `x`.repeat(TEXT_MAX) })
  const row = settlement({ status: RunStatus.Failed, result: null }, item, true, RESCUED)
  expect(row?.handoff?.length).toBe(TEXT_MAX)
  expect(row?.handoff?.endsWith(`\n\n${SECTION.join(`\n`)}`)).toBe(true)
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

Deno.test(`each watch without steps is named, and one with steps is not`, () => {
  expect(watchesWithoutAfter([
    { pipeline: `${PIPELINE}0` },
    { pipeline: `${PIPELINE}1`, after: `  ` },
    { pipeline: `${PIPELINE}2`, after: null },
    WATCH,
    { after: null, pipeline: { toString: 1 } },
    null,
  ])).toEqual([`${PIPELINE}0`, `${PIPELINE}1`, `${PIPELINE}2`, `(no pipeline)`, `(no pipeline)`])
  expect(watchesWithoutAfter({ pipeline: PIPELINE })).toEqual([])
  expect(watchesWithoutAfter(undefined)).toEqual([])
})

Deno.test(`the longest list of watches without steps is named up to the limit, each name cut`, () => {
  const named = watchesWithoutAfter(
    Array.from({ length: 1_000 }, () => ({ pipeline: `a`.repeat(10_000) })),
  )
  expect(named.length).toBe(RUN_WATCHES_MAX)
  expect(named[0].length).toBe(240)
})

const TREES = [`/w/fix/a`, `/w/fix/b`]

/** A rescue that left two worktrees' commits on this machine. */
const LEFT = { lines: SECTION, unpushed: TREES }

const PREFIX = `unpushed commits in /w/fix/a, /w/fix/b`

/** The row a run leaves when its rescue left commits unpushed. */
const left = (
  status: RunStatus,
  result: Record<string, unknown> | null,
  item = claimed(),
  startHeld = false,
) => settlement({ status, result }, item, true, LEFT, null, startHeld)

const after = (handoff: string) => `${handoff}\n\n${SECTION.join(`\n`)}`

Deno.test(`a done run on an open issue with unpushed commits is queued with them in its reason`, () => {
  expect(left(RunStatus.Done, ANSWER)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `${PREFIX}: S`,
    handoff: after(`H`),
    attempts: 0,
  })
  expect(left(RunStatus.Done, { summary: `S` })?.handoff).toBe(after(`S`))
  expect(left(RunStatus.Done, {})?.handoff).toBe(after(`stored`))
  expect(left(RunStatus.Done, {})?.reason).toBe(PREFIX)
})

Deno.test(`a second done run with unpushed commits blocks the item with its reason unchanged`, () => {
  const item = claimed({ previousEnd: RunStatus.Done })
  expect(left(RunStatus.Done, ANSWER, item)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `${PREFIX}: done twice, issue still open: S`,
    handoff: after(`H`),
    attempts: 1,
  })
  expect(left(RunStatus.Done, ANSWER, { ...item, attempts: 1 })).toMatchObject({
    status: QueueStatus.Blocked,
    reason: `done twice, issue still open: S`,
    handoff: after(`H`),
  })
})

Deno.test(`a parked run with unpushed commits keeps its merges and watches`, () => {
  expect(left(RunStatus.Parked, { ...ANSWER, merge: [MERGE], watch: [WATCH] })).toMatchObject({
    status: QueueStatus.Queued,
    reason: `${PREFIX}: S`,
    handoff: after(`H`),
    rank: 0,
    merges: [MERGE],
    watches: [WATCH],
  })
})

Deno.test(`a parked run that waits on an issue keeps its reason and gains the lines`, () => {
  expect(left(RunStatus.Parked, { ...ANSWER, waits_on: [`#9`] })).toMatchObject({
    reason: `S`,
    handoff: after(`H`),
    waitsOn: [`acme/seed#9`],
  })
})

Deno.test(`a blocked run with unpushed commits stays blocked and gains the lines`, () => {
  expect(left(RunStatus.Blocked, { summary: `S`, needs_owner: `A token` })).toMatchObject({
    status: QueueStatus.Blocked,
    reason: `A token`,
    handoff: after(`stored`),
    attempts: 0,
  })
})

for (
  const [name, result] of [
    [`an issue`, { waits_on: [`#9`] }],
    [`a JSR version`, { waits_on: [`jsr:@spy4x/ui@1.2.3`] }],
    [`a start date`, { waits_on: [`not before 2026-11-23`] }],
    [`a sentence`, { waits_on: [`the owner's answer`] }],
    [`waits that are no list`, { waits_on: `the next release` }],
    [`what it needs`, { needs_owner: `A token` }],
    [`a decision`, { decision: { question: `Which?` } }],
  ] as const
) {
  Deno.test(`a waiting run naming ${name} keeps waiting and gains the lines`, () => {
    const answered = { ...ANSWER, ...result }
    const usual = settle(RunStatus.Waiting, answered)!
    expect(left(RunStatus.Waiting, answered)).toEqual({ ...usual, handoff: after(`H`) })
    expect(usual.status).toBe(QueueStatus.Waiting)
  })
}

Deno.test(`a waiting run whose issue holds its start keeps waiting and gains the lines`, () => {
  expect(left(RunStatus.Waiting, ANSWER, claimed(), true)).toMatchObject({
    status: QueueStatus.Waiting,
    attempts: 0,
    handoff: after(`H`),
  })
})

Deno.test(`a waiting run that names no wait is a failed attempt with unpushed commits`, () => {
  const answered = { ...ANSWER, waits_on: [` `], needs_owner: null }
  expect(left(RunStatus.Waiting, answered)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `${PREFIX}: S`,
    handoff: after(`H`),
    attempts: 1,
  })
  expect(left(RunStatus.Waiting, answered, claimed({ attempts: 1 }))).toMatchObject({
    status: QueueStatus.Blocked,
    reason: `${PREFIX}: S`,
    attempts: 2,
  })
})

Deno.test(`only blank fields name no wait`, () => {
  expect(namesNoWait(null)).toBe(true)
  expect(namesNoWait({ waits_on: [], needs_owner: ` `, decision: null })).toBe(true)
  expect(namesNoWait({ needs_owner: false })).toBe(true)
  expect(namesNoWait({ waits_on: [7] })).toBe(false)
  expect(namesNoWait({ decision: {} })).toBe(false)
})

Deno.test(`a stopped run with unpushed commits counts no attempt and names them`, () => {
  expect(left(RunStatus.Stopped, ANSWER)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `${PREFIX}: stopped`,
    handoff: after(`H`),
    attempts: 0,
  })
})

Deno.test(`a usage-limit refusal keeps its exact reason with unpushed commits`, () => {
  expect(left(RunStatus.Limited, ANSWER)).toMatchObject({
    reason: LIMITED_REASON,
    handoff: after(`H`),
  })
})

Deno.test(`a failed run with a report and unpushed commits names them and gains the lines`, () => {
  for (const status of [RunStatus.Failed, RunStatus.Timeout, RunStatus.Budget, RunStatus.Turns]) {
    expect(left(status, ANSWER)).toMatchObject({
      reason: `${PREFIX}: ${STATUS_NAMES[status]}: S`,
      handoff: after(`H`),
      attempts: 1,
    })
  }
})

Deno.test(`a design refusal keeps its exact reason, its section, then the lines`, () => {
  const row = settlement(
    { status: RunStatus.Failed, result: ANSWER },
    claimed(),
    true,
    LEFT,
    REFUSAL,
  )
  expect(row?.reason).toBe(REFUSAL)
  expect(row?.handoff).toMatch(/^H\n\nThe owner has not approved/)
  expect(row?.handoff?.endsWith(`\n\n${SECTION.join(`\n`)}`)).toBe(true)
})

Deno.test(`a done item on a closed issue gains no handoff from a rescue`, () => {
  const row = settlement({ status: RunStatus.Done, result: ANSWER }, claimed(), false, LEFT)
  expect(row).toMatchObject({ status: QueueStatus.Done, reason: `S`, handoff: null })
})

Deno.test(`pushed commits add their lines and change no status or reason`, () => {
  for (const status of [RunStatus.Parked, RunStatus.Waiting, RunStatus.Stopped]) {
    const usual = settle(status, ANSWER)!
    expect(settlement({ status, result: ANSWER }, claimed(), true, RESCUED))
      .toEqual({ ...usual, handoff: after(`H`) })
  }
})

Deno.test(`a reported run's lines stay whole after a handoff at the text limit, the reason capped`, () => {
  const big = `x`.repeat(TEXT_MAX)
  const row = left(RunStatus.Done, { summary: big, handoff: big })
  expect(row?.handoff?.length).toBe(TEXT_MAX)
  expect(row?.handoff?.endsWith(`\n\n${SECTION.join(`\n`)}`)).toBe(true)
  expect(row?.reason?.length).toBe(TEXT_MAX)
  expect(row?.reason?.startsWith(PREFIX)).toBe(true)
})

/** A claimed row that a park or stop left with `/w/fix/a` unpushed. */
const heldBack = (over: Partial<ClaimedItem> = {}) =>
  claimed({
    reason: `unpushed commits in /w/fix/a: S`,
    lastRunStatus: RunStatus.Parked,
    ...over,
  })

Deno.test(`the first park with a refused push counts no attempt`, () => {
  expect(left(RunStatus.Parked, ANSWER)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `${PREFIX}: S`,
    attempts: 0,
    rank: 0,
  })
})

Deno.test(`a second park in a row with the same path unpushed counts an attempt`, () => {
  expect(left(RunStatus.Parked, ANSWER, heldBack())).toMatchObject({
    status: QueueStatus.Queued,
    reason: `${PREFIX}: S`,
    handoff: after(`H`),
    attempts: 1,
    rank: 0,
  })
})

Deno.test(`a third park with the same path unpushed blocks the item and names it`, () => {
  expect(left(RunStatus.Parked, ANSWER, heldBack({ attempts: 1 }))).toMatchObject({
    status: QueueStatus.Blocked,
    reason: `${PREFIX}: S`,
    attempts: 2,
  })
})

for (const before of [RunStatus.Stopped, RunStatus.Parked]) {
  Deno.test(`a stop after a ${STATUS_NAMES[before]} run with the same path unpushed counts`, () => {
    const item = heldBack({ lastRunStatus: before })
    expect(left(RunStatus.Stopped, ANSWER, item)).toMatchObject({
      status: QueueStatus.Queued,
      reason: `${PREFIX}: stopped`,
      attempts: 1,
      rank: null,
    })
    expect(left(RunStatus.Stopped, ANSWER, { ...item, attempts: 1 })).toMatchObject({
      status: QueueStatus.Blocked,
      reason: `${PREFIX}: stopped`,
      attempts: 2,
    })
  })
}

Deno.test(`one of two stored paths left unpushed again counts`, () => {
  const item = heldBack({ reason: `unpushed commits in /w/fix/z, /w/fix/b` })
  expect(left(RunStatus.Parked, ANSWER, item)?.attempts).toBe(1)
})

for (
  const [name, over] of [
    [`a different path`, { reason: `unpushed commits in /w/fix/z: S` }],
    [`the path only in the rest`, { reason: `unpushed commits in /w/fix/z: see /w/fix/a` }],
    [`a longer path sharing the prefix`, { reason: `unpushed commits in /w/fix/a-b: S` }],
    [`no stored reason`, { reason: null }],
    [`a failed run before`, { lastRunStatus: RunStatus.Failed }],
    [`a waiting run before`, { lastRunStatus: RunStatus.Waiting }],
    [`a limited run before`, { lastRunStatus: RunStatus.Limited }],
    [`no run before`, { lastRunStatus: null }],
  ] as const
) {
  Deno.test(`a park or stop with ${name} counts no attempt`, () => {
    for (const status of [RunStatus.Parked, RunStatus.Stopped]) {
      expect(left(status, ANSWER, heldBack(over))).toMatchObject({
        status: QueueStatus.Queued,
        attempts: 0,
      })
    }
  })
}

for (
  const [name, handed] of [
    [`merges`, { merge: [MERGE] }],
    [`watches`, { watch: [WATCH] }],
    [`an issue to wait on`, { waits_on: [`#9`] }],
  ] as const
) {
  Deno.test(`a second park that hands over ${name} counts no attempt`, () => {
    expect(left(RunStatus.Parked, { ...ANSWER, ...handed }, heldBack({ attempts: 1 })))
      .toMatchObject({ status: QueueStatus.Queued, attempts: 1 })
  })
}

Deno.test(`a second park with nothing unpushed now counts no attempt`, () => {
  const row = settlement({ status: RunStatus.Parked, result: ANSWER }, heldBack(), true, RESCUED)
  expect(row).toMatchObject({ status: QueueStatus.Queued, reason: `S`, attempts: 0 })
})
