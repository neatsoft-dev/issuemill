/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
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
