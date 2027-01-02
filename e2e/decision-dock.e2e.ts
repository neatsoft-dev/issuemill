import type { APIRequestContext, Locator, Page } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"

/**
 * The decision dock (spy4x/ringmaster#473): on Projects it shows the oldest decision; answering
 * it makes the row leave and Undo on the dock's line brings it back. A decision opened meanwhile
 * raises the count over the socket, with no reload, and leaves the question being read in place.
 * Now has the dock too (spy4x/issuemill#1411), and a run page's dock skips that run's own rows.
 */

const appBase = "http://app.localhost"
const password = "Passw0rd!"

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

/**
 * Other specs on this stack open asks too, so the page reads only the asks whose title holds
 * `tag`: its own `fetch` filters the overview (a `page.route` fetch is refused as another user).
 */
async function keepOnlyAsks(page: Page, tag: string): Promise<void> {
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
}

/**
 * Fails when `control` shares any column of pixels with the open dock, or a click on `control`
 * would miss. Only the left and right edges count: whether the two also meet vertically depends
 * on the page's length and the window's height, and a control above the dock today sits under it
 * once the page scrolls.
 */
async function expectClear(control: Locator, panel: Locator, what: string): Promise<void> {
  await control.scrollIntoViewIfNeeded()
  const a = await control.boundingBox()
  const b = await panel.boundingBox()
  expect(a, `${what} has a box`).not.toBeNull()
  expect(b, `the dock has a box`).not.toBeNull()
  const overlap = a!.x < b!.x + b!.width && b!.x < a!.x + a!.width
  expect(overlap, `${what} ${JSON.stringify(a)} shares columns with the dock ${JSON.stringify(b)}`)
    .toBe(false)
  // A trial click fails when another element, such as the dock, would take the click.
  await control.click({ trial: true, timeout: 5_000 })
}

/** Opens a run named `name` in the mirror; answers its id. */
async function openRun(request: APIRequestContext, name: string): Promise<string> {
  const run = await request.post(`${appBase}/api/test/engine-run`, { data: { name } })
  expect(run.ok(), await run.text()).toBe(true)
  return ((await run.json()) as { id: string }).id
}

