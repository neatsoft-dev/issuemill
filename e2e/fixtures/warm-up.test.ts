import { expect } from "@std/expect"
import { stub } from "@std/testing/mock"
import {
  mayTryAgain,
  WARM_ATTEMPTS,
  WARM_BUDGET,
  WARM_TIMEOUT,
  warmUpAttempts,
  warmUpFailure,
} from "./warm-up.ts"

/**
 * Runs `warmUpAttempts` with attempts that fail while `fails` says so, each taking `took` ms of a
 * fake clock, and records the contexts opened and closed and the warnings.
 */
async function attempts(fails: (attempt: number) => boolean, took = 1_000) {
  const log: string[] = []
  let now = 0
  let opened = 0
  const warn = stub(console, `warn`, (message) => void log.push(`warn: ${message}`))
  try {
    await warmUpAttempts({
      open: () => Promise.resolve(++opened),
      browse: (context) => {
        log.push(`browse ${context}`)
        now += took
        return fails(context)
          ? Promise.reject(new Error(`attempt ${context} failed\nits details`))
          : Promise.resolve()
      },
      close: (context) => {
        log.push(`close ${context}`)
        return Promise.resolve()
      },
    }, () => now)
    return { log }
  } catch (error) {
    return { log, error: error as Error }
  } finally {
    warn.restore()
  }
}

Deno.test(`the warm-up tries again in a fresh context after a failed attempt`, async () => {
  const { log, error } = await attempts((attempt) => attempt === 1)
  expect(error).toBeUndefined()
  expect(log).toEqual([
    `browse 1`,
    `warn: warm-up attempt 1 of ${WARM_ATTEMPTS} failed, again: attempt 1 failed`,
    `close 1`,
    `browse 2`,
    `close 2`,
  ])
})

Deno.test(`the warm-up fails with the last error after its last attempt fails`, async () => {
  const { log, error } = await attempts(() => true)
  expect(log.filter((line) => line.startsWith(`browse`))).toHaveLength(WARM_ATTEMPTS)
  expect(log.at(-1)).toBe(`close ${WARM_ATTEMPTS}`)
  expect(error?.message).toContain(`failed after ${WARM_ATTEMPTS} of ${WARM_ATTEMPTS} attempts`)
  expect(error?.message).toContain(`The last attempt: attempt ${WARM_ATTEMPTS} failed\nits details`)
})

Deno.test(`the warm-up stops early when its time for one more page is spent`, async () => {
  const { log, error } = await attempts(() => true, WARM_BUDGET - WARM_TIMEOUT + 1)
  expect(log).toEqual([`browse 1`, `close 1`])
  expect(error?.message).toContain(`failed after 1 of ${WARM_ATTEMPTS} attempts`)
})

Deno.test(`the warm-up's failure keeps every line of the last error, not only its first`, () => {
  const last = new Error(
    `locator.waitFor: Timeout 90000ms exceeded.\nAttempt 1 of /chat.` +
      `\nFailed requests (1):\nhttp://app.localhost/api/engine/chats net::ERR_ABORTED` +
      `\nConsole (1):\nerror: chat list failed`,
  )
  const { message } = warmUpFailure(3, 300_000, last)
  expect(message).toContain(`The last attempt: ${last.message}`)
})

Deno.test(`the warm-up tries again while attempts and time for one more page are left`, () => {
  expect(mayTryAgain(1, 0)).toBe(true)
  expect(mayTryAgain(WARM_ATTEMPTS - 1, WARM_BUDGET - WARM_TIMEOUT)).toBe(true)
})

Deno.test(`the warm-up gives up after its last attempt, however early`, () => {
  expect(mayTryAgain(WARM_ATTEMPTS, 0)).toBe(false)
})

Deno.test(`the warm-up gives up when less than one page's time is left before its deadline`, () => {
  expect(mayTryAgain(1, WARM_BUDGET - WARM_TIMEOUT + 1)).toBe(false)
  expect(mayTryAgain(1, WARM_BUDGET)).toBe(false)
})

Deno.test(`the warm-up's failure names a busy machine, the way out and the last error`, () => {
  const { message } = warmUpFailure(2, 470_400, `page.goto: Timeout 90000ms exceeded.`)
  expect(message).toContain(`failed after 2 of ${WARM_ATTEMPTS} attempts in 470 s`)
  expect(message).toContain(`A busy machine`)
  expect(message).toContain(`E2E_SPA=built`)
  expect(message).toContain(`The last attempt: page.goto: Timeout 90000ms exceeded.`)
})
