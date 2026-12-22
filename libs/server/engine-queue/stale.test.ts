import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { stoppingGitHub } from "./read-only.ts"
import { CLAIM_COMMENT_MS, CLAIM_READ_MS, resumable, STALE_CLAIM_MS, staleClaims } from "./stale.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)
const SEED = `spy4x/seed`
/** The trusted login whose comments and pull requests count. */
const OWNER = `acme`
/** An ISO time `hours` before {@link NOW}. */
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3600_000).toISOString()
/** An open claimed issue numbered `n`, last updated at `updatedAt`. */
const claimed = (n: number, updatedAt = ago(1)) => ({ ...issue(n, [`in-progress`]), updatedAt })

/** How often `gh` was asked for the label times and for the claim activity. */
const reads = (fake: ReturnType<typeof fakeGh>) => ({
  label: fake.calls.filter((argv) => argv[2]?.endsWith(`/timeline?per_page=100`)).length,
  activity: fake.calls.filter((argv) => argv.some((arg) => arg.includes(`ISSUE_COMMENT`))).length,
})

Deno.test(`a claim is stale when neither its label nor a commit on its pull request is 24 hours new`, async () => {
  const fake = fakeGh()
  fake.labeled.set(`${SEED}#1`, [[ago(30)]])
  fake.labeled.set(`${SEED}#2`, [[ago(2)]])
  fake.labeled.set(`${SEED}#3`, [[ago(30)]])
  fake.labeled.set(`${SEED}#4`, [[ago(30)]])
  fake.activity.set(`${SEED}#3`, [crossRef(`OPEN`, 1)])
  const unreadable = crossRef(`OPEN`, 1)
  unreadable.source.commits.nodes[0].commit.committedDate = `soon`
  fake.activity.set(`${SEED}#4`, [unreadable])
  // 5 has no label event in its timeline; 6 is not claimed at all.
  const issues = [claimed(1), claimed(2), claimed(3), claimed(4), claimed(5), issue(6)]
  expect(await staleClaims(ghCli(fake.exec), SEED, issues, NOW)).toEqual([
    `${SEED}#1`,
    `${SEED}#5`,
  ])
  expect(fake.calls.some((argv) => argv[2]?.includes(`issues/6/`))).toBe(false)
})

Deno.test(`a claim is found stale though GitHub refuses the pull request list, which is never asked`, async () => {
  const fake = fakeGh()
  fake.raw.set(`pr list -R ${SEED}`, `requesting up to 1,000,000 possible nodes`)
  fake.labeled.set(`${SEED}#1`, [[ago(30)]])
  expect(await staleClaims(ghCli(fake.exec), SEED, [claimed(1)], NOW)).toEqual([`${SEED}#1`])
  expect(fake.calls.filter((argv) => argv[1] === `pr`)).toEqual([])
})

Deno.test(`a claim a millisecond past 24 hours is stale, one exactly 24 hours old is not`, async () => {
  const fake = fakeGh()
  const at = NOW.getTime() - STALE_CLAIM_MS
  fake.labeled.set(`${SEED}#1`, [[new Date(at - 1).toISOString()]])
  fake.labeled.set(`${SEED}#2`, [[new Date(at).toISOString()]])
  const issues = [claimed(1), claimed(2)]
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
  return (await staleClaims(ghCli(fake.exec), SEED, [claimed(1)], NOW)).length > 0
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
  expect(await staleClaims(ghCli(fake.exec), SEED, [claimed(1)], NOW)).toEqual([])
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
  fake.failing.add(`${SEED}#1`)
  expect(await staleClaims(github, SEED, [claimed(1), claimed(2)], NOW)).toEqual([`${SEED}#2`])
})

Deno.test(`an issue not updated for 24 hours is judged without reading its label time`, async () => {
  const fake = fakeGh()
  const at = NOW.getTime() - STALE_CLAIM_MS
  const issues = [
    claimed(1, new Date(at - 1).toISOString()),
    claimed(2, new Date(at).toISOString()),
    claimed(3, `soon`),
  ]
  for (const n of [1, 2, 3]) fake.labeled.set(`${SEED}#${n}`, [[ago(30)]])
  expect((await staleClaims(ghCli(fake.exec), SEED, issues, NOW)).length).toBe(3)
  expect(fake.calls.filter((argv) => argv[2]?.includes(`/issues/1/timeline`))).toEqual([])
  expect(reads(fake)).toEqual({ label: 2, activity: 3 })
})

/** `now` moved `ms` past {@link NOW}. */
const later = (ms: number) => new Date(NOW.getTime() + ms)

Deno.test(`what a claim's reads answered is reused for an hour, or until the issue is updated`, async () => {
  const fake = fakeGh()
  const gh = ghCli(fake.exec)
  fake.labeled.set(`${SEED}#1`, [[ago(30)]])
  // The dispatcher wraps its one client anew each pass.
  const pass = (now: Date, updatedAt = ago(1)) =>
    staleClaims(
      stoppingGitHub(gh, new AbortController().signal),
      SEED,
      [claimed(1, updatedAt)],
      now,
    )
  expect(await pass(NOW)).toEqual([`${SEED}#1`])
  expect(await pass(later(CLAIM_READ_MS - 1))).toEqual([`${SEED}#1`])
  expect(reads(fake)).toEqual({ label: 1, activity: 1 })
  await pass(later(CLAIM_READ_MS))
  expect(reads(fake)).toEqual({ label: 2, activity: 2 })
  await pass(later(CLAIM_READ_MS), ago(0))
  expect(reads(fake)).toEqual({ label: 3, activity: 3 })
})

Deno.test(`a remembered claim is judged at the time of the pass`, async () => {
  const fake = fakeGh()
  const github = ghCli(fake.exec)
  fake.labeled.set(`${SEED}#1`, [[ago(30)]])
  fake.activity.set(`${SEED}#1`, [comment(48, `Working on it`)])
  expect(await staleClaims(github, SEED, [claimed(1)], NOW)).toEqual([])
  expect(await staleClaims(github, SEED, [claimed(1)], later(1))).toEqual([`${SEED}#1`])
  expect(reads(fake)).toEqual({ label: 1, activity: 1 })
})

Deno.test(`a failed read is reported by issue number, not remembered and read again`, async () => {
  const fake = fakeGh()
  const github = ghCli(fake.exec)
  const lines: string[] = []
  const pass = () =>
    staleClaims(github, SEED, [claimed(1), claimed(2), claimed(3)], NOW, (line) => lines.push(line))
  fake.failing.add(`${SEED}#1`).add(`${SEED}#3`)
  expect(await pass()).toEqual([`${SEED}#2`])
  expect(lines).toEqual([`${SEED}: could not read the claims on #1, #3; they stay claimed`])
  fake.failing.clear()
  expect(await pass()).toEqual([`${SEED}#1`, `${SEED}#2`, `${SEED}#3`])
  expect(lines.length).toBe(1)
})

Deno.test(`the old engine's own claims and stale claims nobody runs on may be passed over`, () => {
  const ours = resumable([`spy4x/seed#1`], [`spy4x/seed#2`, `spy4x/seed#3`], [
    { issue: `spy4x/seed#3` },
    { issue: null },
  ])
  expect([...ours].sort()).toEqual([`spy4x/seed#1`, `spy4x/seed#2`])
})
