/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { compareDigest, type DigestPair, reportSection } from "./report.ts"

const DAY = `2026-11-17`
const AT = new Date(`${DAY}T02:00:29.000Z`)
const SINCE = new Date(`2026-11-16T02:00:24.000Z`)
const RUN = `01a1e20f-3a95-767b-a155-bb7ad4b28ecb`

const pair = (old: string[], now: string[], changed: string[] = []): DigestPair => ({
  at: AT,
  since: SINCE,
  old: old.join(`\n`),
  new: now.join(`\n`),
  changed,
})

/** Each unmatched line as `[only, section, text, explained]`. */
const lines = (old: string[], now: string[], changed: string[] = []) =>
  compareDigest(pair(old, now, changed)).lines.map((line) => [
    line.only,
    line.section,
    line.text,
    line.explained,
  ])

const SPEND = (today: string, window: string, budget = `$1000`) =>
  `Spend: ${today} today of ${budget}, ${window} in the window, at API prices.`

Deno.test(`the same lines in another order match, and a line one side has twice is one difference`, () => {
  const old = [`Since x`, ``, `Waiting`, `- spy4x/a#1: "a"`, `- spy4x/a#2: "b"`, `- spy4x/a#2: "b"`]
  const now = [`Since x`, `Waiting`, `- spy4x/a#2: "b"`, ``, `- spy4x/a#1: "a"`]
  const compared = compareDigest(pair(old, now))
  expect([compared.matched, compared.unexplained]).toEqual([3, 1])
  expect(lines(old, now)).toEqual([[`old`, `waiting`, `- spy4x/a#2: "b"`, false]])
})

Deno.test(`the same line in another section does not match`, () => {
  expect(lines([`Since x`, `Waiting`, `- x`], [`Since x`, `Failures`, `- x`])).toEqual([
    [`new`, `failures`, `- x`, false],
    [`old`, `waiting`, `- x`, false],
  ])
})

Deno.test(`the old first line and achievements in the old format stay unexplained`, () => {
  const old = [`Since 2026-11-16 02:00 UTC`, `Achievements`, `financy:`, `#841 title`, `  Note.`]
  const now = [`Since 2026-11-16T02:00:24.000Z:`, `Achievements`, `- spy4x/financy#841 title`]
  expect(lines(old, now, [])).toEqual([
    [`new`, `since`, `Since 2026-11-16T02:00:24.000Z:`, false],
    [`new`, `achievements`, `- spy4x/financy#841 title`, false],
    [`old`, `since`, `Since 2026-11-16 02:00 UTC`, false],
    [`old`, `achievements`, `financy:`, false],
    [`old`, `achievements`, `#841 title`, false],
    [`old`, `achievements`, `  Note.`, false],
  ])
})

Deno.test(`a line named like an object key is compared as a line, not taken for a header`, () => {
  expect(lines([`Since x`, `Waiting`, `constructor`], [`Since x`])).toEqual([
    [`old`, `waiting`, `constructor`, false],
  ])
})

Deno.test(`an old obstacle is explained, a new-only one is not`, () => {
  const old = [`Since x`, `Obstacles`, `- spy4x/a#1 "slow CI"`]
  expect(lines(old, [`Since x`])).toEqual([[`old`, `obstacles`, `- spy4x/a#1 "slow CI"`, true]])
  expect(lines([`Since x`], old)).toEqual([[`new`, `obstacles`, `- spy4x/a#1 "slow CI"`, false]])
})

Deno.test(`a run block that was running on either side is explained, a finished one is not`, () => {
  const running = [`Runs`, `- tick (running) spy4x/a#1 $1.00`, `  run ${RUN} wrote "half"`]
  const done = [`Runs`, `- tick (done) spy4x/a#1 $2.00`, `  run ${RUN} wrote "all"`, `  PR: u`]
  expect(lines([`Since x`, ...running], [`Since x`, ...done]).map((l) => l.at(-1)))
    .toEqual([true, true, true, true, true])
  // Without an id yet, the running block is known by its name and issue.
  expect(lines([`Since x`, `Runs`, `- tick (running) spy4x/a#1 $1.00`], [`Since x`, ...done]))
    .toEqual([
      [`new`, `runs`, `- tick (done) spy4x/a#1 $2.00`, true],
      [`new`, `runs`, `  run ${RUN} wrote "all"`, true],
      [`new`, `runs`, `  PR: u`, true],
      [`old`, `runs`, `- tick (running) spy4x/a#1 $1.00`, true],
    ])
  // A running block on the other side shows no other run id, so it may be this run.
  expect(lines([`Since x`, ...done], [`Since x`, `Runs`, `- tick (running) spy4x/a#1 $1.00`]))
    .toEqual([
      [`new`, `runs`, `- tick (running) spy4x/a#1 $1.00`, true],
      [`old`, `runs`, `- tick (done) spy4x/a#1 $2.00`, true],
      [`old`, `runs`, `  run ${RUN} wrote "all"`, true],
      [`old`, `runs`, `  PR: u`, true],
    ])
  const parked = [`Runs`, `- tick (parked) spy4x/a#1 $2.00`, `  run ${RUN} wrote "all"`]
  expect(lines([`Since x`, ...parked], [`Since x`, ...done])).toEqual([
    [`new`, `runs`, `- tick (done) spy4x/a#1 $2.00`, false],
    [`new`, `runs`, `  PR: u`, false],
    [`old`, `runs`, `- tick (parked) spy4x/a#1 $2.00`, false],
  ])
})

