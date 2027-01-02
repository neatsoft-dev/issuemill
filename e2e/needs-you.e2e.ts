import type { APIRequestContext } from "@playwright/test"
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

test.describe(`Needs you page`, () => {
  test(`opens from rail and Now with no corner dock, groups items, answers, undoes, and never jumps`, async ({ page, request }) => {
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

      const firstId = await openAsk(request, {
        kind: `decision`,
        question: `First decision ${tag}?`,
        context: `First decision context for ${tag}.`,
        options: [
          { label: `Ship now`, detail: `Merge immediately` },
          { label: `Wait`, detail: `Hold for review` },
        ],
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
        minutesAgo: 30,
      })
      asks.push(secondId)
      const manualId = await openAsk(request, {
        kind: `manual`,
        question: `Manual step ${tag}`,
        context: `Do the manual step once.`,
        minutesAgo: 120,
      })
      asks.push(manualId)

      await signIn(page, email, password)
      await gotoApp(page, `/`, page.locator(`[data-e2e=now-title]`))
      await expect(page.locator(`[data-e2e=decision-dock]`)).toHaveCount(0)

      // Open Needs you from Now's Answer next button.
      await page.locator(`[data-e2e=now-answer-next]`).click()
      await expect(page).toHaveURL(/\/needs-you$/)
      await expect(page.locator(`[data-e2e=needs-you-title]`)).toBeVisible()
      await expect(page.locator(`[data-e2e=decision-dock]`)).toHaveCount(0)

      // Groups: Do first (2 oldest-first decisions) and When you can (1 manual step).
      await expect(page.locator(`[data-e2e=needs-you-heading-do-first]`)).toContainText(
        `Do first ·`,
      )
      await expect(page.locator(`[data-e2e=needs-you-heading-when-you-can]`)).toContainText(
        `When you can ·`,
      )
      await expect(page.locator(`[data-e2e=needs-you-open-card] h3`)).toContainText(
        `First decision ${tag}?`,
      )

      // No-jump check at 1440 px when a new older item arrives above the open card.
      await page.setViewportSize({ width: 1440, height: 900 })
      const openCard = page.locator(`[data-e2e=needs-you-open-card]`)
      await openCard.scrollIntoViewIfNeeded()
      const beforeBox = await openCard.boundingBox()
      expect(beforeBox).not.toBeNull()

      const arrivingId = await openAsk(request, {
        kind: `decision`,
        question: `Arrived older ${tag}?`,
        context: `Inserted above the open card.`,
        options: [{ label: `Ack`, detail: `` }],
        minutesAgo: 200,
      })
      asks.push(arrivingId)
      await expect(
        page.locator(`[data-e2e=needs-you-closed-row]`, { hasText: `Arrived older ${tag}?` }),
      )
        .toBeVisible()
      const afterArriveBox = await openCard.boundingBox()
      expect(afterArriveBox).not.toBeNull()
      expect(Math.abs(afterArriveBox!.y - beforeBox!.y)).toBeLessThanOrEqual(2)

      // Answer first decision; focus moves to next h3 and answered row stays with inline Undo.
      await openCard.getByRole(`button`, { name: /Ship now/ }).click()
      await expect(page.locator(`[data-e2e=needs-you-open-card] h3`)).toContainText(
        `Second decision ${tag}?`,
      )
      await expect(page.locator(`[data-e2e=needs-you-open-card] h3`)).toBeFocused()
      await expect(page.locator(`[data-e2e=needs-you-answered-row]`, { hasText: `Ship now` }))
        .toBeVisible()

      // Undo the answered row inline.
      await page.locator(`[data-e2e=needs-you-row-undo]`).first().click()
      await expect(
        page.locator(`[data-e2e=needs-you-closed-row]`, { hasText: `First decision ${tag}?` }),
      )
        .toBeVisible()

      // 390 px phone check & one screenshot.
      await page.setViewportSize({ width: 390, height: 844 })
      await expect(page.locator(`[data-e2e=needs-you-open-card]`)).toBeVisible()
      await page.screenshot({ path: `/tmp/needs-you-390.png`, fullPage: false })

      // Verify no horizontal overflow at 390 px.
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth > document.documentElement.clientWidth
      )
      expect(overflow).toBe(false)
    } finally {
      for (const id of asks) {
        await closeAsk(request, id)
      }
      await request.post(`${appBase}/api/test/cleanup-user`, { data: { email } })
    }
  })
})
