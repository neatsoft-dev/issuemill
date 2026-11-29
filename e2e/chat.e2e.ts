import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * The chat (docs/engine-runs.md, "Chat questions"): from a run's page, "Ask about this run" opens a
 * new chat about that run; a question asked there opens the chat's own page, where it waits for a
 * run; the answer arrives without a reload with its cost, a link to the run that answered and its
 * tool calls collapsed, and the form takes a follow-up again. axe-core checks the page at 390 px
 * while the question waits and once it is answered.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const ADMIN = 4
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

/** Signs up `email` as an administrator, who may ask, signed out again. */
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

/** Every axe-core violation inside the page's `<main>`, as `rule: target` lines. */
async function violationsInMain(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("main").withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

test.describe("the chat", () => {
  test("asks about a run from its page and shows the answer with its cost, run and tool calls", async ({ page, request }) => {
    test.setTimeout(90_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-chat-${tag}@example.com`
    try {
      await signUpAdmin(request, email)
      const added = await request.post(`${appBase}/api/test/engine-new-run`, {
        data: { name: `e2e-chat-${tag}` },
      })
      expect(added.ok(), await added.text()).toBe(true)
      const runId = (await added.json() as { id: string }).id
      await signIn(page, email, password)
      await page.setViewportSize({ width: 390, height: 1600 })

      // The run's "More actions" ends with "Ask about this run"; it opens a new chat about it.
      const more = page.getByRole(`button`, { name: `More actions` })
      await gotoApp(page, `/runs/${runId}`, more)
      await more.click()
      await page.locator("[data-e2e=engine-run-chat]").click()
      await expect(page).toHaveURL(new RegExp(`/chat\\?run=${runId}$`))
      await expect(page.locator("[data-e2e=chat-about]")).toContainText(`e2e-chat-${tag}`)
      const input = page.locator("[data-e2e=chat-input]")
      await expect(input).toBeFocused()

      // An empty question is refused in place, with its error under the field.
      await page.locator("[data-e2e=chat-ask]").click()
      await expect(page.getByText(`Write a question first.`)).toBeVisible()
      await expect(input).toBeFocused()

      // A question opens the chat's own page, where it waits for a run and the form steps aside.
      await input.fill(`Why did ${tag} take so long?`)
      await input.press(`Control+Enter`)
      await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/)
      const chatId = page.url().split(`/`).pop()!
      const turn = page.locator("[data-e2e=chat-turn]")
      await expect(turn).toHaveCount(1)
      await expect(turn.locator("[data-e2e=chat-question]")).toContainText(`Why did ${tag}`)
      await expect(turn.locator("[data-e2e=chat-answer]")).toContainText(`Waiting for a run`)
      await expect(page.locator("[data-e2e=chat-busy]")).toBeVisible()
      await expect(page.locator("[data-e2e=chat-form]")).toHaveCount(0)
      expect(await violationsInMain(page), `a waiting question at 390 px`).toEqual([])

      // The answering run finishes; its answer arrives without a reload.
      const turnId = await page.evaluate(async (id) => {
        const response = await fetch(`/api/engine/chats/${id}`)
        const chat = await response.json() as { turns: { id: string }[] }
        return chat.turns[0].id
      }, chatId)
      const answered = await request.post(`${appBase}/api/test/engine-chat/answer`, {
        data: {
          turnId,
          summary: `It waited on CI for 40 minutes.`,
          costMicros: 420_000,
          tool: `Read the runs table`,
        },
      })
      expect(answered.ok(), await answered.text()).toBe(true)
      await expect(turn.locator("[data-e2e=chat-answer-text]")).toContainText(
        `It waited on CI for 40 minutes.`,
      )
      await expect(turn.locator("[data-e2e=chat-answer-cost]")).toHaveText(`$0.42`)
      const tools = turn.locator("[data-e2e=chat-tools]")
      await expect(tools).not.toHaveAttribute(`open`)
      await expect(tools.locator(`summary`)).toHaveText(`1 tool call`)
      await expect(tools.getByText(`Read the runs table`)).toBeHidden()
      await tools.locator(`summary`).click()
      await expect(tools.getByText(`Read the runs table`)).toBeVisible()
      // The follow-up form is back once the answer is in.
      await expect(page.locator("[data-e2e=chat-form]")).toBeVisible()
      expect(await violationsInMain(page), `an answered question at 390 px`).toEqual([])

      // "Open run" leads to the run that answered.
      await turn.locator("[data-e2e=chat-answer-run]").click()
      await expect(page).toHaveURL(new RegExp(`/runs/${turnId}$`))
    } finally {
      const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
    }
  })
})