Deno.test(`a running block without an id does not explain another run of the same name`, () => {
  const A = `01a1e20f-3a95-767b-a155-bb7ad4b28eca`
  const runA = [`- plan (done) $0.43`, `  run ${A} wrote "ordered the queue"`]
  // The running block pairs with its identical head on the other side, so run A is its own run.
  expect(lines([`Since x`, `Runs`, ...runA, `- plan (running) $0.01`], [
    `Since x`,
    `Runs`,
    `- plan (running) $0.01`,
  ])).toEqual([
    [`old`, `runs`, `- plan (done) $0.43`, false],
    [`old`, `runs`, `  run ${A} wrote "ordered the queue"`, false],
  ])
  // Run A shown on the running block's side too is another run than the running one, so the
  // running run is the other `plan` run.
  expect(lines([`Since x`, `Runs`, ...runA, `- plan (running) $0.01`], [
    `Since x`,
    `Runs`,
    `- plan (done) $0.50`,
    `  run ${A} wrote "ordered the queue"`,
    `- plan (done) $0.20`,
  ])).toEqual([
    [`new`, `runs`, `- plan (done) $0.50`, false],
    [`new`, `runs`, `- plan (done) $0.20`, true],
    [`old`, `runs`, `- plan (done) $0.43`, false],
    [`old`, `runs`, `- plan (running) $0.01`, true],
  ])
})

Deno.test(`a block paired with an identical head is no candidate for a running block without an id`, () => {
  const old = [`Since x`, `Runs`, `- plan (done) $0.43`, `- plan (running) $0.01`]
  const now = [`Since x`, `Runs`, `- plan (done) $0.43`, `- plan (done) $0.20`]
  expect(lines(old, now)).toEqual([
    [`new`, `runs`, `- plan (done) $0.20`, true],
    [`old`, `runs`, `- plan (running) $0.01`, true],
  ])
})

/** Two finished `plan` runs, either of which may be one `plan` run the other side shows running. */
const TWO_PLANS = [
  `Since x`,
  `Runs`,
  `- plan (done) $0.43`,
  `  run 01a1e20f-3a95-767b-a155-bb7ad4b28eca wrote "ordered the queue"`,
  `- plan (done) $0.38`,
  `  run 01a1e20f-3a95-767b-a155-bb7ad4b28ecc wrote "ordered it again"`,
]
const ONE_RUNNING_PLAN = [`Since x`, `Runs`, `- plan (running) $0.01`]
const unexplainedPlans = (only: string) =>
  TWO_PLANS.slice(2).map((text) => [only, `runs`, text, false])

Deno.test(`a new running block without an id explains neither of two old runs of its name`, () => {
  expect(lines(TWO_PLANS, ONE_RUNNING_PLAN)).toEqual([
    [`new`, `runs`, `- plan (running) $0.01`, true],
    ...unexplainedPlans(`old`),
  ])
})

Deno.test(`an old running block without an id explains neither of two new runs of its name`, () => {
  expect(lines(ONE_RUNNING_PLAN, TWO_PLANS)).toEqual([
    ...unexplainedPlans(`new`),
    [`old`, `runs`, `- plan (running) $0.01`, true],
  ])
})

Deno.test(`a Spend line that differs only in today's amount is explained`, () => {
  expect(lines([`Since x`, SPEND(`$1.00`, `$5.00`)], [`Since x`, SPEND(`$9.00`, `$5.00`)]))
    .toEqual([
      [`new`, `spend`, SPEND(`$9.00`, `$5.00`), true],
      [`old`, `spend`, SPEND(`$1.00`, `$5.00`), true],
    ])
})

