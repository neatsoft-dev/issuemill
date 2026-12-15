import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { CLAIM_COMMENT_MS, resumable, STALE_CLAIM_MS, staleClaims, worksOn } from "./stale.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)
const SEED = `spy4x/seed`
/** The login that owns {@link SEED}: the owner whose comments and pull requests count. */
const OWNER = SEED.split(`/`)[0]
/** An ISO time `hours` before {@link NOW}. */
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3600_000).toISOString()
const pr = (over: Record<string, unknown> = {}) => ({
  title: ``,
  body: ``,
  closingIssuesReferences: null,
  commits: null,
  ...over,
})

Deno.test(`a pull request works on an issue it closes or names as #n, not one that only shares digits`, () => {
  expect(worksOn(pr({ closingIssuesReferences: [{ number: 5 }] }), 5)).toBe(true)
  expect(worksOn(pr({ title: `fix: thing (#5)` }), 5)).toBe(true)
  expect(worksOn(pr({ body: `See https://github.com/spy4x/seed/issues/5` }), 5)).toBe(true)
  expect(worksOn(pr({ title: `#55` }), 5)).toBe(false)
  expect(worksOn(pr({ body: `acme/other#5` }), 5)).toBe(false)
  expect(worksOn(pr({ body: `&#5;` }), 5)).toBe(false)
})

Deno.test(`a claim is stale when neither its label nor a commit on its pull request is 24 hours new`, async () => {
  const fake = fakeGh()
  const claimed = (n: number) => issue(n, [`in-progress`])
  fake.labeled.set(`${SEED}#1`, [[ago(30)]])
  fake.labeled.set(`${SEED}#2`, [[ago(2)]])
  fake.labeled.set(`${SEED}#3`, [[ago(30)]])
  fake.labeled.set(`${SEED}#4`, [[ago(30)]])
  fake.pulls.set(SEED, [
    pr({ title: `#3`, commits: [{ committedDate: ago(1) }] }),
    pr({ title: `#4`, commits: [{ committedDate: `soon` }] }),
    pr({ title: `#9`, commits: [{ committedDate: ago(1) }] }),
  ])
  // 5 has no label event in its timeline; 6 is not claimed at all.
  const issues = [claimed(1), claimed(2), claimed(3), claimed(4), claimed(5), issue(6)]
  expect(await staleClaims(ghCli(fake.exec), SEED, issues, NOW)).toEqual([
    `${SEED}#1`,
    `${SEED}#5`,
  ])
  expect(fake.calls.some((argv) => argv[2]?.includes(`issues/6/`))).toBe(false)
})

Deno.test(`a claim a millisecond past 24 hours is stale, one exactly 24 hours old is not`, async () => {
  const fake = fakeGh()
  const at = NOW.getTime() - STALE_CLAIM_MS
  fake.labeled.set(`${SEED}#1`, [[new Date(at - 1).toISOString()]])
  fake.labeled.set(`${SEED}#2`, [[new Date(at).toISOString()]])
  const issues = [issue(1, [`in-progress`]), issue(2, [`in-progress`])]
  expect(await staleClaims(ghCli(fake.exec), SEED, issues, NOW)).toEqual([`${SEED}#1`])
})

/** An issue comment as the claim activity query answers it, `hours` before {@link NOW}. */
const comment = (hours: number, body: string, login: string | null = OWNER) => ({
  __typename: `IssueComment`,
  createdAt: ago(hours),
  body,
  author: login === null ? null : { login },
})
/**
 * A pull request in another repository that references the issue, opened by `login` (`null` for a
 * deleted account), its newest commit `hours` old (negative: in the future).
 */
const crossRef = (state: string, hours: number, login: string | null = OWNER) => ({
  __typename: `CrossReferencedEvent`,
  source: {
    state,
    author: login === null ? null : { login },
    commits: { nodes: [{ commit: { committedDate: ago(hours) } }] },
  },
})

/** Whether claim #1 of {@link SEED}, labelled 30 hours ago, is stale with these timeline nodes. */
async function staleWith(nodes: unknown[]): Promise<boolean> {
  const fake = fakeGh()
  fake.labeled.set(`${SEED}#1`, [[ago(30)]])
  fake.activity.set(`${SEED}#1`, nodes)
  return (await staleClaims(ghCli(fake.exec), SEED, [issue(1, [`in-progress`])], NOW)).length > 0
}

Deno.test(`a claim with no activity for 30 hours is stale`, async () => {
  expect(await staleWith([])).toBe(true)
})

