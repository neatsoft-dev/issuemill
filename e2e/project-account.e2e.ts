import type { APIRequestContext } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"
import { submitProject } from "./fixtures/add-project.ts"

/**
 * The group control on a project's page (`/projects/:name`, docs/engine-projects.md):
 * arrow keys alone save nothing, the confirm button moves the project (including to an empty live
 * group), and a 409 GROUP_CHANGED refreshes and clears the pick.
 */

const appBase = "http://app.localhost"
const password = "Passw0rd!"

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

async function createGroup(request: APIRequestContext, name: string): Promise<string> {
  const response = await request.post(`${appBase}/api/call/group.create`, {
    headers: { "idempotency-key": uuidV7() },
    data: { name },
  })
  expect(response.ok(), await response.text()).toBe(true)
  const body = await response.json() as { result: { id: string } }
  return body.result.id
}

test.describe("a project's group", () => {
  test("moves between permitted live groups including empty ones only on confirm, and handles 409", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-project-group-${uuidV7().slice(-8)}@example.com`
    const name = `e2e-${uuidV7().slice(-8)}`
    const account = `e2e-${uuidV7().slice(-8)}-a`
    const emptyName = `Sandbox-${uuidV7().slice(-6)}`
    try {
      await signUpAdmin(request, email)
      const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
        data: { name, account, login: email },
      })
      expect(checkout.ok(), await checkout.text()).toBe(true)

      let sent = 0
      let conflict = false
      await page.routeWebSocket(/\/api\/ws$/, (route) => {
        const server = route.connectToServer()
        server.onMessage((frame) => route.send(frame))
        route.onMessage((frame) => {
          const message = JSON.parse(String(frame))
          if (message.kind === "client.command" && message.name === "engine.project.group") {
            sent++
            if (conflict) {
              conflict = false
              route.send(JSON.stringify({
                kind: "server.error",
                requestId: message.id,
                code: "conflict",
                message: "The group changed since you opened this page. Nothing was saved.",
                details: { code: "GROUP_CHANGED", current: null },
                reason: "GROUP_CHANGED",
              }))
              return
            }
          }
          server.send(frame)
        })
      })

      await signIn(page, email, password)
      const emptyId = await createGroup(page.request, emptyName)
      await gotoApp(page, `/projects/new`, page.locator("[data-e2e=project-add-name]"))
      await page.locator("[data-e2e=project-add-name]").fill(name)
      await page.locator(`[data-e2e=project-add-account-${account}]`).focus()
      await page.keyboard.press("Space")
      await expect(page.locator(`[data-e2e=project-add-account-${account}]`)).toBeChecked()
      await submitProject(page, name)

      const emptyChip = page.locator(`[data-e2e=project-group-${emptyId}]`)
      const apply = page.locator(`[data-e2e=project-group-apply]`)
      await expect(emptyChip).toBeVisible()
      await expect(emptyChip.locator("..")).toContainText("no accounts")
      await expect(apply).toHaveCount(0)

      // Arrow keys / picking alone save nothing.
      const checked = page.locator(`[data-e2e=project-group] input:checked`)
      await checked.focus()
      await page.keyboard.press("ArrowRight")
      await expect(apply).toBeVisible()
      expect(sent).toBe(0)

      // Conflict clears the pick and shows the error message.
      conflict = true
      await emptyChip.focus()
      await page.keyboard.press("Space")
      await apply.click()
      await expect(page.locator("[data-e2e=group-message]")).toContainText(
        "The group changed since you opened this page. Nothing was saved.",
      )
      await expect(apply).toHaveCount(0)

      // Confirming moves the project to the empty live group and shows the wait notice.
      await emptyChip.focus()
      await page.keyboard.press("Space")
      await expect(apply).toContainText(`Move to ${emptyName}`)
      await apply.click()
      await expect(page.locator("[data-e2e=group-toast]")).toContainText(
        `Project moved to ${emptyName}`,
      )
      await expect(page.locator("[data-e2e=project-account-problem]")).toBeVisible()
    } finally {
      await cleanup(request, email)
    }
  })
})
