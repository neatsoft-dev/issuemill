/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { ghCli, PENDING_PULLS_MAX } from "./github.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const REF = `spy4x/financy#3`

function setup(): { fake: FakeGh; github: ReturnType<typeof ghCli> } {
  const fake = fakeGh()
  return { fake, github: ghCli(fake.exec) }
}

Deno.test(`a gh failure throws with the command and its error`, async () => {
  const { github } = setup()
  await expect(github.listIssues(`spy4x/financy`)).rejects.toThrow(`gh issue list failed`)
})

Deno.test(`a gh answer that is no JSON throws`, async () => {
  const { fake, github } = setup()
  fake.raw.set(`issue list -R spy4x/financy`, `<html>rate limited</html>`)
  await expect(github.listIssues(`spy4x/financy`)).rejects.toThrow(`printed no JSON`)
})

Deno.test(`a gh answer of the wrong shape throws before anything reads it`, async () => {
  const { fake, github } = setup()
  fake.issues.set(`spy4x/financy`, [{ ...issue(1), author: null } as never])
  await expect(github.listIssues(`spy4x/financy`)).rejects.toThrow(`unexpected shape`)
  fake.milestones.set(`spy4x/financy`, [{ number: 1, title: 7 } as never])
  await expect(github.listMilestones(`spy4x/financy`)).rejects.toThrow(`unexpected shape`)
})

Deno.test(`only open blockers count, by their repository`, async () => {
  const { fake, github } = setup()
  fake.blockedBy.set(REF, [
    { number: 9, state: `open`, repository_url: `https://api.github.com/repos/spy4x/seed` },
    { number: 8, state: `closed`, repository_url: `https://api.github.com/repos/spy4x/seed` },
  ])
  expect(await github.openBlockedBy(REF)).toEqual([`spy4x/seed#9`])
})

Deno.test(`an open pull request, a closed issue or an unreadable one is no open issue`, async () => {
  const { fake, github } = setup()
  fake.views.set(`spy4x/seed#1`, { ...fake.view(issue(1)), url: `https://github.com/x/pull/1` })
  fake.views.set(`spy4x/seed#2`, { ...fake.view(issue(2)), state: `CLOSED` })
  fake.views.set(`spy4x/seed#4`, fake.view(issue(4)))
  expect(await github.isOpenIssue(`spy4x/seed#1`)).toBe(false)
  expect(await github.isOpenIssue(`spy4x/seed#2`)).toBe(false)
  expect(await github.isOpenIssue(`spy4x/seed#3`)).toBe(false)
  expect(await github.isOpenIssue(`spy4x/seed#4`)).toBe(true)
})

Deno.test(`a ref naming . or .. never reaches gh`, async () => {
  const { fake, github } = setup()
  await expect(github.viewIssue(`spy4x/..#1`)).rejects.toThrow(`no owner/repo#n`)
  expect(await github.isOpenIssue(`../x#1`)).toBe(false)
  expect(fake.calls).toEqual([])
})

Deno.test(`a missing parent is none`, async () => {
  const { fake, github } = setup()
  expect(await github.parent(REF)).toBe(null)
  fake.parents.set(REF, {
    number: 21,
    state: `open`,
    repository_url: `https://api.github.com/repos/spy4x/financy`,
  })
  expect(await github.parent(REF)).toBe(`spy4x/financy#21`)
})

Deno.test(`an issue counts as open unless gh shows another state; an unreadable one is open`, async () => {
  const { fake, github } = setup()
  fake.views.set(`spy4x/seed#1`, fake.view(issue(1)))
  fake.views.set(`spy4x/seed#2`, { ...fake.view(issue(2)), state: `CLOSED` })
  fake.views.set(`spy4x/seed#4`, { ...fake.view(issue(4)), state: `MERGED` })
  expect(await github.isOpen(`spy4x/seed#1`)).toBe(true)
  expect(await github.isOpen(`spy4x/seed#2`)).toBe(false)
  expect(await github.isOpen(`spy4x/seed#3`)).toBe(true)
  expect(await github.isOpen(`spy4x/seed#4`)).toBe(false)
  expect(await github.isOpen(`spy4x/..#1`)).toBe(true)
})

Deno.test(`open pull requests are read with what they close and commit, and checked`, async () => {
  const { fake, github } = setup()
  const pr = { title: `t`, body: `b`, closingIssuesReferences: null, commits: [] }
  fake.pulls.set(`spy4x/seed`, [pr])
  expect(await github.openPullRequests(`spy4x/seed`)).toEqual([pr])
  expect(fake.calls.at(-1)).toEqual([
    `gh`,
    `pr`,
    `list`,
    `-R`,
    `spy4x/seed`,
    `--state`,
    `open`,
    `--limit`,
    `100`,
    `--json`,
    `title,body,closingIssuesReferences,commits`,
  ])
  fake.pulls.set(`spy4x/seed`, [{ ...pr, commits: [{ committedDate: 7 }] }])
  await expect(github.openPullRequests(`spy4x/seed`)).rejects.toThrow(`unexpected shape`)
})

