import "@server/engine-settings/testing.ts"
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

/** A `Spend:` line; a `null` budget is the new engine's line with no group limit. */
const SPEND = (today: string, window: string, budget: string | null = `$1000`) =>
  `Spend: ${today} today${
    budget === null ? `` : ` of ${budget}`
  }, ${window} in the window, at API prices.`

Deno.test(`the same lines in another order match, and a line one side has twice is one difference`, () => {
  const old = [`Since x`, ``, `Waiting`, `- acme/a#1: "a"`, `- acme/a#2: "b"`, `- acme/a#2: "b"`]
  const now = [`Since x`, `Waiting`, `- acme/a#2: "b"`, ``, `- acme/a#1: "a"`]
  const compared = compareDigest(pair(old, now))
  expect([compared.matched, compared.unexplained]).toEqual([3, 1])
  expect(lines(old, now)).toEqual([[`old`, `waiting`, `- acme/a#2: "b"`, false]])
})

Deno.test(`the same line in another section does not match`, () => {
  expect(lines([`Since x`, `Waiting`, `- x`], [`Since x`, `Failures`, `- x`])).toEqual([
    [`new`, `failures`, `- x`, false],
    [`old`, `waiting`, `- x`, false],
  ])
})

Deno.test(`the old first line and achievements in the old format stay unexplained`, () => {
  const old = [`Since 2026-11-16 02:00 UTC`, `Achievements`, `shop:`, `#841 title`, `  Note.`]
  const now = [`Since 2026-11-16T02:00:24.000Z:`, `Achievements`, `- acme/shop#841 title`]
  expect(lines(old, now, [])).toEqual([
    [`new`, `since`, `Since 2026-11-16T02:00:24.000Z:`, false],
    [`new`, `achievements`, `- acme/shop#841 title`, false],
    [`old`, `since`, `Since 2026-11-16 02:00 UTC`, false],
    [`old`, `achievements`, `shop:`, false],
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
  const old = [`Since x`, `Obstacles`, `- acme/a#1 "slow CI"`]
  expect(lines(old, [`Since x`])).toEqual([[`old`, `obstacles`, `- acme/a#1 "slow CI"`, true]])
  expect(lines([`Since x`], old)).toEqual([[`new`, `obstacles`, `- acme/a#1 "slow CI"`, false]])
})

Deno.test(`a run block that was running on either side is explained, a finished one is not`, () => {
  const running = [`Runs`, `- tick (running) acme/a#1 $1.00`, `  run ${RUN} wrote "half"`]
  const done = [`Runs`, `- tick (done) acme/a#1 $2.00`, `  run ${RUN} wrote "all"`, `  PR: u`]
  expect(lines([`Since x`, ...running], [`Since x`, ...done]).map((l) => l.at(-1)))
    .toEqual([true, true, true, true, true])
  // Without an id yet, the running block is known by its name and issue.
  expect(lines([`Since x`, `Runs`, `- tick (running) acme/a#1 $1.00`], [`Since x`, ...done]))
    .toEqual([
      [`new`, `runs`, `- tick (done) acme/a#1 $2.00`, true],
      [`new`, `runs`, `  run ${RUN} wrote "all"`, true],
      [`new`, `runs`, `  PR: u`, true],
      [`old`, `runs`, `- tick (running) acme/a#1 $1.00`, true],
    ])
  // A running block on the other side shows no other run id, so it may be this run.
  expect(lines([`Since x`, ...done], [`Since x`, `Runs`, `- tick (running) acme/a#1 $1.00`]))
    .toEqual([
      [`new`, `runs`, `- tick (running) acme/a#1 $1.00`, true],
      [`old`, `runs`, `- tick (done) acme/a#1 $2.00`, true],
      [`old`, `runs`, `  run ${RUN} wrote "all"`, true],
      [`old`, `runs`, `  PR: u`, true],
    ])
  const parked = [`Runs`, `- tick (parked) acme/a#1 $2.00`, `  run ${RUN} wrote "all"`]
  expect(lines([`Since x`, ...parked], [`Since x`, ...done])).toEqual([
    [`new`, `runs`, `- tick (done) acme/a#1 $2.00`, false],
    [`new`, `runs`, `  PR: u`, false],
    [`old`, `runs`, `- tick (parked) acme/a#1 $2.00`, false],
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

Deno.test(`a new Spend line with no budget has the old line's "of $0" budget`, () => {
  expect(
    lines([`Since x`, SPEND(`$1.00`, `$5.00`, `$0`)], [`Since x`, SPEND(`$9.00`, `$5.00`, null)]),
  ).toEqual([
    [`new`, `spend`, SPEND(`$9.00`, `$5.00`, null), true],
    [`old`, `spend`, SPEND(`$1.00`, `$5.00`, `$0`), true],
  ])
})

Deno.test(`two Spend lines with no budget compare by their amounts`, () => {
  expect(
    lines([`Since x`, SPEND(`$1.00`, `$5.00`, null)], [`Since x`, SPEND(`$9.00`, `$5.00`, null)])
      .map((l) => l.at(-1)),
  ).toEqual([true, true])
})

Deno.test(`a new Spend line with no budget against an old "of $200" is unexplained`, () => {
  const run = [`Runs`, `- lead (running) $1.00`]
  expect(
    lines([`Since x`, SPEND(`$1.00`, `$5.00`, `$200`), ...run], [
      `Since x`,
      SPEND(`$1.00`, `$5.00`, null),
      ...run,
    ]).map((l) => l.at(-1)),
  ).toEqual([false, false])
})

Deno.test(`a waiting or failure line or a done issue whose queue row changed later is explained`, () => {
  const old = [`Since x`, `Waiting`, `- acme/a#1 (waits on acme/a#9): "x"`]
  const failure = [`Failures`, `- tick acme/a#2 failed: "y"`, `- blocked acme/a#3: "z"`]
  const done = [`Achievements`, `- acme/a#4 title`, `  https://github.com/acme/a/pull/5`]
  const changed = [`acme/a#1`, `acme/a#2`, `acme/a#3`, `acme/a#4`]
  expect(lines([...old, ...failure], [`Since x`, ...done], changed).map((l) => l.at(-1)))
    .toEqual([true, true, true, true, true])
  // Another issue changed: each stays unexplained, as does the issue it waits on.
  expect(lines([...old, ...failure], [`Since x`, ...done], [`acme/a#9`]).map((l) => l.at(-1)))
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

/** The array methods that walk the array they are called on, each counted as its length. */
const SCANS = [
  `every`,
  `filter`,
  `find`,
  `findIndex`,
  `findLast`,
  `findLastIndex`,
  `flatMap`,
  `forEach`,
  `includes`,
  `indexOf`,
  `lastIndexOf`,
  `map`,
  `reduce`,
  `slice`,
  `some`,
  `splice`,
] as const

/**
 * The steps `run` takes over arrays: each element an array iterator yields (a `for…of`, a spread)
 * plus the length of each array a method in {@link SCANS} is called on. A match that scans the
 * other side once per line makes these grow with the square of the lines, whatever the machine's
 * speed, where a clock limit also fails on a busy machine with nothing wrong.
 */
function arraySteps(run: () => void): number {
  let steps = 0
  const methods = Array.prototype as unknown as Record<string, (...args: unknown[]) => unknown>
  const iterator = Object.getPrototypeOf([][Symbol.iterator]()) as Iterator<unknown>
  const next = iterator.next
  const own = Object.fromEntries(SCANS.map((name) => [name, methods[name]]))
  iterator.next = function (this: Iterator<unknown>, ...args: []) {
    steps++
    return next.apply(this, args)
  }
  for (const name of SCANS) {
    methods[name] = function (this: unknown[], ...args: unknown[]) {
      steps += this.length
      return own[name].apply(this, args)
    }
  }
  try {
    run()
  } finally {
    iterator.next = next
    for (const name of SCANS) methods[name] = own[name]
  }
  return steps
}

Deno.test(`a report's lines are compared in steps that grow in step with them, not with their square`, () => {
  /** The steps to compare a report of `size` lines with the same lines reversed and one more. */
  const steps = (size: number) => {
    const many = Array.from({ length: size }, (_, i) => `- acme/a#${i % 50} (waits on x): "${i}"`)
    const old = [`Since x`, `Waiting`, ...many]
    const now = [`Since x`, `Waiting`, ...many.toReversed(), `- acme/a#1: "new"`]
    const input = pair(old, now)
    let compared: ReturnType<typeof compareDigest> | null = null
    const counted = arraySteps(() => compared = compareDigest(input))
    expect([compared!.matched, compared!.unexplained]).toEqual([size + 1, 1])
    return counted
  }
  const small = steps(1_000)
  // Four times the lines: a linear compare takes about four times the steps, a quadratic one 16.
  expect(steps(4_000)).toBeLessThan(small * 6)
})

const OUTCOMES = (done: number) =>
  `Outcomes: ${done} done, 0 handed to merge, 0 parked with work left, 0 waiting, 0 blocked`
const RUNNING = [`Runs`, `- lead (running) acme/a#1 $1.00`]

Deno.test(`a run handed on one side pairs with the same run still running on the other`, () => {
  const now = [`Since x`, `Runs`, `- lead (handed to merge) acme/a#1 $2.00`]
  expect(lines([`Since x`, ...RUNNING], now)).toEqual([
    [`new`, `runs`, `- lead (handed to merge) acme/a#1 $2.00`, true],
    [`old`, `runs`, `- lead (running) acme/a#1 $1.00`, true],
  ])
})

const OTHER_RUN = `01a1e20f-3a95-767b-a155-bb7ad4b28ecd`
const DEADLINE = (runs: number, cost = `$1.00`) =>
  `Deadline: ${runs} lead run${runs === 1 ? `` : `s`} ended at their deadline, ${cost}`
const OUTCOME_COUNTS = (
  done: number,
  handed: number,
  parked: number,
  waits: number,
  stuck: number,
) =>
  `Outcomes: ${done} done, ${handed} handed to merge, ${parked} parked with work left, ` +
  `${waits} waiting, ${stuck} blocked`

/** Whether each differing line is explained, `running` in the runs part of both texts. */
const verdicts = (old: string[], now: string[], running = RUNNING) =>
  lines([`Since x`, ...old, ...running], [`Since x`, ...now, ...running]).map((l) => l.at(-1))

Deno.test(`one running run does not explain outcome counts far apart`, () => {
  expect(verdicts([OUTCOMES(3)], [OUTCOMES(300)])).toEqual([false, false])
})

Deno.test(`one running run explains outcome counts that each moved by one`, () => {
  expect(verdicts([OUTCOME_COUNTS(3, 2, 1, 1, 0)], [OUTCOME_COUNTS(4, 1, 2, 0, 1)]))
    .toEqual([true, true])
})

Deno.test(`one outcome count past the bound leaves the line unexplained`, () => {
  expect(verdicts([OUTCOME_COUNTS(3, 2, 1, 1, 0)], [OUTCOME_COUNTS(4, 1, 2, 0, 2)]))
    .toEqual([false, false])
})

Deno.test(`one running run does not explain a median wait that moved at the same count`, () => {
  expect(verdicts([`Follow-up runs: merge 2 ($1.00, median wait 12 min)`], [
    `Follow-up runs: merge 2 ($1.00, median wait 99 min)`,
  ])).toEqual([false, false])
})

Deno.test(`one running run does not explain a median wait that appeared at the same count`, () => {
  expect(verdicts([`Follow-up runs: merge 2 ($1.00)`], [
    `Follow-up runs: merge 2 ($1.00, median wait 12 min)`,
  ])).toEqual([false, false])
})

Deno.test(`one running run does not explain a renamed follow-up cause`, () => {
  expect(verdicts([`Follow-up runs: merge 2 ($1.00)`], [`Follow-up runs: conflict 7 ($1.00)`]))
    .toEqual([false, false])
})

Deno.test(`one running run does not explain a deadline line for 9 runs on one side only`, () => {
  expect(verdicts([DEADLINE(9)], [])).toEqual([false])
  expect(verdicts([], [DEADLINE(9)])).toEqual([false])
})

Deno.test(`one running run explains a deadline line for 1 run on one side only`, () => {
  expect(verdicts([DEADLINE(1)], [])).toEqual([true])
  expect(verdicts([], [DEADLINE(1)])).toEqual([true])
})

Deno.test(`one running run explains deadline dollars that grew at the same count`, () => {
  expect(verdicts([DEADLINE(2, `$1.00`)], [DEADLINE(2, `$3.00`)])).toEqual([true, true])
})

Deno.test(`one running run explains a follow-up group whose cost grew at the same count and median`, () => {
  expect(verdicts([`Follow-up runs: merge 2 ($1.00, median wait 12 min)`], [
    `Follow-up runs: merge 2 ($4.00, median wait 12 min)`,
  ])).toEqual([true, true])
})

Deno.test(`one running run does not explain follow-up groups reordered at the same costs`, () => {
  const merge = `merge 2 ($3.00, median wait 5 min)`
  const conflict = `conflict 1 ($1.00, median wait 7 min)`
  expect(verdicts([`Follow-up runs: ${merge}, ${conflict}`], [
    `Follow-up runs: ${conflict}, ${merge}`,
  ])).toEqual([false, false])
})

Deno.test(`one running run explains follow-up groups a real cost change reordered`, () => {
  expect(verdicts([`Follow-up runs: merge 2 ($3.00), conflict 1 ($1.00)`], [
    `Follow-up runs: conflict 1 ($4.00), merge 2 ($3.00)`,
  ])).toEqual([true, true])
})

Deno.test(`one running run does not explain a zero-count line against no line`, () => {
  const deadline = `Deadline: 0 lead runs ended at their deadline, $0.00`
  expect(verdicts([deadline], [])).toEqual([false])
  expect(verdicts([], [deadline])).toEqual([false])
  expect(verdicts([`Follow-up runs: merge 0 ($0.00)`], [])).toEqual([false])
  expect(verdicts([`Follow-up runs: merge 2 ($3.00)`], [
    `Follow-up runs: merge 2 ($3.00), conflict 0 ($0.00)`,
  ])).toEqual([false, false])
})

Deno.test(`one running run does not explain a deadline line with the wrong plural`, () => {
  // The dollars differ too, so only the plural can leave these unexplained.
  const wrong = `Deadline: 1 lead runs ended at their deadline, $2.00`
  expect(verdicts([wrong], [DEADLINE(1)])).toEqual([false, false])
  expect(verdicts([`Deadline: 2 lead run ended at their deadline, $2.00`], [DEADLINE(2)]))
    .toEqual([false, false])
})

Deno.test(`one running run explains a follow-up group whose count moved by one`, () => {
  expect(verdicts([`Follow-up runs: merge 2 ($1.00, median wait 12 min)`], [
    `Follow-up runs: merge 3 ($4.00, median wait 40 min)`,
  ])).toEqual([true, true])
  expect(verdicts([], [`Follow-up runs: merge 1 ($1.00)`])).toEqual([true])
})

Deno.test(`a count line that cannot be read stays unexplained while a run was running`, () => {
  for (
    const [old, now] of [
      [OUTCOMES(3), `Outcomes: 4 done`],
      [`Follow-up runs: merge 2 ($1.00)`, `Follow-up runs: merge two ($1.00)`],
      [`Follow-up runs: merge 2 ($1.00)`, `Follow-up runs: merge 1 ($1.00), merge 1 ($1.00)`],
      [DEADLINE(1), `Deadline: some lead runs ended at their deadline, $1.00`],
    ]
  ) expect(verdicts([old], [now])).toEqual([false, false])
})

Deno.test(`an Outcomes line on one side only stays unexplained while a run was running`, () => {
  expect(verdicts([OUTCOMES(1)], [])).toEqual([false])
})

Deno.test(`with no run running a count moved by one stays unexplained on each line`, () => {
  for (
    const [old, now] of [
      [OUTCOMES(1), OUTCOMES(2)],
      [DEADLINE(1), DEADLINE(2)],
      [`Follow-up runs: merge 1 ($1.00)`, `Follow-up runs: merge 2 ($1.00)`],
    ]
  ) expect(verdicts([old], [now], [])).toEqual([false, false])
})

Deno.test(`with no run running a cost that moved at the same count stays unexplained`, () => {
  expect(verdicts([DEADLINE(2, `$1.00`)], [DEADLINE(2, `$3.00`)], [])).toEqual([false, false])
  expect(verdicts([`Follow-up runs: merge 2 ($1.00)`], [`Follow-up runs: merge 2 ($4.00)`], []))
    .toEqual([false, false])
})

Deno.test(`a count line one side has twice stays unexplained while a run was running`, () => {
  expect(verdicts([DEADLINE(1), DEADLINE(1)], [DEADLINE(1)])).toEqual([false])
})

Deno.test(`two running runs explain a count moved by two and not by three`, () => {
  const two = [`Runs`, `- lead (running) acme/a#1 $1.00`, `- lead (running) acme/a#2 $1.00`]
  expect(verdicts([OUTCOMES(1)], [OUTCOMES(3)], two)).toEqual([true, true])
  expect(verdicts([OUTCOMES(1)], [OUTCOMES(4)], two)).toEqual([false, false])
})

Deno.test(`a run running on both sides counts once, known by its id or its name and issue`, () => {
  const head = `- lead (running) acme/a#1`
  const withId = (cost: string, id = RUN) => [`${head} ${cost}`, `  run ${id} wrote "x"`]
  const moved = (old: string[], now: string[]) =>
    lines([`Since x`, OUTCOMES(1), `Runs`, ...old], [`Since x`, OUTCOMES(3), `Runs`, ...now])
      .filter((l) => l[1] === `since`).map((l) => l.at(-1))
  // The same id on both sides, at a different cost.
  expect(moved(withId(`$1.00`), withId(`$2.00`))).toEqual([false, false])
  // No id on either side.
  expect(moved([`${head} $1.00`], [`${head} $2.00`])).toEqual([false, false])
  // An id on one side only.
  expect(moved(withId(`$1.00`), [`${head} $2.00`])).toEqual([false, false])
  // Two ids are two runs, whatever their name.
  expect(moved(withId(`$1.00`), withId(`$2.00`, OTHER_RUN))).toEqual([true, true])
})

Deno.test(`a run count line that differs stays unexplained when no run was running`, () => {
  const old = [`Since x`, OUTCOMES(1)]
  const now = [`Since x`, OUTCOMES(2), `Follow-up runs: merge 1 ($1.00)`]
  expect(lines(old, now)).toEqual([
    [`new`, `since`, OUTCOMES(2), false],
    [`new`, `since`, `Follow-up runs: merge 1 ($1.00)`, false],
    [`old`, `since`, OUTCOMES(1), false],
  ])
})

Deno.test(`a running run does not explain a first line that differs`, () => {
  expect(lines([`Since x`, ...RUNNING], [`Since y`, ...RUNNING])).toEqual([
    [`new`, `since`, `Since y`, false],
    [`old`, `since`, `Since x`, false],
  ])
})
