import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { WaitingIssue, WaitingPull } from "@server/engine-queue/+lib.ts"
import { type CheckRule, NO_RULE } from "@server/engine-queue/merge-green.ts"
import {
  ASK_TEXT_MAX,
  askText,
  classify,
  parseOptions,
  REASONS,
  refOfUrl,
  saysGateFailed,
} from "./classify.ts"

// The old engine's cases (`src/waiting.test.ts`), with the same answers.

const NOW = Date.parse(`2026-11-06T18:00:00Z`)
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString()

const issue = (number: number, labels: string[], author = `acme`): WaitingIssue => ({
  number,
  title: `Issue ${number}`,
  url: `https://github.com/acme/shop/issues/${number}`,
  author: { login: author },
  labels: labels.map((name) => ({ name })),
  createdAt: minutesAgo(600),
  updatedAt: minutesAgo(30),
})

const pr = (number: number, over: Partial<WaitingPull> = {}): WaitingPull => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/acme/shop/pull/${number}`,
  author: { login: `acme` },
  createdAt: minutesAgo(600),
  updatedAt: minutesAgo(120),
  statusCheckRollup: [],
  comments: [],
  ...over,
})

const kinds = (issues: WaitingIssue[], prs: WaitingPull[]) =>
  classify(`shop`, issues, prs, NOW).map((row) => [row.url.split(`/`).at(-1), row.kind])

Deno.test(`a manual issue is a manual step, a needs-decision issue a question, others nothing`, () => {
  expect(
    kinds([issue(1, [`manual`]), issue(2, [`needs-decision`]), issue(3, [`p2-high`])], []),
  ).toEqual([[`1`, `manual`], [`2`, `question`]])
})

Deno.test(`an outsider's issue or PR is listed as outside whatever its labels, with their login`, () => {
  const rows = classify(
    `shop`,
    [issue(4, [`manual`], `stranger`), { ...issue(5, []), author: null }],
    [pr(5, { author: { login: `dependabot[bot]` } })],
    NOW,
  )
  expect(rows.map((row) => [row.kind, row.author, row.since])).toEqual([
    [`outside`, `stranger`, minutesAgo(600)],
    [`outside`, `ghost`, minutesAgo(600)],
    [`outside`, `dependabot[bot]`, minutesAgo(600)],
  ])
  expect(rows[0].reason).toBe(`Opened by stranger. Agents leave it alone until you ask.`)
})

Deno.test(`an owner PR whose newest verdict is an agent's failed-gate comment is gate failed`, () => {
  const comment = (body: string, login = `acme`) => ({
    author: { login },
    body,
    createdAt: minutesAgo(10),
  })
  const failed = `<!-- agent -->\nReviewer gate failed twice on the same cause; leaving it open.`
  expect(
    kinds([], [
      pr(6, { comments: [comment(failed)], statusCheckRollup: [{ conclusion: `SUCCESS` }] }),
      // The owner's own words or an outsider's copy: not it. A newer note is no verdict.
      pr(7, {
        comments: [comment(failed.replace(`<!-- agent -->\n`, ``))],
        statusCheckRollup: [{ conclusion: `SUCCESS` }],
      }),
      pr(8, {
        comments: [comment(failed, `stranger`)],
        statusCheckRollup: [{ state: `SUCCESS` }],
      }),
      pr(10, {
        comments: [comment(failed), comment(`I resolved this with the reviewer.`)],
        statusCheckRollup: [{ state: `SUCCESS` }],
      }),
      pr(9, {
        comments: [comment(failed), comment(`<!-- agent -->\nMerged after the fix.`)],
        statusCheckRollup: [{ conclusion: `SUCCESS` }],
      }),
    ]),
  ).toEqual([[`6`, `gate-failed`], [`10`, `gate-failed`], [`9`, `gate-failed`]])
})