test.describe("the decision dock", () => {
  test("at 1440 px the open dock leaves page controls clear, has one collapse control and no 0 badge", async ({ page, request }) => {
    test.setTimeout(120_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-decision-dock-clear-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      const here = await openRun(request, `e2e-here-${tag}`)
      const other = await openRun(request, `e2e-other-${tag}`)
      const options = [{ label: `Yes ${tag}`, detail: `` }, { label: `No`, detail: `` }]
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Clear here ${tag}?`,
          options,
          runId: here,
          minutesAgo: 30,
        }),
        await openAsk(request, {
          kind: `decision`,
          question: `Clear other ${tag}?`,
          options,
          runId: other,
          minutesAgo: 20,
        }),
      )
      await page.setViewportSize({ width: 1440, height: 900 })
      await keepOnlyAsks(page, tag)
      await signIn(page, email, password)
      const toggle = page.locator("[data-e2e=dock-toggle]")
      // The toggle's parent is the dock's panel: the box that floats over the page.
      const panel = toggle.locator(`..`)
      const dock = page.locator("[data-e2e=decision-dock]")
      const question = dock.getByRole(`heading`, { level: 2 })

      // A run's page answers its own ask; the dock holds the other run's.
      const answer = page.locator("[data-e2e=engine-run-answer]")
      await gotoApp(page, `/runs/${here}`, answer)
      await expect(toggle).toHaveAttribute(`aria-expanded`, `true`)
      await expect(question).toHaveText(`Clear other ${tag}?`)
      await expectClear(answer, panel, `the run's Answer button`)
      await expectClear(
        page.locator("[data-e2e=engine-run-needs-you]"),
        panel,
        `the run's Needs you section`,
      )

      const change = page.locator("[data-e2e=limits-load-change]")
      await gotoApp(page, `/limits`, change)
      await expect(page.locator("[data-e2e=dock-body]")).toBeVisible()
      await expectClear(change, panel, `Limits' Change… button`)

      // The toggle is the one collapse control: the header draws no second arrow.
      await expect(page.locator("[data-e2e=decision-dock-collapse]")).toHaveCount(0)
      await expect(panel.getByRole(`button`, { name: /collapse/i })).toHaveCount(0)

      // Next's keys show in its tooltip on hover and on keyboard focus, and only then.
      const next = page.locator("[data-e2e=decision-dock-next]")
      const tip = page.getByRole(`tooltip`, { name: `Next (J or Alt+↓)` })
      await expect(tip).toBeHidden()
      await next.hover()
      await expect(tip).toBeVisible()
      // The hint sits over the toggle's arrow, which still takes the click.
      const bar = (await toggle.boundingBox())!
      await toggle.click({
        trial: true,
        timeout: 5_000,
        position: { x: bar.width - 20, y: bar.height - 10 },
      })
      await page.mouse.move(0, 0)
      await expect(tip).toBeHidden()
      await page.locator("[data-e2e=decision-dock-previous]").focus()
      await page.keyboard.press(`Tab`)
      await expect(next).toBeFocused()
      await expect(tip).toBeVisible()

      // After the dock's last answer, "All answered." stands with no "0" badge on the toggle.
      await expect.poll(() => dockCount(toggle)).toBe(2)
      await expect(question).toHaveText(`Clear other ${tag}?`)
      // Focus first: the options gain their number keys when focus enters the dock, which
      // remounts them, so a click from outside the dock is lost on the way.
      await question.focus()
      await dock.getByRole(`button`, { name: new RegExp(`Yes ${tag}`) }).click()
      await expect(question).toHaveText(`Clear here ${tag}?`)
      await dock.getByRole(`button`, { name: new RegExp(`Yes ${tag}`) }).click()
      await expect(dock.locator("[data-e2e=now-answer-status]")).toHaveText(/^All answered\./, {
        useInnerText: true,
      })
      await expect(toggle).toHaveText(`Needs your answer`)
      await expect(toggle).not.toHaveAttribute(`aria-label`)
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

  test("on Projects it answers a decision with Undo, counts a new one over the socket, and Now has it too", async ({ page, request }) => {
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
      await keepOnlyAsks(page, tag)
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
      // A key hint opened under the resting pointer would cover the next option.
      await page.mouse.move(0, 0)
      await dock.getByRole(`button`, { name: /Ship today/ }).click()
      // After the last answer the dock stays, with "All answered." and Undo on its own line.
      await expect(line).toHaveText(/^All answered\./, { useInnerText: true })
      await expect(line).toBeFocused()
      await expect(page.locator("[data-e2e=now-answer-toast]")).toHaveCount(0)
      await dock.locator("[data-e2e=now-answer-status-undo]").click()
      await expect(question).toHaveText(`Dock ship ${tag}?`)
      await expect.poll(() => dockCount(toggle)).toBe(1)

      // Now has the dock too, and no modal.
      await page.locator(`a[href="/"]`).first().click()
      await expect(page.locator("[data-e2e=now-needs-row]").first()).toBeVisible()
      await expect(toggle).toHaveCount(1)
      await expect(page.locator("dialog[open]")).toHaveCount(0)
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

  test("offers Undo again after one that could not reach the server, and the row can be answered again", async ({ page, request }) => {
    test.setTimeout(150_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-decision-dock-undo-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${tag}` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      const runId = ((await run.json()) as { id: string }).id
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Undo ship ${tag}?`,
          options: [{ label: `Ship today`, detail: `` }],
          runId,
          minutesAgo: 43_200,
        }),
      )
      await page.setViewportSize({ width: 390, height: 844 })
      await keepOnlyAsks(page, tag)
      // While set, the Undo command reaches no server: its socket drops, and its HTTP retry fails.
      let blocked = false
      await page.routeWebSocket(/./, (socket) => {
        const server = socket.connectToServer()
        socket.onMessage((message) => {
          if (blocked && String(message).includes(`engine.answer.undo`)) void socket.close()
          else server.send(message)
        })
      })
      await page.route(
        `**/engine.answer.undo`,
        (route) => blocked ? route.abort() : route.fallback(),
      )
      await signIn(page, email, password)
      const toggle = page.locator("[data-e2e=dock-toggle]")
      const question = page.locator("[data-e2e=dock-body]").getByRole(`heading`, { level: 2 })
      const line = page.locator("[data-e2e=decision-dock] [data-e2e=now-answer-status]")
      const undo = page.locator("[data-e2e=decision-dock] [data-e2e=now-answer-status-undo]")
      await gotoApp(page, `/projects`, toggle)
      if (await toggle.getAttribute(`aria-expanded`) !== `true`) await toggle.click()
      await expect(question).toHaveText(`Undo ship ${tag}?`)
      await question.focus()
      await page.keyboard.press(`1`)
      await expect(undo).toBeEnabled({ timeout: 30_000 })
      blocked = true
      await undo.click()
      await expect(line).toContainText(`Couldn't undo the answer.`, { timeout: 40_000 })
      blocked = false
      await undo.click()
      await expect(question).toHaveText(`Undo ship ${tag}?`)
      // The row can be answered again after the retry.
      await page.locator("[data-e2e=decision-dock]").getByRole(`button`, { name: /Ship today/ })
        .click()
      await expect(line).toHaveText(/^All answered\./, { useInnerText: true })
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

  test("holds every kind, newest first, filters by kind and wraps Next on the last row", async ({ page, request }) => {
    test.setTimeout(120_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-decision-dock-kinds-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${tag}` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      const runId = ((await run.json()) as { id: string }).id
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Kinds ship ${tag}?`,
          options: [{ label: `Ship today`, detail: `` }, { label: `Wait`, detail: `` }],
          runId,
          minutesAgo: 43_200,
        }),
        await openAsk(request, {
          kind: `manual`,
          question: `Kinds rotate ${tag}`,
          context: `The old key expires on Friday.`,
          minutesAgo: 43_199,
        }),
      )
      await page.setViewportSize({ width: 1440, height: 900 })
      await keepOnlyAsks(page, tag)
      await signIn(page, email, password)
      const toggle = page.locator("[data-e2e=dock-toggle]")
      const question = page.locator("[data-e2e=dock-body]").getByRole(`heading`, { level: 2 })
      const position = page.locator("[data-e2e=decision-dock-position]")
      await gotoApp(page, `/projects`, question)
      // Newest first: the manual step leads, and both kinds count.
      await expect(question).toHaveText(`Kinds rotate ${tag}`)
      await expect(position).toHaveText(`1 of 2`)
      // Next on the last row goes back to the first.
      await page.locator("[data-e2e=decision-dock-next]").click()
      await expect(question).toHaveText(`Kinds ship ${tag}?`)
      await page.locator("[data-e2e=decision-dock-next]").click()
      await expect(question).toHaveText(`Kinds rotate ${tag}`)
      // The filter narrows to one kind and back; the toggle keeps the total.
      await page.locator("[data-e2e=decision-dock-filter-decision]").check({ force: true })
      await expect(question).toHaveText(`Kinds ship ${tag}?`)
      await expect(position).toHaveCount(0)
      expect(await dockCount(toggle)).toBe(2)
      await page.locator("[data-e2e=decision-dock-filter-all]").check({ force: true })
      await expect(position).toHaveText(`1 of 2`)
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

  test("a run page shows one answer form per row: the dock skips the run's own rows", async ({ page, request }) => {
    test.setTimeout(120_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-decision-dock-run-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      const own = await openRun(request, `e2e-own-${tag}`)
      const other = await openRun(request, `e2e-other-${tag}`)
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Own ship ${tag}?`,
          options: [{ label: `Ship today`, detail: `` }, { label: `Wait`, detail: `` }],
          runId: own,
          minutesAgo: 20,
        }),
        await openAsk(request, {
          kind: `decision`,
          question: `Other ship ${tag}?`,
          options: [{ label: `Yes`, detail: `` }],
          runId: other,
          minutesAgo: 30,
        }),
      )
      await page.setViewportSize({ width: 1440, height: 900 })
      await keepOnlyAsks(page, tag)
      await signIn(page, email, password)
      const question = page.locator("[data-e2e=dock-body]").getByRole(`heading`, { level: 2 })
      const section = page.locator("[data-e2e=engine-run-needs-you]")
      await gotoApp(page, `/runs/${own}`, section)
      // The dock reads the other run's decision; the open run's own row shows in the page only.
      await expect(question).toHaveText(`Other ship ${tag}?`)
      await expect(section.getByRole(`heading`, { level: 3 })).toHaveText(`Own ship ${tag}?`)
      await expect(page.getByRole(`heading`, { name: `Own ship ${tag}?` })).toHaveCount(1)
      await expect(page.locator("[data-e2e=decision-dock-position]")).toHaveCount(0)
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
