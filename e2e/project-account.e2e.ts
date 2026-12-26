import type { APIRequestContext } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"

/**
 * The account of a project's page (`/projects/:name`, docs/engine-project-page.md): focus stays on
 * the checked account chip after two fast arrows, after Undo, and after a refused change.
 */

const appBase = "http://app.localhost"
const password = "Passw0rd!"

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

test.describe("a project's account", () => {
  // spy4x/issuemill#1045
  test("focus stays on the checked account chip after two fast arrows, after Undo and after a conflict", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-project-account-${uuidV7().slice(-8)}@example.com`
    const name = `e2e-${uuidV7().slice(-8)}`
    // Sorted, so the arrow keys walk them in this order.
    const id = uuidV7().slice(-8)
    const [first, second, third] = [`a`, `b`, `c`].map((end) => `e2e-${id}-${end}`)
    try {
      await signUpAdmin(request, email)
      // Each account goes to this admin's oldest group, so the project is offered all three.
      for (const account of [first, second, third]) {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name, account, login: email },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
      }
      // The first account command is held until `release`. With `conflict` set, the next one plays
      // a change made in another tab: the server gets the same command for `current` instead, and
      // once it lands, the page gets the server's 409 frame, so a later read agrees with it.
      let hold = false
      let release: (() => void) | null = null
      let conflict: { message: string; current: string } | null = null
      let elsewhere: { id: string; answer: string } | null = null
      // The kind of the server's answer to the other tab's change: `server.result` once it landed.
      let otherTab: string | null = null
      await page.routeWebSocket(/\/api\/ws$/, (route) => {
        const server = route.connectToServer()
        server.onMessage((frame) => {
          const message = JSON.parse(String(frame))
          if (elsewhere === null || message.requestId !== elsewhere.id) return route.send(frame)
          otherTab = message.kind
          route.send(elsewhere.answer)
          elsewhere = null
        })
        route.onMessage((frame) => {
          const message = JSON.parse(String(frame))
          if (message.kind !== "client.command" || message.name !== "engine.project.account") {
            server.send(frame)
          } else if (conflict !== null) {
            const other = {
              ...message,
              id: uuidV7(),
              idempotencyKey: uuidV7(),
              payload: { ...message.payload, value: conflict.current },
            }
            elsewhere = {
              id: other.id,
              answer: JSON.stringify({
                kind: "server.error",
                requestId: message.id,
                code: "conflict",
                message: conflict.message,
                details: { code: "ACCOUNT_CHANGED", current: conflict.current },
                reason: "ACCOUNT_CHANGED",
              }),
            }
            conflict = null
            server.send(JSON.stringify(other))
          } else if (hold) {
            hold = false
            release = () => server.send(frame)
          } else {
            server.send(frame)
          }
        })
      })
      await signIn(page, email, password)
      await gotoApp(page, `/projects/new`, page.locator("[data-e2e=project-add-name]"))
      await page.locator("[data-e2e=project-add-name]").fill(name)
      // The chip's label covers its input, so a click would land on the label; Space picks it.
      await page.locator(`[data-e2e=project-add-account-${first}]`).focus()
      await page.keyboard.press("Space")
      await expect(page.locator(`[data-e2e=project-add-account-${first}]`)).toBeChecked()
      await page.locator("[data-e2e=project-add-submit]").click()
      await expect(page).toHaveURL(`/projects/${name}`)
      const chip = (account: string) => page.locator(`[data-e2e=project-account-${account}]`)
      const checked = page.locator(`[data-e2e=project-account] input:checked`)
      await expect(chip(third)).toBeVisible()
      await expect(chip(first)).toBeChecked()

      // Two fast arrows: the second lands while the first save is on its way, which refuses it.
      hold = true
      await chip(first).focus()
      await page.keyboard.press("ArrowRight")
      await expect.poll(() => release !== null).toBe(true)
      await page.keyboard.press("ArrowRight")
      await expect(chip(third)).toBeFocused()
      release!()
      const toast = page.locator("[data-e2e=account-toast]")
      await expect(toast).toContainText(`Account set to ${second}`)
      await expect(chip(second)).toBeChecked()
      await expect(checked).toBeFocused()

      // Undo with the mouse: the toast hands focus back to the chip it came from, which the save
      // leaves unchecked, so it moves on to the checked one.
      await page.locator("[data-e2e=account-undo]").click()
      await expect(toast).toContainText(`Account set to ${first}`)
      await expect(chip(first)).toBeChecked()
      await expect(chip(first)).toBeFocused()

      // Undo from the keyboard.
      await page.keyboard.press("ArrowRight")
      await expect(toast).toContainText(`Account set to ${second}`)
      await page.locator("[data-e2e=account-undo]").focus()
      await page.keyboard.press("Enter")
      await expect(toast).toContainText(`Account set to ${first}`)
      await expect(chip(first)).toBeChecked()
      await expect(chip(first)).toBeFocused()

      // A 409, in the server's frame: the account changed elsewhere meanwhile, so the page checks
      // the account now and says why, in the words of the refusal's reason (`errorText`).
      conflict = {
        message:
          `The account changed since you opened this page. It's now ${third}. Nothing was saved.`,
        current: third,
      }
      await page.keyboard.press("ArrowRight")
      await expect(page.locator("[data-e2e=account-message]")).toHaveText(
        "The account changed since you opened this page. Nothing was saved.",
      )
      expect(otherTab, `the other tab's change`).toBe("server.result")
      await expect(chip(third)).toBeChecked()
      await expect(chip(third)).toBeFocused()
    } finally {
      await cleanup(request, email)
    }
  })
})