Deno.test(`only an explicit negative verdict fails the review`, () => {
  expect(saysGateFailed(`The review failed.`)).toBe(true)
  expect(saysGateFailed(`Reviewer gate passed despite failures on main.`)).toBe(false)
  expect(saysGateFailed(`Resolved the earlier needs-fix.`)).toBe(false)
  for (
    const verdict of [
      `Verdict: needs-fix`,
      `## Verdict: NEEDS-FIX`,
      `Reviewer verdict: needs-fix`,
      `Re-review: needs-fix`,
    ]
  ) {
    expect(saysGateFailed(verdict)).toBe(true)
  }
  // Different sentences, or "gate" inside another word: not it.
  expect(saysGateFailed(`The review passed. The deploy failed.`)).toBe(false)
  expect(saysGateFailed(`The review passed\nA deploy failed`)).toBe(false)
  expect(saysGateFailed(`The tollgate failed`)).toBe(false)
})

Deno.test(`only two successive refusals for the same unresolved cause ask a specific question`, () => {
  const refusal = (cause: string) => ({
    author: { login: `acme` },
    body: `<!-- agent -->\nReviewer gate failed: ${cause}`,
    createdAt: minutesAgo(90),
  })
  const first = refusal(`Lost edits`)
  const second = { ...first, createdAt: minutesAgo(80) }
  const rows = classify(`shop`, [], [
    pr(1, { comments: [first] }),
    pr(2, { comments: [first, refusal(`Bad focus`)] }),
    pr(3, { comments: [first, second] }),
    pr(4, {
      comments: [first, { ...second, body: `<!-- agent -->\nReviewer gate passed.` }, second],
    }),
  ], NOW)
  expect(rows.map((row) => row.reason)).toEqual([
    REASONS[`gate-failed`],
    REASONS[`gate-failed`],
    `Which change should resolve the repeated review finding “Lost edits”?`,
    REASONS[`gate-failed`],
  ])
})

Deno.test(`an owner PR with no passing check is listed only after an hour without an update`, () => {
  expect(
    kinds([], [
      pr(10, { updatedAt: minutesAgo(60), statusCheckRollup: [{ conclusion: `FAILURE` }] }),
      pr(11, { updatedAt: minutesAgo(59) }),
      pr(12, { statusCheckRollup: [{ conclusion: `FAILURE` }, { state: `SUCCESS` }] }),
      pr(13, { statusCheckRollup: null, comments: null }),
    ]),
  ).toEqual([[`10`, `no-green-check`], [`13`, `no-green-check`]])
})

Deno.test(`a needs-decision issue's A and B options come with the pick first, in every written form`, () => {
  const body = (options: string, pick: string) =>
    `## In short\n\n- A note that is no option.\n\n## What I suggest\n\n${options}\n\n${pick}\n\n## Done when\n\n- [ ] A. Not an option either.\n`
  // A bold label, with a detail that wraps onto the next line.
  expect(parseOptions(body(
    `- **A. Keep "Shop".** No work now.\n- **B. Check, then decide.** Run a search,\n  then decide.`,
    `My pick: B, because the check takes minutes.`,
  ))).toEqual([
    { label: `B. Check, then decide`, detail: `Run a search, then decide.` },
    { label: `A. Keep "Shop"`, detail: `No work now.` },
  ])
  // A bold letter only, and a plain letter: the first sentence is the label when it is short.
  expect(parseOptions(body(
    `- **A**: keep it uncapped. Consequence: spikes.\n- **B**: a blocker limit. Consequence: one more setting.`,
    `My pick is **A**.`,
  ))).toEqual([
    { label: `A. Keep it uncapped`, detail: `Consequence: spikes.` },
    { label: `B. A blocker limit`, detail: `Consequence: one more setting.` },
  ])
  const long =
    `Keep Lighthouse on pull requests with one run over three or four key pages and all of them on main`
  expect(
    parseOptions(
      body(`- A. ${long}. Faster.\n- **Option B:** Nightly only.`, `My pick: option A.`),
    ),
  ).toEqual([{ label: `A`, detail: `${long}. Faster.` }, { label: `B. Nightly only`, detail: `` }])
  // Every spacing the old pattern took between "My pick", the colon, the stars and the letter.
  for (const pick of [`My pick:B`, `my pick  :  ** B`, `My pick **B**`, `My pick is: B`]) {
    expect(parseOptions(`- A. Yes.\n- B. No.\n\n${pick}`).map((o) => o.label)).toEqual([
      `B. No`,
      `A. Yes`,
    ])
  }
})

