import type { APIRequestContext } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"

/**
 * Answering on Now (spy4x/issuemill#1411): Now has no modal; its decision dock answers. Answer
 * next expands a collapsed dock, and `a` on an open one outlines it (without a fade under
 * reduced motion) with its question focused. A row opens the dock on that row, `1` and `e` answer,
 * and Ctrl+Z (⌘Z on a Mac) takes back one answer, not two. On a phone the dock opens on a tapped
 * row, offers Undo itself, covers neither Answer next nor the page, opens GitHub on a
 * tap just above its link's text, and has no axe-core violation.
 * The command palette finds an ask by an alias (spy4x/ringmaster#252) and opens the dock on it.
 * On every width a row's time from another day stays clear of its title and issue number.
 * After `j j j`, Tab into the rows moves the highlight to the focused row, so only one shows.
 */

const appBase = "http://app.localhost"
const password = "Passw0rd!"
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

/** Opens an ask in the mirror, as a mirror pass would; answers its id. */
async function openAsk(request: APIRequestContext, data: Record<string, unknown>): Promise<string> {
  const opened = await request.post(`${appBase}/api/test/engine-ask`, { data })
  expect(opened.ok(), await opened.text()).toBe(true)
  return ((await opened.json()) as { id: string }).id
}

/** The pairs of texts in one row that are drawn over each other, each as "first | second". */
function overlaps(row: Element): string[] {
  const texts: { node: Node; box: DOMRect }[] = []
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const range = document.createRange()
    range.selectNodeContents(walker.currentNode)
    for (const drawn of range.getClientRects()) {
      let [left, top, right, bottom] = [drawn.left, drawn.top, drawn.right, drawn.bottom]
      for (let up = walker.currentNode.parentElement; up && up !== row; up = up.parentElement) {
        if (getComputedStyle(up).overflowX === `visible`) continue
        const clip = up.getBoundingClientRect()
        left = Math.max(left, clip.left)
        top = Math.max(top, clip.top)
        right = Math.min(right, clip.right)
        bottom = Math.min(bottom, clip.bottom)
      }
      if (right <= left || bottom <= top) continue
      const box = new DOMRect(left, top, right - left, bottom - top)
      texts.push({ node: walker.currentNode, box })
    }
  }
  // Chromium can return overlapping rectangles for one truncated text node.
  return texts.flatMap(({ node, box }, i) =>
    texts.slice(i + 1)
      .filter((other) =>
        node !== other.node &&
        Math.min(box.right, other.box.right) - Math.max(box.left, other.box.left) > 1 &&
        Math.min(box.bottom, other.box.bottom) - Math.max(box.top, other.box.top) > 4
      )
      .map((other) => `${node.textContent} | ${other.node.textContent}`)
  )
}

