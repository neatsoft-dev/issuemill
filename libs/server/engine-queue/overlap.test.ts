import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { FakeTime } from "@std/testing/time"
import { dispatch, POLL_MS } from "./dispatcher.ts"
import { type Exec, ghCli } from "./github.ts"
import { otherRunOverlap, unreadClosing } from "./overlap.ts"
import { anotherRunWorks } from "./queue.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { running } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"

const ISSUE = `acme/shop#5`
const PR = `acme/shop#12`

/** A fake `gh` where `acme/shop#5` and `#6` are issues and `#12` is a PR closing `#5`. */
function setup() {
  const fake = fakeGh()
  for (const n of [5, 6]) {
    fake.views.set(`acme/shop#${n}`, fake.view(issue(n), `acme/shop`))
  }
  const closed = { number: 5, repository: { name: `shop`, owner: { login: `acme` } } }
  fake.closing.set(PR, [closed])
  const check = (...issues: (string | null)[]) =>
    otherRunOverlap(ghCli(fake.exec), issues.map((issue) => running({ issue })))
  return { fake, check }
}

Deno.test(`GraphQL reset during a pass rechecks overlap once after it finishes`, async () => {
  using time = new FakeTime(1_800_000_000_000)
  const reset = Date.now() + 3 * POLL_MS
  const { fake } = setup()
  let calls = 0
  const execute: Exec = (argv, options) => {
    if (argv[2] === `rate_limit`) {
      const stdout = JSON.stringify({
        resources: { graphql: { remaining: 0, reset: reset / 1000 } },
      })
      return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
    }
    if (++calls === 1) {
      const stderr = `GraphQL: API rate limit exceeded`
      return Promise.resolve({ success: false, code: 1, stderr, stdout: `` })
    }
    return fake.exec(argv, options)
  }
  let retryAt = 0
  const github = ghCli(execute, undefined, (reset) => {
    retryAt = reset
  })
  const stop = new AbortController()
  const finish = Promise.withResolvers<void>()
  const results: (string | null)[] = []
  const logs: string[] = []
  await dispatch({
    graphqlReset: () => retryAt,
    refreshUsage: async () => {},
    read: async () => ({ free: true, leads: [], settings: `same` }),
    pass: async () => {
      const check = otherRunOverlap(github, [running({ issue: PR })])
      results.push(await check(ISSUE), await check(`acme/shop#6`))
      if (Date.now() < reset) {
        await finish.promise
        results.push(`finished`)
      }
    },
    now: () => Date.now(),
    sleep: async (ms) => {
      await time.tickAsync(0)
      if (Date.now() < reset) expect(calls).toBe(1)
      if (Date.now() >= reset) {
        finish.resolve()
        await time.tickAsync(0)
        stop.abort()
      } else await time.tickAsync(ms)
    },
    log: (line) => logs.push(line),
  }, stop.signal)
  expect(results).toEqual([
    unreadClosing(ISSUE),
    unreadClosing(`acme/shop#6`),
    `finished`,
    anotherRunWorks(PR),
    null,
  ])
  expect(logs).toEqual([
    `dispatcher: GitHub GraphQL rate limited, retry at ${new Date(reset).toISOString()}`,
  ])
})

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
  const closed = { number: 5, repository: { name: `shop`, owner: { login: `acme` } } }
  fake.closing.set(`acme/seed#40`, [closed])
  expect(await check(`acme/seed#40`)(PR)).toBe(anotherRunWorks(`acme/seed#40`))
})

Deno.test(`a run's reference that differs only in case is the same issue, read from nowhere`, async () => {
  const { fake, check } = setup()
  expect(await check(`Acme/Shop#5`)(ISSUE)).toBe(anotherRunWorks(`Acme/Shop#5`))
  expect(fake.calls).toEqual([])
})

Deno.test(`an issue a pull request closes under another letter case still counts`, async () => {
  const { check } = setup()
  expect(await check(PR)(`Acme/SHOP#5`)).toBe(anotherRunWorks(PR))
})

Deno.test(`an issue no running run touches may start`, async () => {
  const { check } = setup()
  expect(await check(PR, null)(`acme/shop#6`)).toBeNull()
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
  fake.failing.add(`acme/shop#6`)
  expect(await check(PR)(`acme/shop#6`)).toBe(unreadClosing(`acme/shop#6`))
})

Deno.test(`an overlap found is named even when another run's read failed`, async () => {
  const { fake, check } = setup()
  fake.failing.add(`acme/shop#6`)
  expect(await check(`acme/shop#6`, PR)(ISSUE)).toBe(anotherRunWorks(PR))
})

Deno.test(`one pass reads each reference once`, async () => {
  const { fake, check } = setup()
  const overlap = check(PR)
  await overlap(`acme/shop#6`)
  await overlap(`acme/shop#6`)
  const reads = fake.calls.map((argv) => argv.slice(1, 3).join(` `))
  expect(reads).toEqual([
    `issue view`,
    `issue view`,
    `pr view`,
  ])
})