const PULL_7 = `https://github.com/spy4x/seed/pull/7`
const checkCalls = (fake: FakeGh) => fake.calls.filter((argv) => argv[2] === `checks`)

Deno.test(`pending checks are found through both ways of naming a pull request`, async () => {
  const { fake, github } = setup()
  fake.checks.set(`spy4x/seed#7`, [`pass`, `pending`])
  fake.checks.set(`spy4x/oko#8`, [`pending`])
  const text = `PR spy4x/seed#7 is open, then https://github.com/spy4x/oko/pull/8 follows.`
  expect(await github.pendingChecks(text)).toEqual([PULL_7, `https://github.com/spy4x/oko/pull/8`])
  expect(fake.calls[0]).toEqual([
    `gh`,
    `pr`,
    `checks`,
    `7`,
    `--repo`,
    `spy4x/seed`,
    `--json`,
    `bucket`,
  ])
})

Deno.test(`a pull request named twice, in either form, is asked about once`, async () => {
  const { fake, github } = setup()
  fake.checks.set(`spy4x/seed#7`, [`pending`])
  const text = `spy4x/seed#7, spy4x/seed#7 and github.com/spy4x/seed/pull/7`
  expect(await github.pendingChecks(text)).toEqual([PULL_7])
  expect(checkCalls(fake).length).toBe(1)
})

Deno.test(`finished checks, or none, are not pending`, async () => {
  const { fake, github } = setup()
  fake.checks.set(`spy4x/seed#7`, [`pass`, `fail`, `skipping`, `cancel`])
  fake.checks.set(`spy4x/seed#8`, [])
  expect(await github.pendingChecks(`spy4x/seed#7 spy4x/seed#8`)).toEqual([])
})

Deno.test(`text naming no pull request asks gh nothing`, async () => {
  const { fake, github } = setup()
  expect(await github.pendingChecks(`Next: fix #7, see /pull/8 and spy4x/seed.`)).toEqual([])
  expect(fake.calls).toEqual([])
})

Deno.test(`a number that is an issue counts as not pending and the next pull request is still read`, async () => {
  const { fake, github } = setup()
  fake.checks.set(`spy4x/seed#7`, [`pending`])
  expect(await github.pendingChecks(`spy4x/seed#3 then spy4x/seed#7`)).toEqual([PULL_7])
})

Deno.test(`unreadable checks output counts as not pending`, async () => {
  for (const output of [`no checks reported`, `{"bucket":"pending"}`, `[1]`, `[null]`, ``]) {
    const { fake, github } = setup()
    fake.raw.set(`pr checks 7 --repo`, output)
    expect(await github.pendingChecks(`spy4x/seed#7`)).toEqual([])
  }
})

Deno.test(`a gh that cannot run counts as not pending`, async () => {
  const github = ghCli(() => Promise.reject(new Error(`gh: not found`)))
  expect(await github.pendingChecks(`spy4x/seed#7`)).toEqual([])
})

Deno.test(`handoff text with many pull requests costs one gh call each up to the limit, one after another`, async () => {
  let running = 0
  let most = 0
  const calls: string[] = []
  const github = ghCli(async (argv) => {
    most = Math.max(most, ++running)
    calls.push(argv[3])
    await Promise.resolve()
    running--
    return { success: true, code: 0, stdout: `[]`, stderr: `` }
  })
  const text = Array.from({ length: 200 }, (_, i) => `spy4x/seed#${i + 1}`).join(` `)
  expect(await github.pendingChecks(text)).toEqual([])
  expect(calls.length).toBe(PENDING_PULLS_MAX)
  expect(most).toBe(1)
})

Deno.test(`hostile handoff text that names no pull request asks gh nothing`, async () => {
  const { fake, github } = setup()
  for (const text of [`a.`.repeat(5_000), `a/`.repeat(5_000), `a`.repeat(10_000)]) {
    expect(await github.pendingChecks(text)).toEqual([])
  }
  expect(fake.calls).toEqual([])
})

Deno.test(`the claim's time is the latest in-progress label over every timeline page, else 0`, async () => {
  const { fake, github } = setup()
  expect(await github.inProgressSince(REF)).toBe(0)
  fake.labeled.set(REF, [[`2026-11-01T00:00:00Z`], [], [`2026-11-03T00:00:00Z`, `not a time`]])
  expect(await github.inProgressSince(REF)).toBe(Date.parse(`2026-11-03T00:00:00Z`))
  expect(fake.calls.at(-1)?.slice(0, 4)).toEqual([
    `gh`,
    `api`,
    `repos/spy4x/financy/issues/3/timeline?per_page=100`,
    `--paginate`,
  ])
  fake.raw.set(`api repos/spy4x/financy/issues/3/timeline?per_page=100 --paginate --jq`, `[1]\n`)
  await expect(github.inProgressSince(REF)).rejects.toThrow(`unexpected shape`)
})
