import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { CLAIM_HOLD_MS, coveredHold, coveredReason } from "./covered.ts"
import { type ClaimActivity, ghCli } from "./github.ts"
import type { EndedRun } from "./holds.ts"
import { PULL_HOLD_MS } from "./refs.ts"
import { fakeGh } from "./testing/fake-gh.ts"

const REF = `acme/shop#7`
const NOW = new Date(`2026-12-01T12:00:00.000Z`)
const CLAIM = `Working on it in acme/shop#9. My session id is 0193.`

/** The time `minutes` before {@link NOW}, as GitHub writes it. */
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString()

/** Claim activity with these comments and closing pull requests, and no other references. */
const activity = (
  comments: ClaimActivity[`comments`] = [],
  closing: ClaimActivity[`closing`] = [],
): ClaimActivity => ({ comments, pulls: [], closing })

/** A comment by `author` (the repository's owner by default) written `minutes` ago. */
const comment = (minutes: number, body = CLAIM, author: string | null = `acme`) => ({
  at: ago(minutes),
  author,
  body,
})

/** An ended run of the issue between these minutes ago; `null` end for one with no end. */
const ran = (from: number, to: number | null): EndedRun => ({
  status: `parked`,
  startedAt: new Date(ago(from)),
  endedAt: to === null ? null : new Date(ago(to)),
  result: null,
})

/** The reason a claim written at `at` gives. */
const claimed = (at: string) =>
  `another session claimed it at ${at}; held until ${
    new Date(Date.parse(at) + CLAIM_HOLD_MS).toISOString()
  }`

/**
 * A closing pull request, created 90 minutes ago and last updated an hour ago unless `updatedAt`
 * and `createdAt` say otherwise.
 */
const pr = (
  ref: string,
  open = true,
  author: string | null = `acme`,
  updatedAt = ago(60),
  createdAt = ago(90),
) => ({ ref, open, author, updatedAt, createdAt })

/** The time `ms` milliseconds before {@link NOW}. */
const msAgo = (ms: number) => new Date(NOW.getTime() - ms).toISOString()

Deno.test(`an issue with no closing pull request and no comment is not covered`, () => {
  expect(coveredReason(activity(), [], NOW)).toBeNull()
})