Deno.test(`no pick, one option, a repeated letter or prose gives no options`, () => {
  const two = `- A. One way.\n- B. Another way.`
  expect(parseOptions(two)).toEqual([])
  expect(parseOptions(`${two}\n\nMy pick: C.`)).toEqual([])
  expect(parseOptions(`- A. One way.\n\nMy pick: A.`)).toEqual([])
  expect(parseOptions(`- A. One way.\n- A. Same letter.\n\nMy pick: A.`)).toEqual([])
  expect(parseOptions(`- A list of things.\n- B. Another.\n\nMy pick: B.`)).toEqual([])
  expect(parseOptions(`Option A: a window. Option B: full copies. My pick is A.`)).toEqual([])
  // Indented lists answer several questions in one issue.
  expect(parseOptions(`- **Wrapper.**\n  - A. Capacitor.\n  - B. Native.\n\nMy pick: A.`))
    .toEqual([])
  // With the heading, options outside "What I suggest" are not read.
  expect(
    parseOptions(`## In short\n\n- A. Old.\n- B. Older.\n\n## What I suggest\n\nMy pick: A.\n`),
  ).toEqual([])
  expect(parseOptions(`- A. Yes.\n- B. No.\n\nMy pick: b.`).map((o) => o.label)).toEqual([
    `B. No`,
    `A. Yes`,
  ])
})

Deno.test(`a bold label is cut to 80 characters at a space, and the rest leads the detail`, () => {
  const first = (bold: string, detail = ` Detail here.`) =>
    parseOptions(`- **A. ${bold}.**${detail}\n- B. No.\n\nMy pick: A.`)[0]
  const exact = `x`.repeat(80)
  expect(first(exact)).toEqual({ label: `A. ${exact}`, detail: `Detail here.` })
  // Spaces at 40 and 70: the cut is at the last one at or before 80.
  const head = `${`a`.repeat(40)} ${`c`.repeat(29)}`
  const tail = `b`.repeat(20)
  expect(first(`${head} ${tail}`)).toEqual({
    label: `A. ${head}`,
    detail: `${tail} Detail here.`,
  })
  expect(first(`x`.repeat(81))).toEqual({ label: `A. ${exact}`, detail: `x Detail here.` })
  expect(first(`${head} ${tail}`, ``)).toEqual({ label: `A. ${head}`, detail: tail })
})

Deno.test(`a body past GitHub's limit is read only up to it`, () => {
  const options = `- A. Yes.\n- B. No.\n\n`
  expect(parseOptions(`${options}My pick: B.`).length).toBe(2)
  expect(parseOptions(`${options}${` `.repeat(70_000)}My pick: B.`)).toEqual([])
})

Deno.test(`a pick line built to make the pattern backtrack is read at once`, () => {
  // Milliseconds here; the old pattern's adjacent \s* backtracked in cubic time over the spaces.
  const spaces = ` `.repeat(60_000)
  expect(parseOptions(`- A. Yes.\n- B. No.\n\nMy pick${spaces}:${spaces}Z`)).toEqual([])
})

Deno.test(`a needs-decision issue with options carries them and asks for a pick`, () => {
  const [plain, picks] = classify(
    `shop`,
    [
      { ...issue(2, [`needs-decision`]), body: `Which one?` },
      { ...issue(3, [`needs-decision`]), body: `- A. Yes.\n- B. No.\n\nMy pick: B.` },
    ],
    [],
    NOW,
  )
  expect([plain.options, plain.reason]).toEqual([[], REASONS.question])
  expect(picks.options).toEqual([{ label: `B. No`, detail: `` }, { label: `A. Yes`, detail: `` }])
  expect(picks.reason).toBe(REASONS.pick)
})

