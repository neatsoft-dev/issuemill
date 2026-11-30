import { expect } from "@std/expect"
import { mayTryAgain, WARM_ATTEMPTS, WARM_BUDGET, WARM_TIMEOUT, warmUpFailure } from "./warm-up.ts"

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
