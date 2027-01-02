import type { APIRequestContext, Page } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"

const appBase = `http://app.localhost`
const password = `Passw0rd!`

async function openAsk(request: APIRequestContext, data: Record<string, unknown>): Promise<string> {
  const opened = await request.post(`${appBase}/api/test/engine-ask`, { data })
  expect(opened.ok(), await opened.text()).toBe(true)
  return ((await opened.json()) as { id: string }).id
}

async function closeAsk(request: APIRequestContext, id: string): Promise<void> {
  await request.post(`${appBase}/api/test/engine-ask/close`, { data: { id } })
}

async function cleanupUser(request: APIRequestContext, email: string): Promise<void> {
  const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
}

/**
 * Other specs on this stack open asks too, so the page reads only the asks whose title holds
 * `tag`: its own `fetch` filters the overview.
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

test.describe(`Needs you page`, () => {
  test(`opens from Now, rail, and palette with no dock, never jumps on arrival/close/answer at 1440px and 390px, guards double-press, and inline Undo reopens focused`, async ({ page, request }) => {
    test.setTimeout(180_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-needs-you-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${tag}` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      const runId = ((await run.json()) as { id: string }).id

      const firstId = await openAsk(request, {
        kind: `decision`,
        question: `First decision ${tag}?`,
        context: `First decision context for ${tag}.`,
        options: [
          { label: `Ship now`, detail: `Merge immediately` },
          { label: `Wait`, detail: `Hold for review` },
        ],
        runId,
        minutesAgo: 90,
      })
      asks.push(firstId)
      const secondId = await openAsk(request, {
        kind: `decision`,
        question: `Second decision ${tag}?`,
        context: `Second decision context for ${tag}.`,
        options: [
          { label: `Keep`, detail: `` },
          { label: `Drop`, detail: `` },
        ],
        runId,
        minutesAgo: 60,
      })
      asks.push(secondId)
      const thirdId = await openAsk(request, {
        kind: `decision`,
        question: `Third decision ${tag}?`,
        context: `Third decision context for ${tag}.`,
        options: [
          { label: `Approve`, detail: `` },
          { label: `Hold`, detail: `` },
        ],
        runId,
        minutesAgo: 30,
      })
      asks.push(thirdId)
      const manualId = await openAsk(request, {
        kind: `manual`,
        question: `Manual step ${tag}`,
        context: `Do the manual step once.`,
        minutesAgo: 120,
      })
      asks.push(manualId)

      await keepOnlyAsks(page, tag)
      await page.setViewportSize({ width: 1440, height: 900 })
      await signIn(page, email, password)
      await gotoApp(page, `/`, page.locator(`[data-e2e=now-title]`))
      await expect(page.locator(`[data-e2e=decision-dock]`)).toHaveCount(0)

      // 1. Open Needs you from Now's Answer next button.
      await page.locator(`[data-e2e=now-answer-next]`).click()
      await expect(page).toHaveURL(/\/needs-you$/)
      await expect(page.locator(`[data-e2e=needs-you-title]`)).toBeVisible()
      await expect(page.locator(`[data-e2e=decision-dock]`)).toHaveCount(0)

      // Open Needs you from the rail.
      await page.locator(`a[href="/"]`).first().click()
      await expect(page.locator(`[data-e2e=now-title]`)).toBeVisible()
      await page.locator(`a[href="/needs-you"]`).first().click()
      await expect(page).toHaveURL(/\/needs-you$/)
      await expect(page.locator(`[data-e2e=needs-you-title]`)).toBeVisible()

      // Open Needs you from the command palette ("Go to Needs you").
      await page.locator(`a[href="/"]`).first().click()
      await expect(page.locator(`[data-e2e=now-title]`)).toBeVisible()
      const palette = page.locator(`[data-e2e=palette]`)
      await page.keyboard.press(`ControlOrMeta+k`)
      await expect(palette).toBeVisible()
      await page.keyboard.type(`Go to Needs you`)
      await palette.getByRole(`option`, { name: `Go to Needs you` }).click()
      await expect(page).toHaveURL(/\/needs-you$/)
      await expect(page.locator(`[data-e2e=needs-you-title]`)).toBeVisible()
      await expect(page.locator(`[data-e2e=decision-dock]`)).toHaveCount(0)

      // Groups: Do first (3 oldest-first decisions) and When you can (1 manual step).
      await expect(page.locator(`[data-e2e=needs-you-heading-do-first]`)).toContainText(
        `Do first · 3`,
      )
      await expect(page.locator(`[data-e2e=needs-you-heading-when-you-can]`)).toContainText(
        `When you can · 1`,
      )
      const openCard = page.locator(`[data-e2e=needs-you-open-card]`)
      await expect(openCard.locator(`h3`)).toContainText(`First decision ${tag}?`)

      // --- 1440x900 no-jump checks ---
      await openCard.scrollIntoViewIfNeeded()
      const beforeArrive1440 = (await openCard.boundingBox())!
      expect(beforeArrive1440).not.toBeNull()

      // New older item arrives above open item -> y unchanged.
      const arriving1440Id = await openAsk(request, {
        kind: `decision`,
        question: `Arrived older 1440 ${tag}?`,
        context: `Inserted above the open card.`,
        options: [{ label: `Ack`, detail: `` }],
        runId,
        minutesAgo: 200,
      })
      asks.push(arriving1440Id)
      await expect(
        page.locator(`[data-e2e=needs-you-closed-row]`, { hasText: `Arrived older 1440 ${tag}?` }),
      ).toBeVisible()
      const afterArrive1440 = (await openCard.boundingBox())!
      expect(Math.abs(afterArrive1440.y - beforeArrive1440.y)).toBeLessThanOrEqual(2)

      // Closed row above open item closes elsewhere -> stays as elsewhere row, y unchanged.
      await closeAsk(request, arriving1440Id)
      await expect(page.locator(`[data-e2e=needs-you-elsewhere-row]`).first()).toBeVisible()
      const afterClose1440 = (await openCard.boundingBox())!
      expect(Math.abs(afterClose1440.y - beforeArrive1440.y)).toBeLessThanOrEqual(2)

      // Answer first decision at 1440px -> collapses to answered row with Undo, next opens at same y focused.
      // Double-press guard: dispatch '1' 50ms after clicking Ship now (inside the browser so host
      // load cannot stretch the gap past 500ms); Second decision must stay open and unanswered.
      const beforeAnswer1440 = (await openCard.boundingBox())!
      await openCard.getByRole(`button`, { name: /Ship now/ }).evaluate((btn) => {
        ;(btn as HTMLButtonElement).click()
        setTimeout(() => {
          document.body.dispatchEvent(
            new KeyboardEvent(`keydown`, {
              key: `1`,
              code: `Digit1`,
              bubbles: true,
              cancelable: true,
            }),
          )
        }, 50)
      })
      await expect(openCard.locator(`h3`)).toContainText(`Second decision ${tag}?`)
      await expect(openCard.locator(`h3`)).toBeFocused()
      await expect(page.locator(`[data-e2e=needs-you-answered-row]`, { hasText: `Ship now` }))
        .toBeVisible()
      const afterAnswer1440 = (await openCard.boundingBox())!
      expect(Math.abs(afterAnswer1440.y - beforeAnswer1440.y)).toBeLessThanOrEqual(2)

      // Inline Undo reopens the undone item in its place, focused.
      await page.locator(`[data-e2e=needs-you-row-undo]`).first().click()
      await expect(openCard.locator(`h3`)).toContainText(`First decision ${tag}?`)
      await expect(openCard.locator(`h3`)).toBeFocused()

      // --- 390x844 phone checks ---
      await page.setViewportSize({ width: 390, height: 844 })
      await expect(openCard.locator(`h3`)).toContainText(`First decision ${tag}?`)
      await openCard.scrollIntoViewIfNeeded()
      const beforeArrive390 = (await openCard.boundingBox())!

      // Optional screenshot at 390 px when NEEDS_YOU_SHOT is set.
      const shotPath = process.env.NEEDS_YOU_SHOT
      if (shotPath) {
        await page.screenshot({ path: shotPath, fullPage: false })
      }

      // No horizontal overflow at 390 px.
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth > document.documentElement.clientWidth
      )
      expect(overflow).toBe(false)

      // New older item arrives above open item at 390 px -> y unchanged.
      const arriving390Id = await openAsk(request, {
        kind: `decision`,
        question: `Arrived older 390 ${tag}?`,
        context: `Inserted above the open card on phone.`,
        options: [{ label: `Ack`, detail: `` }],
        runId,
        minutesAgo: 260,
      })
      asks.push(arriving390Id)
      await expect(
        page.locator(`[data-e2e=needs-you-closed-row]`, { hasText: `Arrived older 390 ${tag}?` }),
      ).toBeVisible()
      const afterArrive390 = (await openCard.boundingBox())!
      expect(Math.abs(afterArrive390.y - beforeArrive390.y)).toBeLessThanOrEqual(2)

      // Closed row above open item closes elsewhere at 390 px -> stays in place, y unchanged.
      await closeAsk(request, arriving390Id)
      await expect(page.locator(`[data-e2e=needs-you-elsewhere-row]`)).toHaveCount(2)
      const afterClose390 = (await openCard.boundingBox())!
      expect(Math.abs(afterClose390.y - beforeArrive390.y)).toBeLessThanOrEqual(2)

      // Answer first decision at 390 px -> next opens at same screen y focused.
      const beforeAnswer390 = (await openCard.boundingBox())!
      await openCard.getByRole(`button`, { name: /Ship now/ }).click()
      await expect(openCard.locator(`h3`)).toContainText(`Second decision ${tag}?`)
      await expect(openCard.locator(`h3`)).toBeFocused()
      const afterAnswer390 = (await openCard.boundingBox())!
      expect(Math.abs(afterAnswer390.y - beforeAnswer390.y)).toBeLessThanOrEqual(2)
    } finally {
      for (const id of asks) {
        await closeAsk(request, id)
      }
      await cleanupUser(request, email)
    }
  })

  test(`offers Undo again after one that could not reach the server, and the row can be answered again`, async ({ page, request }) => {
    test.setTimeout(150_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-needs-you-undo-${tag}@example.com`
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
      const openCard = page.locator(`[data-e2e=needs-you-open-card]`)
      await gotoApp(page, `/needs-you`, openCard)
      await expect(openCard.locator(`h3`)).toHaveText(`Undo ship ${tag}?`)

      await openCard.getByRole(`button`, { name: /Ship today/ }).click()
      const undoBtn = page.locator(`[data-e2e=needs-you-row-undo]`).first()
      await expect(undoBtn).toBeEnabled({ timeout: 30_000 })

      blocked = true
      await undoBtn.click()
      await expect(page.locator(`[data-e2e=needs-you-undo-error]`)).toBeVisible({ timeout: 40_000 })
      await expect(undoBtn).toBeEnabled()

      blocked = false
      await undoBtn.click()
      await expect(openCard.locator(`h3`)).toHaveText(`Undo ship ${tag}?`)
      await expect(openCard.locator(`h3`)).toBeFocused()

      // The row can be answered again after the retry.
      await openCard.getByRole(`button`, { name: /Ship today/ }).click()
      await expect(page.locator(`[data-e2e=needs-you-answered-row]`, { hasText: `Ship today` }))
        .toBeVisible()
    } finally {
      for (const id of asks) {
        await closeAsk(request, id)
      }
      await cleanupUser(request, email)
    }
  })

  test(`sends concurrent answers and shows an error toast if the first answer fails after moving`, async ({ page, request }) => {
    test.setTimeout(150_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-needs-you-conc-${tag}@example.com`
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
          question: `First concurrent ${tag}?`,
          options: [{ label: `Option One`, detail: `` }],
          runId,
          minutesAgo: 90,
        }),
        await openAsk(request, {
          kind: `decision`,
          question: `Second concurrent ${tag}?`,
          options: [{ label: `Option Two`, detail: `` }],
          runId,
          minutesAgo: 30,
        }),
      )
      await page.setViewportSize({ width: 1440, height: 900 })
      await keepOnlyAsks(page, tag)

      // Force answer RPCs over HTTP by closing WS on engine.answer so route interception can hold
      // the first answer until the second is sent, then fail the first.
      const answerUrls: string[] = []
      let releaseFirst: (() => void) | null = null
      const firstHeld = new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      await page.routeWebSocket(/./, (socket) => {
        const server = socket.connectToServer()
        socket.onMessage((message) => {
          if (String(message).includes(`engine.answer`)) void socket.close()
          else server.send(message)
        })
      })
      await page.route(`**/engine.answer`, async (route) => {
        const index = answerUrls.length
        answerUrls.push(route.request().url())
        if (index === 0) {
          await firstHeld
          await route.abort(`failed`)
          return
        }
        releaseFirst?.()
        await route.fallback()
      })

      await signIn(page, email, password)
      const openCard = page.locator(`[data-e2e=needs-you-open-card]`)
      await gotoApp(page, `/needs-you`, openCard)
      await expect(openCard.locator(`h3`)).toHaveText(`First concurrent ${tag}?`)

      // Answer first question; UI advances immediately while first request is held.
      await openCard.getByRole(`button`, { name: /Option One/ }).click()
      await expect(openCard.locator(`h3`)).toHaveText(`Second concurrent ${tag}?`)

      // Wait past the 500ms double-press guard, then answer second question while first is still in flight.
      await page.waitForTimeout(600)
      await openCard.getByRole(`button`, { name: /Option Two/ }).click()

      // Both requests were sent, and the first failure shows an error toast with the first title.
      await expect.poll(() => answerUrls.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
      await expect(
        page.getByText(`First concurrent ${tag}?`),
      ).toBeVisible({ timeout: 20_000 })
    } finally {
      for (const id of asks) {
        await closeAsk(request, id)
      }
      await cleanupUser(request, email)
    }
  })
})
