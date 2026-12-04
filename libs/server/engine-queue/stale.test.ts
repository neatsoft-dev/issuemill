/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { resumable, STALE_CLAIM_MS, staleClaims, worksOn } from "./stale.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)
const SEED = `spy4x/seed`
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