test.describe("answering on Now", () => {
  test("a time from another day never covers a row's title or issue number", async ({ page, request }) => {
    test.setTimeout(120_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-now-dated-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${tag}` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      asks.push(
        await openAsk(request, {
          kind: `manual`,
          question: `Rotate the key ${tag}`,
          context: `The old key expires on Friday.`,
          minutesAgo: 43_200,
        }),
      )
      // Nothing seeds an old push, so the real row stands in for three: pushed a day ago, and
      // answered a day ago in a few words and in many.
      const at = new Date(Date.now() - 86_400_000).toISOString()
      const answer = (option: string) => ({ id: uuidV7(), kind: `done`, option, note: null, at })
      await page.route(`**/api/engine/overview*`, async (route) => {
        const response = await route.fetch()
        const body = await response.json()
        const row = body.waiting.rows.find((r: { title: string }) => r.title.includes(tag))
        const old = {
          ...row,
          issue: `spy4x/seed#226200`,
          title: `Rotate the key ${tag} on Friday before it expires and verify the rollout`,
        }
        body.waiting.rows = [
          { ...old, pushedAt: at },
          { ...old, askId: uuidV7(), answer: answer(`Ship today`) },
          { ...old, askId: uuidV7(), answer: answer(`Merge it now and split the follow-up work`) },
        ]
        await route.fulfill({ response, json: body })
      })
      await signIn(page, email, password)
      const rows = page.locator("[data-e2e=now-needs-row]").filter({ hasText: tag })
      await gotoApp(page, `/`, rows.first())
      await expect(rows).toHaveCount(3)
      await expect(rows.first()).toContainText(/Pushed .*\d{4}/)
      for (const width of [390, 640, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        for (const row of await rows.all()) {
          expect.soft(await row.evaluate(overlaps), `${width} px`).toEqual([])
        }
      }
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

  test("Answer next expands the dock, a blinks the open one, a row opens it, and Ctrl+Z takes back one answer", async ({ page, request }) => {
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
      const dock = page.locator("[data-e2e=decision-dock]")
      const toggle = page.locator("[data-e2e=dock-toggle]")
      const question = page.locator("[data-e2e=dock-body]").getByRole(`heading`, { level: 2 })
      const blink = page.locator(`[data-e2e=dock] .outline-accent-600`)
      await expect(page.locator("dialog[open]")).toHaveCount(0)

      // A desktop's first visit shows the dock open. Collapsed, Answer next expands it.
      await expect(toggle).toHaveAttribute(`aria-expanded`, `true`)
      await toggle.click()
      await expect(toggle).toHaveAttribute(`aria-expanded`, `false`)
      await page.locator("[data-e2e=now-answer-next]").click()
      await expect(toggle).toHaveAttribute(`aria-expanded`, `true`)
      await expect(question).toBeFocused()
      await expect(blink).toHaveCount(0)

      // Open already, `a` keeps it open, focuses the question and blinks it briefly.
      await page.locator("body").click({ position: { x: 1, y: 1 } })
      await page.keyboard.press(`a`)
      await expect(question).toBeFocused()
      await expect(blink).toHaveCount(1)
      // Drawn, not only classed: the panel's shadow once hid a ring here.
      await expect(blink).toHaveCSS(`outline-style`, `solid`)
      await expect(blink).not.toHaveCSS(`outline-color`, `rgba(0, 0, 0, 0)`)
      await expect(blink).toHaveCount(0)
      await expect(toggle).toHaveAttribute(`aria-expanded`, `true`)

      // Under reduced motion the same time shows an outline that goes without a transition.
      await page.emulateMedia({ reducedMotion: `reduce` })
      await page.locator("body").click({ position: { x: 1, y: 1 } })
      await page.keyboard.press(`a`)
      await expect(blink).toHaveCount(1)
      await expect(blink).not.toHaveCSS(`transition-property`, /outline-color/)
      await expect(blink).toHaveCSS(`animation-name`, `none`)
      await expect(blink).toHaveCount(0)
      await page.emulateMedia({ reducedMotion: `no-preference` })

      // A row opens the dock on that row, its question focused; `1` answers it.
      await decision.click()
      await expect(question).toHaveText(`Ship ${tag}?`)
      await expect(question).toBeFocused()
      await page.keyboard.press(`1`)
      await expect(decision).toContainText(/Answered: Ship today · \d{1,2}:\d{2}( [AP]M)?$/)
      await expect(dock.locator("[data-e2e=now-answer-status]")).toHaveText(
        /^Answer saved\. (Ctrl\+Z|⌘Z) undoes it\.$/,
        { useInnerText: true },
      )
      await expect(page.locator("[data-e2e=now-answer-toast]")).toHaveCount(0)

      // `e` marks the step done; Ctrl+Z undoes that one answer and leaves the first.
      await step.click()
      await expect(question).toHaveText(`Rotate the key ${tag}`)
      await expect(question).toBeFocused()
      await page.keyboard.press(`e`)
      await expect(step).toContainText(/Answered: Done · \d{1,2}:\d{2}( [AP]M)?$/)
      await page.keyboard.press(`ControlOrMeta+z`)
      await expect(step).not.toContainText(`Answered:`)
      await expect(decision).toContainText(`Answered: Ship today`)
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

  test("the palette finds Answer by reply and Mark done by resolve, and opens the dock on the picked ask, focused", async ({ page, request }) => {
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
      const dock = page.locator("[data-e2e=decision-dock]")
      const question = page.locator("[data-e2e=dock-body]").getByRole(`heading`, { level: 2 })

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

      // "resolve" finds Mark done; picking it opens the dock on the step, its question focused.
      await page.keyboard.press(`ControlOrMeta+k`)
      await expect(palette).toBeVisible()
      await page.keyboard.type(`resolve`)
      await options.filter({ hasText: `Mark done: \u2068Rotate the key ${tag}\u2069` }).click()
      await expect(palette).toBeHidden()
      await expect(question).toHaveText(`Rotate the key ${tag}`)
      await expect(question).toBeFocused()
      // Nothing was written: the owner presses Mark done in the dock.
      await expect(step).not.toContainText(`Answered:`)
      await page.keyboard.press(`Tab`)
      await expect(dock.locator(`:focus`)).toHaveCount(1)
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

  test("on a touch phone a row opens the dock without covering Answer next, the dock offers Undo, and a question's row shows the typed answer", async ({ browser, request }) => {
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
          issue: `spy4x/seed#1`,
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
      const dock = page.locator("[data-e2e=decision-dock]")
      const toggle = page.locator("[data-e2e=dock-toggle]")
      const question = page.locator("[data-e2e=dock-body]").getByRole(`heading`, { level: 2 })
      const status = dock.locator("[data-e2e=now-answer-status]")
      const next = page.locator("[data-e2e=now-answer-next]")
      const typed = `Use Postgres ${tag}`

      // A phone's first visit shows the dock collapsed; Answer next expands it.
      await expect(toggle).toHaveAttribute(`aria-expanded`, `false`)
      await next.tap()
      await expect(toggle).toHaveAttribute(`aria-expanded`, `true`)
      await expect(question).toBeVisible()
      await toggle.tap()
      await expect(toggle).toHaveAttribute(`aria-expanded`, `false`)

      // A tap just above the text of "Open on GitHub" still opens the issue.
      await context.route(`https://github.com/**`, (route) => route.fulfill({ body: `` }))
      await row.tap()
      await expect(question).toHaveText(`Which database ${tag}?`)
      const link = (await dock.getByRole(`link`, { name: `Open on GitHub` }).boundingBox())!
      const opened = page.waitForEvent(`popup`, { timeout: 10_000 })
      await page.touchscreen.tap(link.x + link.width / 2, link.y - 8)
      const issue = await opened
      await expect(issue).toHaveURL(`https://github.com/spy4x/seed/issues/1`)
      await issue.close()
      await toggle.tap()

      const answerQuestion = async () => {
        await row.tap()
        await expect(question).toHaveText(`Which database ${tag}?`)
        await dock.getByLabel(`Your answer`).fill(typed)
        await dock.getByRole(`button`, { name: `Send answer` }).tap()
        await expect(question).not.toHaveText(`Which database ${tag}?`)
      }

      await answerQuestion()
      // The open dock covers neither Answer next nor the rest of the page's controls.
      const dockBox = (await page.locator("[data-e2e=dock-body]").boundingBox())!
      const nextBox = (await next.boundingBox())!
      expect(nextBox.y + nextBox.height, `Answer next ends above the dock`).toBeLessThanOrEqual(
        dockBox.y,
      )
      await page.screenshot({ path: test.info().outputPath(`now-dock-390.png`) })
      const { violations } = await new AxeBuilder({ page })
        .include("[data-e2e=decision-dock]").withTags(WCAG_TAGS).analyze()
      expect(violations.flatMap((each) => each.nodes.map((node) => `${each.id}: ${node.target}`)))
        .toEqual([])
      // No keyboard on a phone, so no key hint.
      await expect(status).toHaveText(`Answer saved.`, { useInnerText: true })
      await dock.locator("[data-e2e=now-answer-status-undo]").tap()
      await expect(status).toHaveText(`Undone. It needs you again.`)
      await expect(row).not.toContainText(`Answered:`)

      await toggle.tap()
      await answerQuestion()
      await toggle.tap()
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
