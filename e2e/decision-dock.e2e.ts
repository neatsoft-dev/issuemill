import type { APIRequestContext, Locator } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * The decision dock (spy4x/ringmaster#473): on Projects it shows the oldest decision; answering
 * it makes the row leave and Undo on the dock's line brings it back. A decision opened meanwhile
 * raises the count over the socket, with no reload, and leaves the question being read in place.
 * Now has no dock, since its own list answers there.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const ADMIN = 4

/** Signs up `email` as a person, then makes them an administrator, who may change the engine; signed out after. */
async function signUpAdmin(request: APIRequestContext, email: string): Promise<void> {
  const signedUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(signedUp.ok(), await signedUp.text()).toBe(true)
  const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
  expect(signedOut.ok(), await signedOut.text()).toBe(true)
  const promoted = await request.post(`${appBase}/api/test/set-role`, {
    data: { login: email, role: ADMIN },
  })
  expect(promoted.ok(), await promoted.text()).toBe(true)
}

/** Opens an ask in the mirror, as a mirror pass would; answers its id. */
async function openAsk(request: APIRequestContext, data: Record<string, unknown>): Promise<string> {
  const opened = await request.post(`${appBase}/api/test/engine-ask`, { data })
  expect(opened.ok(), await opened.text()).toBe(true)
  return ((await opened.json()) as { id: string }).id
}

/** The count on the dock's toggle, read from its name "Needs your answer: {count}". */
async function dockCount(toggle: Locator): Promise<number> {
  const name = await toggle.getAttribute(`aria-label`)
  const count = Number(/: (\d+)$/.exec(name ?? ``)?.[1])
  expect(Number.isInteger(count), `toggle name: ${name}`).toBe(true)
  return count
}

test.describe("the decision dock", () => {
  test("on Projects it answers the oldest decision with Undo, counts a new one over the socket, and Now has none", async ({ page, request }) => {
    test.setTimeout(120_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-decision-dock-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      // Now and the dock hide a decision with no run that asked it (`readWaiting`).
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${tag}` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      const runId = ((await run.json()) as { id: string }).id
      // A month old; another spec on this stack may leave an ask as old, so the test moves to it.
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Dock ship ${tag}?`,
          options: [{ label: `Ship today`, detail: `` }, { label: `Wait`, detail: `` }],
          runId,
          minutesAgo: 43_200,
        }),
      )
      await page.setViewportSize({ width: 1440, height: 900 })
      // Other specs on this stack open asks too, so the page reads only this test's: its own
      // `fetch` filters the overview (a `page.route` fetch is refused as another user).
      await page.addInitScript((kept) => {
        const send = globalThis.fetch
        globalThis.fetch = async (input, init) => {
          const response = await send(input, init)
          const url = input instanceof Request ? input.url : String(input)
          if (!response.ok || new URL(url, location.href).pathname !== `/api/engine/overview`) {
            return response
          }
          const overview = await response.json()
          overview.waiting.rows = overview.waiting.rows.filter((row: { title: string }) =>
            row.title.includes(kept)
          )
          return Response.json(overview, { status: response.status, headers: response.headers })
        }
      }, tag)
      await signIn(page, email, password)
      const dock = page.locator("[data-e2e=decision-dock]")
      const toggle = page.locator("[data-e2e=dock-toggle]")
      const question = page.locator("[data-e2e=dock-body]").getByRole(`heading`, { level: 2 })
      await gotoApp(page, `/projects`, question)
      // A desktop's first visit shows the dock expanded.
      await expect(toggle).toHaveAttribute(`aria-expanded`, `true`)
      const before = await dockCount(toggle)
      // `a` focuses the dock's question; `j` moves on until it is this test's decision.
      await page.locator("body").click({ position: { x: 1, y: 1 } })
      await page.keyboard.press(`a`)
      await expect(question).toBeFocused()
      for (let step = 0; step < before; step++) {
        if ((await question.textContent()) === `Dock ship ${tag}?`) break
        await page.keyboard.press(`j`)
      }
      await expect(question).toHaveText(`Dock ship ${tag}?`)

      // A new decision arrives over the socket: the count rises, the question stays.
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Dock later ${tag}?`,
          options: [{ label: `Yes`, detail: `` }],
          runId,
          minutesAgo: 43_100,
        }),
      )
      await expect.poll(() => dockCount(toggle)).toBe(before + 1)
      await expect(question).toHaveText(`Dock ship ${tag}?`)
      // The project's name is isolated (U+2068 and U+2069), so a right-to-left text keeps its order.
      await expect(page.locator("[data-e2e=decision-dock-announce]")).toHaveText(
        `New decision from ⁨seed⁩.`,
      )

      // `1` answers it: the row leaves and Undo shows on the line.
      await question.focus()
      await page.keyboard.press(`1`)
      await expect.poll(() => dockCount(toggle)).toBe(before)
      await expect(question).not.toHaveText(`Dock ship ${tag}?`)
      const line = dock.locator("[data-e2e=now-answer-status]")
      await expect(line).toHaveText(/^Answer saved\./, { useInnerText: true })
      await dock.locator("[data-e2e=now-answer-status-undo]").click()
      await expect.poll(() => dockCount(toggle)).toBe(before + 1)
      await expect(line).toHaveText(`Undone. It needs you again.`)

      // The last row: the two rows of this test go, and the dock stays with Undo on its line.
      // The dock still reads the row that took the answered one's place.
      await expect.poll(() => dockCount(toggle)).toBe(2)
      await expect(question).toHaveText(`Dock later ${tag}?`)
      await dock.getByRole(`button`, { name: /Yes/ }).click()
      await expect(question).toHaveText(`Dock ship ${tag}?`)
      await expect(question).toBeFocused()
      await dock.getByRole(`button`, { name: /Ship today/ }).click()
      // After the last answer the dock stays, with "All answered." and Undo on its own line.
      await expect(line).toHaveText(/^All answered\./, { useInnerText: true })
      await expect(line).toBeFocused()
      await expect(page.locator("[data-e2e=now-answer-toast]")).toHaveCount(0)
      await dock.locator("[data-e2e=now-answer-status-undo]").click()
      await expect(question).toHaveText(`Dock ship ${tag}?`)
      await expect.poll(() => dockCount(toggle)).toBe(1)

      // Now answers in its own list, so it has no dock.
      await page.locator(`a[href="/"]`).first().click()
      await expect(page.locator("[data-e2e=now-needs-row]").first()).toBeVisible()
      await expect(toggle).toHaveCount(0)
    } finally {
      for (const id of asks) {
        await request.post(`${appBase}/api/test/engine-ask/close`, { data: { id } })
      }
      const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
    }
  })
})