Deno.test(`a Spend line whose window amount differs is explained only while a run was running`, () => {
  const old = [
    `Since x`,
    SPEND(`$1.00`, `$5.00`),
    `Merged issues per $100, this window: 20.0 (1 merged for $5.00)`,
  ]
  const now = [
    `Since x`,
    SPEND(`$1.00`, `$6.00`),
    `Merged issues per $100, this window: 16.7 (1 merged for $6.00)`,
  ]
  expect(lines(old, now).map((l) => l.at(-1))).toEqual([false, false, false, false])
  const run = [`Runs`, `- lead (running) $1.00`]
  expect(lines([...old, ...run], [...now, ...run]).map((l) => l.at(-1)))
    .toEqual([true, true, true, true])
})

Deno.test(`a Spend line with another budget is unexplained, a run running or not`, () => {
  const run = [`Runs`, `- lead (running) $1.00`]
  expect(
    lines([`Since x`, SPEND(`$1.00`, `$5.00`), ...run], [
      `Since x`,
      SPEND(`$1.00`, `$5.00`, `$200`),
      ...run,
    ]).map((l) => l.at(-1)),
  ).toEqual([false, false])
})

Deno.test(`a waiting or failure line or a done issue whose queue row changed later is explained`, () => {
  const old = [`Since x`, `Waiting`, `- spy4x/a#1 (waits on spy4x/a#9): "x"`]
  const failure = [`Failures`, `- tick spy4x/a#2 failed: "y"`, `- blocked spy4x/a#3: "z"`]
  const done = [`Achievements`, `- spy4x/a#4 title`, `  https://github.com/spy4x/a/pull/5`]
  const changed = [`spy4x/a#1`, `spy4x/a#2`, `spy4x/a#3`, `spy4x/a#4`]
  expect(lines([...old, ...failure], [`Since x`, ...done], changed).map((l) => l.at(-1)))
    .toEqual([true, true, true, true, true])
  // Another issue changed: each stays unexplained, as does the issue it waits on.
  expect(lines([...old, ...failure], [`Since x`, ...done], [`spy4x/a#9`]).map((l) => l.at(-1)))
    .toEqual([false, false, false, false, false])
})

Deno.test(`an open-lesson line and the loop line are explained, a slow step is not`, () => {
  const old = [
    `Since x`,
    `Bottlenecks`,
    `- ci-red (6 open, 220 min): "x"`,
    `- slow Bash 300s`,
    `The loop is running.`,
  ]
  expect(lines(old, [`Since x`, `The loop is paused: "x"`])).toEqual([
    [`new`, `loop`, `The loop is paused: "x"`, true],
    [`old`, `bottlenecks`, `- ci-red (6 open, 220 min): "x"`, true],
    [`old`, `bottlenecks`, `- slow Bash 300s`, false],
    [`old`, `loop`, `The loop is running.`, true],
  ])
})

Deno.test(`a day without an old report is never clean and says why`, () => {
  expect(reportSection({ day: DAY, table: true, digests: [] })).toEqual({
    clean: false,
    note: `the old engine wrote no daily report on ${DAY} (UTC)`,
    explained: 0,
    unexplained: 0,
    digests: [],
  })
  expect(reportSection({ day: DAY, table: false, digests: [] }).note)
    .toBe(`the old engine's file has no digests table`)
})

Deno.test(`the section is clean only when every report's every difference is explained`, () => {
  const clean = pair([`Since x`, `The loop is running.`], [`Since x`])
  expect(reportSection({ day: DAY, table: true, digests: [clean] }))
    .toMatchObject({ clean: true, note: null, explained: 1, unexplained: 0 })
  const not = pair([`Since x`, `Runs`, `- lead (done) $1.00`], [`Since x`])
  expect(reportSection({ day: DAY, table: true, digests: [clean, not] }))
    .toMatchObject({ clean: false, explained: 1, unexplained: 1 })
})

Deno.test(`a report of 20,000 lines (over 100 KB) is compared in linear time`, () => {
  const many = Array.from({ length: 20_000 }, (_, i) => `- spy4x/a#${i % 50} (waits on x): "${i}"`)
  const old = [`Since x`, `Waiting`, ...many]
  const now = [`Since x`, `Waiting`, ...many.toReversed(), `- spy4x/a#1: "new"`]
  expect(old.join(`\n`).length).toBeGreaterThan(100_000)
  const started = performance.now()
  const compared = compareDigest(pair(old, now))
  expect([compared.matched, compared.unexplained]).toEqual([20_001, 1])
  expect(performance.now() - started).toBeLessThan(2000)
})