Deno.test(`the owner's claim comment keeps a claim live for 48 hours`, async () => {
  expect(await staleWith([comment(47, `Working on it in spy4x/seed#2. My session id is x.`)]))
    .toBe(false)
  expect(await staleWith([comment(49, `Working on it in spy4x/seed#2.`)])).toBe(true)
})

Deno.test(`a lead's re-claim naming its run id keeps a claim live, whatever the owner's case`, async () => {
  expect(await staleWith([comment(10, `Resumed. My run id is x.`, OWNER.toUpperCase())])).toBe(
    false,
  )
})

Deno.test(`an owner's comment that claims nothing does not keep a claim live`, async () => {
  expect(await staleWith([comment(1, `Every issue this one waits on is closed.`)])).toBe(true)
})

Deno.test(`an outsider's claim comment does not keep a claim live`, async () => {
  expect(await staleWith([comment(1, `Working on it`, `mallory`)])).toBe(true)
  expect(await staleWith([comment(1, `Working on it`, null)])).toBe(true)
})

Deno.test(`a claim comment a millisecond past 48 hours is stale, one exactly 48 hours old is not`, async () => {
  const at = NOW.getTime() - CLAIM_COMMENT_MS
  const exactly = { ...comment(0, `Working on it`), createdAt: new Date(at).toISOString() }
  const past = { ...comment(0, `Working on it`), createdAt: new Date(at - 1).toISOString() }
  expect(await staleWith([exactly])).toBe(false)
  expect(await staleWith([past])).toBe(true)
})

Deno.test(`a new commit on the owner's open pull request in another repository keeps a claim live`, async () => {
  expect(await staleWith([crossRef(`OPEN`, 2)])).toBe(false)
  expect(await staleWith([crossRef(`OPEN`, 30)])).toBe(true)
})

Deno.test(`an outsider's open pull request that references the issue does not keep a claim live`, async () => {
  expect(await staleWith([crossRef(`OPEN`, 2, `mallory`)])).toBe(true)
})

Deno.test(`an open pull request by a deleted account does not keep a claim live`, async () => {
  expect(await staleWith([crossRef(`OPEN`, 2, null)])).toBe(true)
})

Deno.test(`a commit dated in the future does not keep a claim live`, async () => {
  expect(await staleWith([crossRef(`OPEN`, -10)])).toBe(true)
})

Deno.test(`a claim whose label is new does not read its activity`, async () => {
  const fake = fakeGh()
  fake.labeled.set(`${SEED}#1`, [[ago(1)]])
  fake.activity.set(`${SEED}#1`, [])
  expect(await staleClaims(ghCli(fake.exec), SEED, [issue(1, [`in-progress`])], NOW)).toEqual([])
  expect(fake.calls.filter((argv) => argv.some((arg) => arg.includes(`ISSUE_COMMENT`))))
    .toEqual([])
})

Deno.test(`a new commit on a merged or closed pull request does not keep a claim live`, async () => {
  expect(await staleWith([crossRef(`MERGED`, 1)])).toBe(true)
  expect(await staleWith([crossRef(`CLOSED`, 1)])).toBe(true)
})

Deno.test(`a claim whose activity cannot be read stays live`, async () => {
  expect(await staleWith([{ __typename: 5 }])).toBe(false)
})

Deno.test(`no claim reads nothing from GitHub, and a gh error makes none stale`, async () => {
  const fake = fakeGh()
  const github = ghCli(fake.exec)
  expect(await staleClaims(github, SEED, [issue(1), issue(2, [`p1-critical`])], NOW)).toEqual([])
  expect(fake.calls).toEqual([])
  const issues = [issue(1, [`in-progress`]), issue(2, [`in-progress`])]
  fake.failing.add(`${SEED}#1`)
  expect(await staleClaims(github, SEED, issues, NOW)).toEqual([`${SEED}#2`])
  fake.raw.set(`pr list -R ${SEED}`, `oops`)
  expect(await staleClaims(github, SEED, issues, NOW)).toEqual([])
})

Deno.test(`the old engine's own claims and stale claims nobody runs on may be passed over`, () => {
  const ours = resumable([`spy4x/seed#1`], [`spy4x/seed#2`, `spy4x/seed#3`], [
    { issue: `spy4x/seed#3` },
    { issue: null },
  ])
  expect([...ours].sort()).toEqual([`spy4x/seed#1`, `spy4x/seed#2`])
})
