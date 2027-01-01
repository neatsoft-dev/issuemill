import { type APIRequestContext } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { goInApp, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { payForGroup, signUpWithCode } from "./fixtures/sign-up.ts"
import { openGroupTab } from "./fixtures/groups.ts"

const apiBase = "http://app.localhost"
const headers = { origin: apiBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const VIEWER = 1
const EDITOR = 2
const ADMIN = 3

async function cleanup(request: APIRequestContext, email: string) {
  const response = await request.post(`${apiBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect(response.status(), await response.text()).toBe(200)
}

async function signUp(request: APIRequestContext, email: string) {
  const response = await signUpWithCode(request, `${apiBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(response.ok(), await response.text()).toBe(true)
}

test.describe("group activity", () => {
  test("an admin reads what happened and follows a note; an editor and a viewer are refused", async ({ page, browser, request }) => {
    // Four people sign in, and two of them open two pages each: past the default 30 s on a dev server.
    test.setTimeout(60_000)
    const owner = "e2e_activity_owner@example.com"
    const admin = "e2e_activity_admin@example.com"
    const editor = "e2e_activity_editor@example.com"
    const viewer = "e2e_activity_viewer@example.com"
    const people = [owner, admin, editor, viewer]
    for (const email of people) await cleanup(request, email)
    try {
      for (const email of people) await signUp(request, email)
      await signIn(page, owner, password)
      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")

      const groupId = uuidV7()
      const created = await page.request.post(`${apiBase}/api/groups`, {
        headers,
        data: { id: groupId, name: "Team" },
      })
      expect(created.status(), await created.text()).toBe(201)
      await payForGroup(page.request, apiBase, groupId)
      for (const [login, role] of [[admin, ADMIN], [editor, EDITOR], [viewer, VIEWER]] as const) {
        const added = await request.post(`${apiBase}/api/test/add-member`, {
          data: { login, groupId, role },
        })
        expect(added.status(), await added.text()).toBe(200)
      }
      const renamed = await page.request.patch(`${apiBase}/api/groups/${groupId}`, {
        headers,
        data: { name: "Crew" },
      })
      expect(renamed.status(), await renamed.text()).toBe(200)
      const noteId = uuidV7()
      const note = await page.request.post(`${apiBase}/api/groups/${groupId}/notes`, {
        headers,
        data: { id: noteId, title: "Plan", body: "" },
      })
      expect(note.status(), await note.text()).toBe(201)

      /** Each member signs in with separate cookies and closes its context even if sign-in fails. */
      const checkMember = async (email: string) => {
        const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
        try {
          const other = await context.newPage()
          await signIn(other, email, password)
          await expect(other.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")
          const activity = `/groups/${groupId}/activity`
          const list = other.locator("[data-e2e=activity-list]")
          await goInApp(other, activity)
          if (email === admin) {
            await expect(list).toBeVisible()
            await expect(list).toContainText("added the note “Plan”")
            return
          }

          await expect(other.locator("[data-e2e=activity-forbidden]")).toBeVisible()
          await expect(list).toHaveCount(0)
          const refused = await other.request.get(`${apiBase}/api${activity}`)
          expect(refused.status()).toBe(403)
          await goInApp(other, `/groups/${groupId}`)
          await expect(other.locator("[data-e2e=group-general-name]")).toBeVisible()
          await expect(other.getByRole("tab", { name: "Activity" })).toHaveCount(0)
        } finally {
          await context.close()
        }
      }

      // Wait for every reader before deleting accounts, even if one assertion fails.
      const results = await Promise.allSettled([
        test.step("Owner follows the note from Activity", async () => {
          await gotoApp(page, `/groups/${groupId}`, page.locator("[data-e2e=group-general-name]"))
          await openGroupTab(page, "Activity")
          const list = page.locator("[data-e2e=activity-list]")
          await expect(list).toContainText("renamed the group from “Team” to “Crew”")
          await expect(list).toContainText("added the note “Plan”")
          await page.locator("[data-e2e=activity-note-link]").first().click()
          await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`))
        }),
        test.step("Admin reads Activity", () => checkMember(admin)),
        test.step("Editor is refused", () => checkMember(editor)),
        test.step("Viewer is refused", () => checkMember(viewer)),
      ])
      for (const result of results) {
        if (result.status === "rejected") throw result.reason
      }
    } finally {
      for (const email of people) await cleanup(request, email)
    }
  })
})
