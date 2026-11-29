import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * The daily digests (`/digests`, spy4x/ringmaster-next#340): Now's Today strip opens the list,
 * newest first; a digest's page shows its text with only GitHub addresses as links and `[`/`]`
 * step to its neighbours; both pages and the empty list pass axe-core and fit a phone without
 * scrolling sideways. The specs share the `digests` table, so they run one after the other.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const OPERATOR = 2

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

test.describe.configure({ mode: "serial" })

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/** Signs up `email`, then makes them the operator, who may open the digests; signed out after. */
async function signUpOperator(request: APIRequestContext, email: string): Promise<void> {
  const response = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(response.ok(), await response.text()).toBe(true)
  const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
  expect(signedOut.ok(), await signedOut.text()).toBe(true)
  const promoted = await request.post(`${appBase}/api/test/set-role`, {
    data: { login: email, role: OPERATOR },
  })
  expect(promoted.ok(), await promoted.text()).toBe(true)
}

/** Deletes every stored digest. */
async function clearDigests(request: APIRequestContext): Promise<void> {
  const cleared = await request.post(`${appBase}/api/test/engine-digests/clear`)
  expect(cleared.ok(), await cleared.text()).toBe(true)
}

/** Stores one digest through the test route and answers its id. */
async function addDigest(
  request: APIRequestContext,
  data: { text: string; hoursAgo: number; done?: number; summary?: string },
): Promise<string> {
  const added = await request.post(`${appBase}/api/test/engine-digest`, { data })
  expect(added.ok(), await added.text()).toBe(true)
  return (await added.json() as { id: string }).id
}

/** Every axe-core violation inside the page's `<main>`, as `rule: target` lines. */
async function violationsInMain(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("main").withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

/** Whether neither the page nor a box inside `<main>` scrolls sideways. */
function fits(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    document.documentElement.scrollWidth <= globalThis.innerWidth &&
    [...document.querySelectorAll("main *")].every((el) =>
      el.scrollWidth <= el.clientWidth + 1 ||
      !/auto|scroll/.test(getComputedStyle(el).overflowX)
    )
  )
}

/** Presses a key on the page itself, with nothing focused, as a person who clicked the page. */
async function press(page: Page, key: string): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press(key)
}

test.describe("Daily digests", () => {
  test("says there is no digest yet, and passes axe-core on a phone and a desktop", async ({ page, request }) => {
    test.setTimeout(60_000)
    const email = `e2e-digests-empty-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpOperator(request, email)
      await clearDigests(request)
      await signIn(page, email, password)
      const empty = page.locator("[data-e2e=digests-empty]")
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1200 })
        await gotoApp(page, "/digests", empty)
        await expect(empty).toContainText("No digests yet")
        expect(await violationsInMain(page), `empty /digests at ${width} px`).toEqual([])
      }
    } finally {
      await cleanup(request, email)
    }
  })

  test("opens from Now, lists newest first, and shows a digest with its links and neighbours", async ({ page, request }) => {
    // Two widths through axe-core on both pages, and the keys, outgrow 30 s.
    test.setTimeout(90_000)
    const email = `e2e-digests-${uuidV7().slice(-8)}@example.com`
    const longUrl = `https://example.com/${"a".repeat(300)}`
    try {
      await signUpOperator(request, email)
      await clearDigests(request)
      // A run gives Now a project, so it shows its Today strip.
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${uuidV7().slice(-8)}` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      const older = await addDigest(request, { text: "Two nights ago.", hoursAgo: 48, done: 0 })
      const yesterday = await addDigest(request, {
        text:
          `Yesterday.\nMerged https://github.com/spy4x/seed/pull/12\n<script>alert(1)</script> ${longUrl}`,
        hoursAgo: 24,
        done: 1,
        summary: "Merged 1 issue. Nothing waits on you.",
      })
      const newest = await addDigest(request, { text: "Last night.", hoursAgo: 0, done: 3 })

      await signIn(page, email, password)
      await expect(page).toHaveURL(`/`)
      const link = page.locator("[data-e2e=now-digests]")
      await expect(link).toBeVisible()
      await link.click()
      await expect(page).toHaveURL(`/digests`)
      const rows = page.locator("[data-e2e=digests-row]")
      await expect(rows).toHaveCount(3)
      const hrefs = await page.locator("[data-e2e=digests-row-link]").evaluateAll((els) =>
        els.map((el) => el.getAttribute("href"))
      )
      expect(hrefs).toEqual([newest, yesterday, older].map((id) => `/digests/${id}`))
      await expect(page.locator("[data-e2e=digests-row-meta]").first()).toContainText("3 merged")

      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1200 })
        await gotoApp(page, "/digests", rows.first())
        expect(await violationsInMain(page), `/digests at ${width} px`).toEqual([])
        expect(await fits(page), `/digests scrolls sideways at ${width} px`).toBe(true)
        await gotoApp(page, `/digests/${yesterday}`, page.locator("[data-e2e=digest-text]"))
        expect(await violationsInMain(page), `a digest at ${width} px`).toEqual([])
        expect(await fits(page), `a digest scrolls sideways at ${width} px`).toBe(true)
      }

      // Only the owner's PR address is a link; the markup stays text.
      const text = page.locator("[data-e2e=digest-text]")
      await expect(text.locator("a")).toHaveCount(1)
      await expect(text.locator("a")).toHaveAttribute(
        "href",
        "https://github.com/spy4x/seed/pull/12",
      )
      await expect(text).toContainText("<script>alert(1)</script>")
      await expect(page.locator("[data-e2e=digest-title]")).toBeFocused()
      await expect(page.locator("[data-e2e=digest-summary]")).toHaveText(
        "Merged 1 issue. Nothing waits on you.",
      )

      // The keys step to the newer digest and back past this one to the older.
      await press(page, "]")
      await expect(page).toHaveURL(`/digests/${newest}`)
      await expect(page.locator("[data-e2e=digest-text]")).toHaveText("Last night.")
      await expect(page.locator("[data-e2e=digest-summary]")).toHaveCount(0)
      await expect(page.locator("[data-e2e=digest-newer]")).toHaveCount(0)
      await press(page, "[")
      await expect(page).toHaveURL(`/digests/${yesterday}`)
      await expect(page.locator("[data-e2e=digest-older]")).toBeVisible()
      await press(page, "[")
      await expect(page).toHaveURL(`/digests/${older}`)
      await expect(page.locator("[data-e2e=digest-text]")).toHaveText("Two nights ago.")
    } finally {
      await cleanup(request, email)
    }
  })
})
