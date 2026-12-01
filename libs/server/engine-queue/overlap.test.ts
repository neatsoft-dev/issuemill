/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { otherRunOverlap, unreadClosing } from "./overlap.ts"
import { anotherRunWorks } from "./queue.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { running } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"

const ISSUE = `spy4x/pursekin#5`
const PR = `spy4x/pursekin#12`

/** A fake `gh` where `spy4x/pursekin#5` and `#6` are issues and `#12` is a PR closing `#5`. */
function setup() {
  const fake = fakeGh()
  for (const n of [5, 6]) {
    fake.views.set(`spy4x/pursekin#${n}`, fake.view(issue(n), `spy4x/pursekin`))
  }
  const closed = { number: 5, repository: { name: `pursekin`, owner: { login: `spy4x` } } }
  fake.closing.set(PR, [closed])
  const check = (...issues: (string | null)[]) =>
    otherRunOverlap(ghCli(fake.exec), issues.map((issue) => running({ issue })))
  return { fake, check }
}

Deno.test(`an issue whose closing pull request a run works on is skipped, naming that run`, async () => {
  const { check } = setup()
  expect(await check(PR)(ISSUE)).toBe(anotherRunWorks(PR))
})

Deno.test(`a pull request is skipped while a run works on the issue it closes`, async () => {
  const { check } = setup()
  expect(await check(ISSUE)(PR)).toBe(anotherRunWorks(ISSUE))
})

Deno.test(`two pull requests closing one issue are the same work`, async () => {
  const { fake, check } = setup()
  const closed = { number: 5, repository: { name: `pursekin`, owner: { login: `spy4x` } } }
  fake.closing.set(`spy4x/seed#40`, [closed])
  expect(await check(`spy4x/seed#40`)(PR)).toBe(anotherRunWorks(`spy4x/seed#40`))
})

Deno.test(`a run's reference that differs only in case is the same issue, read from nowhere`, async () => {
  const { fake, check } = setup()
  expect(await check(`Spy4x/Pursekin#5`)(ISSUE)).toBe(anotherRunWorks(`Spy4x/Pursekin#5`))
  expect(fake.calls).toEqual([])
})

Deno.test(`an issue a pull request closes under another letter case still counts`, async () => {
  const { check } = setup()
  expect(await check(PR)(`Spy4x/PURSEKIN#5`)).toBe(anotherRunWorks(PR))
})

Deno.test(`an issue no running run touches may start`, async () => {
  const { check } = setup()
  expect(await check(PR, null)(`spy4x/pursekin#6`)).toBeNull()
})

Deno.test(`with no other run on an issue, GitHub is not read`, async () => {
  const { fake, check } = setup()
  expect(await check()(ISSUE)).toBeNull()
  expect(fake.calls).toEqual([])
})

Deno.test(`a failed read skips the item, and the next pass reads again`, async () => {
  const { fake, check } = setup()
  fake.failing.add(PR)
  expect(await check(PR)(ISSUE)).toBe(unreadClosing(PR))
  fake.failing.delete(PR)
  expect(await check(PR)(ISSUE)).toBe(anotherRunWorks(PR))
})

Deno.test(`a failed read of the item itself skips it`, async () => {
  const { fake, check } = setup()
  fake.failing.add(`spy4x/pursekin#6`)
  expect(await check(PR)(`spy4x/pursekin#6`)).toBe(unreadClosing(`spy4x/pursekin#6`))
})

Deno.test(`an overlap found is named even when another run's read failed`, async () => {
  const { fake, check } = setup()
  fake.failing.add(`spy4x/pursekin#6`)
  expect(await check(`spy4x/pursekin#6`, PR)(ISSUE)).toBe(anotherRunWorks(PR))
})

Deno.test(`one pass reads each reference once`, async () => {
  const { fake, check } = setup()
  const overlap = check(PR)
  await overlap(`spy4x/pursekin#6`)
  await overlap(`spy4x/pursekin#6`)
  const reads = fake.calls.map((argv) => argv.slice(1, 3).join(` `))
  expect(reads).toEqual([
    `issue view`,
    `issue view`,
    `pr view`,
  ])
})