Deno.test(`a needs-decision issue's question and a manual issue's step come from its "In short"`, () => {
  const body = (text: string) =>
    `<!-- agent -->\nAsked for by the owner.\n\n## In short\n\n${text}\n\n## Why it matters\n\nCost.`
  const [step, question, pull] = classify(
    `shop`,
    [
      { ...issue(1, [`manual`]), body: body(`Rotate the **Stripe** key.\nThen restart.`) },
      { ...issue(2, [`needs-decision`]), body: body(`Postgres or SQLite?`) },
    ],
    [pr(9)],
    NOW,
  )
  expect([step.text, question.text]).toEqual([
    `Rotate the Stripe key.\nThen restart.`,
    `Postgres or SQLite?`,
  ])
  expect(pull.text).toBe(``)
})

Deno.test(`without "In short", the text is the first paragraph before any heading, without the agent mark`, () => {
  expect(askText(`<!-- agent -->\r\nWhich one?\r\nPick fast.\r\n\r\nMore.`)).toBe(
    `Which one?\nPick fast.`,
  )
  expect(askText(`## What I suggest\n\n- A. Yes.\n- B. No.\n\nMy pick: B.`)).toBe(``)
  expect(askText(``)).toBe(``)
})

Deno.test(`a long question is cut to its limit with an ellipsis`, () => {
  const text = askText(`## In short\n\n${`word `.repeat(1000)}`)
  expect([text.length <= ASK_TEXT_MAX, text.endsWith(`word…`)]).toEqual([true, true])
})

Deno.test(`an issue or PR address gives its reference, any other address none`, () => {
  expect(refOfUrl(`https://github.com/spy4x/seed/issues/3`)).toBe(`spy4x/seed#3`)
  expect(refOfUrl(`https://github.com/spy4x/seed/pull/4`)).toBe(`spy4x/seed#4`)
  expect(refOfUrl(`https://example.com/spy4x/seed/pull/4`)).toBeNull()
})

/** An owner comment `body` behind the agent mark, written `minutes` ago. */
const said = (body: string, minutes: number) => ({
  author: { login: `acme` },
  body: `<!-- agent -->\n${body}`,
  createdAt: minutesAgo(minutes),
})

/** The reason and time of the one row of a PR with `comments`, or `[]` when it has none. */
const verdictRow = (comments: NonNullable<WaitingPull[`comments`]>) =>
  classify(`shop`, [], [
    pr(1, { comments, statusCheckRollup: [{ state: `SUCCESS` }] }),
  ], NOW).flatMap((row) => [row.reason, row.since, row.asked])

const REPEATED = `Which change should resolve the repeated review finding “Lost edits”?`
const refused = (minutes: number) => said(`Reviewer gate failed: Lost edits`, minutes)

for (
  const [name, comment] of [
    [`a stranger's comment`, { ...said(`Reviewer gate passed.`, 70), author: { login: `eve` } }],
    [
      `the owner's unmarked comment`,
      { author: { login: `acme` }, body: `Reviewer gate passed.`, createdAt: minutesAgo(70) },
    ],
    [`a posted owner answer`, said(`<!-- owner-answer x -->\n> ${REPEATED}\n\nRebase.`, 70)],
    [`a progress note`, said(`I rebased after the review passed last week.`, 70)],
  ] as const
) {
  Deno.test(`${name} after two refusals keeps the review question and its time`, () => {
    expect(verdictRow([refused(90), refused(80), comment])).toEqual(
      [REPEATED, minutesAgo(80), minutesAgo(80)],
    )
  })
}

