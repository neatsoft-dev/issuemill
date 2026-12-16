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
  expect(coveredReason(REF, activity(), [], NOW)).toBeNull()
})

Deno.test(`an open closing pull request by the repository's owner covers the issue`, () => {
  expect(coveredReason(REF, activity([], [pr(`acme/shop#9`)]), [], NOW))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`the reason names five closing pull requests, sorted, and counts the rest`, () => {
  const refs = [12, 3, 10, 5, 8, 7, 1].map((n) => pr(`acme/shop#${n}`))
  expect(coveredReason(REF, activity([], refs), [], NOW)).toBe(
    `an open PR closes it: acme/shop#1, acme/shop#3, acme/shop#5, acme/shop#7, acme/shop#8 and 2 more`,
  )
})

Deno.test(`an open closing pull request by another account does not cover the issue`, () => {
  const others = [pr(`acme/shop#9`, true, `stranger`), pr(`acme/shop#10`, true, null)]
  expect(coveredReason(REF, activity([], others), [], NOW)).toBeNull()
})

Deno.test(`the owner's login counts in any case`, () => {
  expect(coveredReason(REF, activity([], [pr(`acme/shop#9`, true, `ACME`)]), [], NOW))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`a merged or closed closing pull request does not cover the issue`, () => {
  expect(coveredReason(REF, activity([], [pr(`acme/shop#9`, false)]), [], NOW)).toBeNull()
})

Deno.test(`an owner's open closing pull request untouched for over 7 days holds nothing`, () => {
  const stale = pr(`acme/shop#9`, true, `acme`, msAgo(PULL_HOLD_MS + 1))
  expect(coveredReason(REF, activity([], [stale]), [], NOW)).toBeNull()
})

Deno.test(`an owner's open closing pull request updated exactly 7 days ago still holds`, () => {
  const edge = pr(`acme/shop#9`, true, `acme`, msAgo(PULL_HOLD_MS))
  expect(coveredReason(REF, activity([], [edge]), [], NOW))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`an owner's open fresh closing pull request created during an ended run of the issue holds nothing`, () => {
  // A failed run 60 to 20 minutes ago left its claim comment and its open pull request.
  const left = activity([comment(40)], [pr(`acme/shop#9`, true, `acme`, ago(25), ago(30))])
  expect(coveredReason(REF, left, [ran(60, 20)], NOW)).toBeNull()
})

Deno.test(`an owner's open fresh closing pull request created outside every ended run holds`, () => {
  const runs = [ran(100, 50), ran(20, 5)]
  expect(
    coveredReason(
      REF,
      activity([], [pr(`acme/shop#9`, true, `acme`, ago(25), ago(30))]),
      runs,
      NOW,
    ),
  )
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`an owner's open fresh closing pull request with an unreadable creation date holds`, () => {
  const bad = pr(`acme/shop#9`, true, `acme`, ago(25), `not a time`)
  expect(coveredReason(REF, activity([], [bad]), [ran(60, 20)], NOW))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`an owner's claim comment younger than two hours holds the issue until two hours after it`, () => {
  expect(coveredReason(REF, activity([comment(119)]), [], NOW)).toBe(claimed(ago(119)))
})

Deno.test(`an owner's claim comment two hours old or older holds nothing`, () => {
  expect(coveredReason(REF, activity([comment(120)]), [], NOW)).toBeNull()
  expect(coveredReason(REF, activity([comment(600)]), [], NOW)).toBeNull()
})

Deno.test(`a claim-worded comment by another account holds nothing`, () => {
  const others = [comment(10, CLAIM, `stranger`), comment(10, CLAIM, null)]
  expect(coveredReason(REF, activity(others), [], NOW)).toBeNull()
})

Deno.test(`an owner's comment without a claim's words holds nothing`, () => {
  expect(coveredReason(REF, activity([comment(10, `Looks good.`)]), [], NOW)).toBeNull()
})

Deno.test(`a fresh claim written during an ended run of the issue is the engine's own and holds nothing`, () => {
  expect(coveredReason(REF, activity([comment(30)]), [ran(60, 20)], NOW)).toBeNull()
  // A run with no end covers the time up to now.
  expect(coveredReason(REF, activity([comment(30)]), [ran(60, null)], NOW)).toBeNull()
})

Deno.test(`a fresh claim outside every ended run of the issue holds it`, () => {
  const runs = [ran(100, 50), ran(20, 5)]
  expect(coveredReason(REF, activity([comment(30)]), runs, NOW)).toBe(claimed(ago(30)))
})

Deno.test(`a closing pull request names the reason over a fresh claim`, () => {
  expect(coveredReason(REF, activity([comment(10)], [pr(`acme/shop#9`)]), [], NOW))
    .toBe(`an open PR closes it: acme/shop#9`)
})

Deno.test(`a claim comment with an unreadable date holds nothing`, () => {
  const bad = { at: `not a time`, author: `acme`, body: CLAIM }
  expect(coveredReason(REF, activity([bad]), [], NOW)).toBeNull()
})

Deno.test(`a claim comment dated in the future holds until two hours after its date`, () => {
  expect(coveredReason(REF, activity([comment(-30)]), [], NOW)).toBe(claimed(ago(-30)))
})

Deno.test(`of several fresh claims the newest names the hold`, () => {
  const claims = [comment(90), comment(15), comment(45)]
  expect(coveredReason(REF, activity(claims), [], NOW)).toBe(claimed(ago(15)))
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

Deno.test(`a failed read of the claim activity holds nothing and names the failure`, async () => {
  const fake = fakeGh()
  fake.failing.add(REF)
  const { reason, line } = await coveredHold(ghCli(fake.exec), REF, [], NOW)
  expect(reason).toBeNull()
  expect(line).toMatch(new RegExp(`^claim activity of ${REF} not read: .*HTTP 502`))
})