Deno.test(`an open closing pull request by the repository's owner covers the issue`, () => {
  expect(coveredReason(activity([], [pr(`acme/shop#9`)]), [], NOW))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`the reason names five closing pull requests, sorted, and counts the rest`, () => {
  const refs = [12, 3, 10, 5, 8, 7, 1].map((n) => pr(`acme/shop#${n}`))
  expect(coveredReason(activity([], refs), [], NOW)).toBe(
    `an open PR closes it: acme/shop#1, acme/shop#3, acme/shop#5, acme/shop#7, acme/shop#8 and 2 more`,
  )
})

Deno.test(`an open closing pull request by another account does not cover the issue`, () => {
  const others = [pr(`acme/shop#9`, true, `stranger`), pr(`acme/shop#10`, true, null)]
  expect(coveredReason(activity([], others), [], NOW)).toBeNull()
})

Deno.test(`the owner's login counts in any case`, () => {
  expect(coveredReason(activity([], [pr(`acme/shop#9`, true, `ACME`)]), [], NOW))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`a merged or closed closing pull request does not cover the issue`, () => {
  expect(coveredReason(activity([], [pr(`acme/shop#9`, false)]), [], NOW)).toBeNull()
})

Deno.test(`an owner's open closing pull request untouched for over 7 days holds nothing`, () => {
  const stale = pr(`acme/shop#9`, true, `acme`, msAgo(PULL_HOLD_MS + 1))
  expect(coveredReason(activity([], [stale]), [], NOW)).toBeNull()
})

Deno.test(`an owner's open closing pull request updated exactly 7 days ago still holds`, () => {
  const edge = pr(`acme/shop#9`, true, `acme`, msAgo(PULL_HOLD_MS))
  expect(coveredReason(activity([], [edge]), [], NOW))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`an owner's open fresh closing pull request created during an ended run of the issue holds nothing`, () => {
  // A failed run 60 to 20 minutes ago left its claim comment and its open pull request.
  const left = activity([comment(40)], [pr(`acme/shop#9`, true, `acme`, ago(25), ago(30))])
  expect(coveredReason(left, [ran(60, 20)], NOW)).toBeNull()
})

Deno.test(`an owner's open fresh closing pull request created outside every ended run holds`, () => {
  const runs = [ran(100, 50), ran(20, 5)]
  expect(
    coveredReason(
      activity([], [pr(`acme/shop#9`, true, `acme`, ago(25), ago(30))]),
      runs,
      NOW,
    ),
  )
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`an owner's open fresh closing pull request with an unreadable creation date holds`, () => {
  const bad = pr(`acme/shop#9`, true, `acme`, ago(25), `not a time`)
  expect(coveredReason(activity([], [bad]), [ran(60, 20)], NOW))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`an owner's claim comment younger than two hours holds the issue until two hours after it`, () => {
  expect(coveredReason(activity([comment(119)]), [], NOW)).toBe(claimed(ago(119)))
})

Deno.test(`an owner's claim comment two hours old or older holds nothing`, () => {
  expect(coveredReason(activity([comment(120)]), [], NOW)).toBeNull()
  expect(coveredReason(activity([comment(600)]), [], NOW)).toBeNull()
})

Deno.test(`a claim-worded comment by another account holds nothing`, () => {
  const others = [comment(10, CLAIM, `stranger`), comment(10, CLAIM, null)]
  expect(coveredReason(activity(others), [], NOW)).toBeNull()
})

Deno.test(`an owner's comment without a claim's words holds nothing`, () => {
  expect(coveredReason(activity([comment(10, `Looks good.`)]), [], NOW)).toBeNull()
})

Deno.test(`a fresh claim written during an ended run of the issue is the engine's own and holds nothing`, () => {
  expect(coveredReason(activity([comment(30)]), [ran(60, 20)], NOW)).toBeNull()
  // A run with no end covers the time up to now.
  expect(coveredReason(activity([comment(30)]), [ran(60, null)], NOW)).toBeNull()
})

Deno.test(`a fresh claim outside every ended run of the issue holds it`, () => {
  const runs = [ran(100, 50), ran(20, 5)]
  expect(coveredReason(activity([comment(30)]), runs, NOW)).toBe(claimed(ago(30)))
})

Deno.test(`a closing pull request names the reason over a fresh claim`, () => {
  expect(coveredReason(activity([comment(10)], [pr(`acme/shop#9`)]), [], NOW))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`a claim comment with an unreadable date holds nothing`, () => {
  const bad = { at: `not a time`, author: `acme`, body: CLAIM }
  expect(coveredReason(activity([bad]), [], NOW)).toBeNull()
})

Deno.test(`a claim comment dated in the future holds until two hours after its date`, () => {
  expect(coveredReason(activity([comment(-30)]), [], NOW)).toBe(claimed(ago(-30)))
})

Deno.test(`of several fresh claims the newest names the hold`, () => {
  const claims = [comment(90), comment(15), comment(45)]
  expect(coveredReason(activity(claims), [], NOW)).toBe(claimed(ago(15)))
})

Deno.test(`the hold reads the issue's claim activity from GitHub`, async () => {
  const fake = fakeGh()
  fake.closedBy.set(REF, [
    {
      number: 9,
      state: `OPEN`,
      createdAt: ago(90),
      updatedAt: ago(60),
      author: { login: `acme` },
      repository: { nameWithOwner: `acme/shop` },
    },
  ])
  expect(await coveredHold(ghCli(fake.exec), REF, [], NOW)).toEqual({
    reason: `an open PR closes it: acme/shop#9`,
    line: null,
  })
})

/** The hold of {@link REF} with one open closing pull request from `head` of `repo`. */
async function holdOf(head: string, repo = `acme/shop`, isCrossRepository = false) {
  const fake = fakeGh()
  fake.closedBy.set(REF, [{
    number: 9,
    state: `OPEN`,
    createdAt: ago(90),
    updatedAt: ago(60),
    author: { login: `acme` },
    repository: { nameWithOwner: repo },
    headRefName: head,
    isCrossRepository,
  }])
  return (await coveredHold(ghCli(fake.exec), REF, [], NOW)).reason
}

Deno.test(`the engine's own bump pull request does not hold its issue`, async () => {
  expect(await holdOf(`chore/library-bump-7`)).toBeNull()
})

Deno.test(`another branch, issue number, repository or a fork still holds the issue`, async () => {
  expect(await holdOf(`feat/x`)).toBe(`an open PR closes it: acme/shop#9`)
  expect(await holdOf(`chore/library-bump-8`)).toBe(`an open PR closes it: acme/shop#9`)
  expect(await holdOf(`chore/library-bump-7`, `acme/blog`))
    .toBe(`an open PR closes it: acme/blog#9`)
  expect(await holdOf(`chore/library-bump-7`, `acme/shop`, true))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`a failed read of the claim activity holds nothing and names the failure`, async () => {
  const fake = fakeGh()
  fake.failing.add(REF)
  const { reason, line } = await coveredHold(ghCli(fake.exec), REF, [], NOW)
  expect(reason).toBeNull()
  expect(line).toMatch(new RegExp(`^claim activity of ${REF} not read: .*HTTP 502`))
})