for (
  const [name, body] of [
    [`a passed verdict line`, `Reviewer gate passed on abc1234.`],
    [`a bare gate marker`, `<!-- gate-passed ${`a`.repeat(40)} -->`],
  ]
) {
  Deno.test(`${name} after two refusals clears the review question`, () => {
    expect(verdictRow([refused(90), refused(80), said(body, 70)])).toEqual([])
  })
}

Deno.test(`a pass between two refusals is no repeat, a note between them is`, () => {
  const rows = [`Reviewer gate passed.`, `Rebased on main.`].map((body) =>
    verdictRow([refused(90), said(body, 85), refused(80)])[0]
  )
  expect(rows).toEqual([REASONS[`gate-failed`], REPEATED])
})

// An approval check is red until a person approves the head (spy4x/issuemill#3271).

const HEAD = `a`.repeat(40)
const APPROVALS: CheckRule = { ...NO_RULE, approvals: [`change-approval`] }
const unapproved = { name: `change-approval`, conclusion: `FAILURE` }
const gate = (head: string) => ({
  author: { login: `acme` },
  body: `<!-- agent -->\nGate passed.\n<!-- gate-passed ${head} -->`,
  createdAt: minutesAgo(60),
})
/** The reasons of a gate-passed PR that only waits for its approval check, changed by `over`. */
const approvalAsks = (over: Partial<WaitingPull> = {}, rule = APPROVALS) =>
  classify(
    `shop`,
    [],
    [pr(14, {
      headRefOid: HEAD,
      mergeable: `MERGEABLE`,
      comments: [gate(HEAD)],
      statusCheckRollup: [{ name: `ci`, conclusion: `SUCCESS` }, unapproved],
      ...over,
    })],
    NOW,
    rule,
  ).map((row) => row.reason)

Deno.test(`a PR that only waits for its approval check is asked for, naming the PR, commit and check`, () => {
  const ask = (head: string) =>
    `Get approval for acme/shop#14 at ${head}. Every other check passed; approval needed for: ` +
    `change-approval`
  expect(approvalAsks()).toEqual([ask(`aaaaaaa`)])
  const next = `b`.repeat(40)
  expect(approvalAsks({ headRefOid: next, comments: [gate(next)] })).toEqual([ask(`bbbbbbb`)])
  // Woodpecker reports the canceled wip run of a finished head as an error.
  const wip = { context: `ci/woodpecker/pr/wip`, state: `ERROR` }
  const green = { context: `ci/woodpecker/pr/ci`, state: `SUCCESS` }
  expect(approvalAsks({ statusCheckRollup: [wip, green, unapproved] })).toEqual([ask(`aaaaaaa`)])
})

Deno.test(`one of two approval checks turning green leaves the request of that head as it is`, () => {
  const rule = { ...APPROVALS, approvals: [`change-approval`, `legal`] }
  const asks = [`FAILURE`, `SUCCESS`].map((conclusion) =>
    approvalAsks({ statusCheckRollup: [{ name: `legal`, conclusion }, unapproved] }, rule)
  )
  expect(asks[0]).toHaveLength(1)
  expect(asks[1]).toEqual(asks[0])
})

Deno.test(`no approval is asked for while merge on green does not wait for it alone`, () => {
  const ci = { name: `ci`, conclusion: `SUCCESS` }
  const cases: Partial<WaitingPull>[] = [
    { statusCheckRollup: [ci, { ...unapproved, conclusion: `SUCCESS` }] },
    { statusCheckRollup: [ci, { name: `lint`, conclusion: `FAILURE` }, unapproved] },
    { statusCheckRollup: [ci, { name: `lint`, status: `IN_PROGRESS` }, unapproved] },
    { comments: [] },
    { comments: [gate(`b`.repeat(40))] },
    { mergeable: `CONFLICTING` },
    { title: `[WIP] PR 14` },
    { isDraft: true },
  ]
  for (const over of cases) expect(approvalAsks(over)).toEqual([])
  expect(approvalAsks({}, NO_RULE)).toEqual([])
})
