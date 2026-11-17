import type { APIRequestContext } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * Answering on Now (spy4x/ringmaster#250): `a` opens the oldest ask in the answer panel, `1`
 * chooses a decision's first option and the panel moves on to the next ask, `e` marks a manual
 * step done, and Ctrl+Z (⌘Z on a Mac) takes that back while its toast shows. At 390 px the panel
 * is the whole page, with its question focused and no axe-core violation. On a phone, the panel
 * says "Answer saved." and offers Undo itself, and a question's row shows the typed answer. The
 * command palette finds an ask by an alias (spy4x/ringmaster#252) and opens the panel on it.
 * After `j j j`, Tab into the rows moves the highlight to the focused row, so only one shows.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const ADMIN = 4
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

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

test.describe("answering on Now", () => {
  test("a and 1 answer the oldest decision and move on, e marks a step done and Ctrl+Z takes it back, and at 390 px the panel is the page", async ({ page, request }) => {
    test.setTimeout(120_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-now-answer-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      // A run of `seed` makes it a project, so Now lists its asks.
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${tag}` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      const runId = ((await run.json()) as { id: string }).id
      // A month old, so they are older than anything another spec on this stack left waiting.
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Ship ${tag}?`,
          options: [{ label: `Ship today`, detail: `CI is green` }, { label: `Wait`, detail: `` }],
          context: `One flaky test`,
          runId,
          minutesAgo: 43_200,
        }),
        await openAsk(request, {
          kind: `manual`,
          question: `Rotate the key ${tag}`,
          context: `The old key expires on Friday.`,
          minutesAgo: 43_199,
        }),
      )
      await page.setViewportSize({ width: 1440, height: 900 })
      await signIn(page, email, password)
      const rows = page.locator("[data-e2e=now-needs-row]")
      const decision = rows.filter({ hasText: `Ship ${tag}?` })
      const step = rows.filter({ hasText: `Rotate the key ${tag}` })
      await gotoApp(page, `/`, decision)
      const panel = page.locator("[data-e2e=now-answer-panel]")
      const question = panel.getByRole(`heading`, { level: 2 })

      await page.locator("body").click({ position: { x: 1, y: 1 } })
      await page.keyboard.press(`a`)
      await expect(question).toHaveText(`Ship ${tag}?`)
      await expect(question).toBeFocused()
      await page.keyboard.press(`1`)
      await expect(decision).toContainText(/Answered: Ship today · \d{1,2}:\d{2}( [AP]M)?$/)
      // While the panel is open it confirms the answer itself, since a toast sits under it.
      await expect(panel.locator("[data-e2e=now-answer-status]")).toHaveText(
        /^Answer saved\. (Ctrl\+Z|⌘Z) undoes it\.$/,
        { useInnerText: true },
      )
      await expect(page.locator("[data-e2e=now-answer-toast]")).toHaveCount(0)
      // The panel moved on to the next ask, its question focused.
      await expect(question).toHaveText(`Rotate the key ${tag}`)
      await expect(question).toBeFocused()

      await page.keyboard.press(`e`)
      await expect(step).toContainText(/Answered: Done · \d{1,2}:\d{2}( [AP]M)?$/)
      await expect(page.locator("[data-e2e=now-answer-toast]")).toContainText(`Marked done.`)
      await page.keyboard.press(`ControlOrMeta+z`)
      await expect(page.locator("[data-e2e=now-answer-toast]")).toHaveCount(0)
      await expect(step).not.toContainText(`Answered:`)
      await expect(decision).toContainText(`Answered: Ship today`)

      await page.keyboard.press(`Escape`)
      await expect(panel).toHaveCount(0)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.keyboard.press(`a`)
      await expect(question).toHaveText(`Rotate the key ${tag}`)
      await expect(question).toBeFocused()
      const box = (await panel.boundingBox())!
      expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, 390, 844])
      const { violations } = await new AxeBuilder({ page })
        .include("[data-e2e=now-answer-panel]").withTags(WCAG_TAGS).analyze()
      expect(violations.flatMap((each) => each.nodes.map((node) => `${each.id}: ${node.target}`)))
        .toEqual([])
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

  test("the palette finds Answer by reply and Mark done by resolve, and opens the panel on the picked ask, focused", async ({ page, request }) => {
    test.setTimeout(120_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-now-palette-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${tag}` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      // Now hides a decision with no run that asked it (`readWaiting`).
      const runId = ((await run.json()) as { id: string }).id
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Ship ${tag}?`,
          options: [{ label: `Ship today`, detail: `` }, { label: `Wait`, detail: `` }],
          context: `One flaky test`,
          runId,
          minutesAgo: 43_200,
        }),
        await openAsk(request, {
          kind: `manual`,
          question: `Rotate the key ${tag}`,
          context: `The old key expires on Friday.`,
          minutesAgo: 43_199,
        }),
      )
      await page.setViewportSize({ width: 1440, height: 900 })
      await signIn(page, email, password)
      const step = page.locator("[data-e2e=now-needs-row]").filter({
        hasText: `Rotate the key ${tag}`,
      })
      await gotoApp(page, `/`, step)
      const palette = page.locator("[data-e2e=palette]")
      const options = palette.getByRole(`option`)
      const panel = page.locator("[data-e2e=now-answer-panel]")
      const question = panel.getByRole(`heading`, { level: 2 })

      // "reply" finds the decision's Answer command, and not the step's Mark done.
      await page.keyboard.press(`ControlOrMeta+k`)
      await expect(palette).toBeVisible()
      await page.keyboard.type(`reply`)
      await expect(options.filter({ hasText: `Answer: \u2068Ship ${tag}?\u2069` })).toHaveCount(1)
      await expect(options.filter({ hasText: `Mark done: \u2068Rotate the key ${tag}\u2069` }))
        .toHaveCount(0)
      await page.keyboard.press(`Escape`)
      await expect(palette).toBeHidden()
      // The palette ignores its hotkey while focus is still in it; focus leaves on the dialog's
      // close event, a task after Escape.
      await expect(palette.locator(`:focus`)).toHaveCount(0)

      // "resolve" finds Mark done; picking it opens the panel on the step, its question focused.
      await page.keyboard.press(`ControlOrMeta+k`)
      await expect(palette).toBeVisible()
      await page.keyboard.type(`resolve`)
      await options.filter({ hasText: `Mark done: \u2068Rotate the key ${tag}\u2069` }).click()
      await expect(palette).toBeHidden()
      await expect(question).toHaveText(`Rotate the key ${tag}`)
      await expect(question).toBeFocused()
      // Nothing was written: the owner presses Mark done in the panel.
      await expect(step).not.toContainText(`Answered:`)
      await page.keyboard.press(`Tab`)
      await expect(panel.locator(`:focus`)).toHaveCount(1)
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

  test("on a touch phone the panel offers Undo after an answer, and a question's row shows the typed answer", async ({ browser, request }) => {
    test.setTimeout(120_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-now-touch-${tag}@example.com`
    const asks: string[] = []
    const context = await browser.newContext({
      baseURL: test.info().project.use.baseURL,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    })
    try {
      await signUpAdmin(request, email)
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${tag}` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      asks.push(
        await openAsk(request, {
          kind: `question`,
          question: `Which database ${tag}?`,
          context: `For the session store.`,
          minutesAgo: 43_200,
        }),
        await openAsk(request, {
          kind: `manual`,
          question: `Rotate the key ${tag}`,
          context: `The old key expires on Friday.`,
          minutesAgo: 43_199,
        }),
      )
      const page = await context.newPage()
      await signIn(page, email, password)
      const row = page.locator("[data-e2e=now-needs-row]").filter({
        hasText: `Which database ${tag}?`,
      })
      await gotoApp(page, `/`, row)
      const panel = page.locator("[data-e2e=now-answer-panel]")
      const question = panel.getByRole(`heading`, { level: 2 })
      const status = panel.locator("[data-e2e=now-answer-status]")
      const typed = `Use Postgres ${tag}`
      const answerQuestion = async () => {
        await page.locator("[data-e2e=now-answer-next]").tap()
        await expect(question).toHaveText(`Which database ${tag}?`)
        await panel.getByLabel(`Your answer`).fill(typed)
        await panel.getByRole(`button`, { name: `Send answer` }).tap()
        await expect(question).toHaveText(`Rotate the key ${tag}`)
      }

      await answerQuestion()
      // No keyboard on a phone, so no key hint; and the toast is not shown under the panel.
      await expect(status).toHaveText(`Answer saved.`, { useInnerText: true })
      await expect(page.locator("[data-e2e=now-answer-toast]")).toHaveCount(0)
      await panel.locator("[data-e2e=now-answer-status-undo]").tap()
      await expect(status).toHaveText(`Undone. It needs you again.`)
      await panel.getByRole(`button`, { name: `Back` }).tap()
      await expect(panel).toHaveCount(0)
      await expect(row).toBeVisible()
      await expect(row).not.toContainText(`Answered:`)

      await answerQuestion()
      await panel.getByRole(`button`, { name: `Back` }).tap()
      await expect(row).toContainText(new RegExp(`Answered: ${typed} · \\d{1,2}:\\d{2}( [AP]M)?$`))
    } finally {
      await context.close()
      for (const id of asks) {
        await request.post(`${appBase}/api/test/engine-ask/close`, { data: { id } })
      }
      const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
    }
  })

  test("after j j j, Tab into the rows leaves one highlighted row: the one with focus", async ({ page, request }) => {
    test.setTimeout(90_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-now-cursor-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      // A run of `seed` makes it a project, so Now lists the asks.
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${tag}` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      for (let i = 0; i < 4; i++) {
        asks.push(
          await openAsk(request, {
            kind: `manual`,
            question: `Cursor step ${i} ${tag}`,
            context: ``,
            minutesAgo: 43_200 - i,
          }),
        )
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      await signIn(page, email, password)
      const rows = page.locator("[data-e2e=now-running-row], [data-e2e=now-needs-row]")
      await gotoApp(page, `/`, rows.filter({ hasText: `Cursor step 3 ${tag}` }))
      await page.locator("body").click({ position: { x: 1, y: 1 } })
      for (const _ of [1, 2, 3]) await page.keyboard.press(`j`)
      const current = page.locator(
        "[data-e2e=now-running-row][aria-current=true], [data-e2e=now-needs-row][aria-current=true]",
      )
      await expect(current).toHaveCount(1)
      // Tab until focus lands in a row: the rail and the header come first.
      const inRow = () =>
        page.evaluate(() =>
          document.activeElement?.closest(
            `[data-e2e=now-running-row], [data-e2e=now-needs-row]`,
          ) !==
            null
        )
      for (let i = 0; i < 40 && !(await inRow()); i++) await page.keyboard.press(`Tab`)
      expect(await inRow()).toBe(true)
      await expect(current).toHaveCount(1)
      await expect(current.locator(`:focus`)).toHaveCount(1)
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
