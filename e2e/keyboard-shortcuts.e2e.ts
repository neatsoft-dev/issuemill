import { type APIRequestContext, type Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * The keyboard shortcuts of the SPA: `g` then a letter goes to Now, Projects, Runs, Spend or the
 * profile, on any keyboard layout and never while the person types in a field; Ctrl K and `/` open
 * the command palette, and `?` lists every shortcut. The shortcuts dialog and the palette pass
 * axe-core in the light and the dark theme.
 */

const apiBase = "http://app.localhost"
const headers = { origin: apiBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const OPERATOR = 2

/** The WCAG A and AA rules axe-core checks a dialog against. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

function address(name: string): string {
  return `e2e-shortcuts-${name}-${uuidV7().slice(-8)}@example.com`
}

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${apiBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/** Signs up `email`, then makes them the operator, whose pages the keys open; signed out after. */
async function signUpOperator(request: APIRequestContext, email: string): Promise<void> {
  const response = await signUpWithCode(request, `${apiBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(response.ok(), await response.text()).toBe(true)
  const signedOut = await request.post(`${apiBase}/api/auth/sign-out`, { headers })
  expect(signedOut.ok(), await signedOut.text()).toBe(true)
  const promoted = await request.post(`${apiBase}/api/test/set-role`, {
    data: { login: email, role: OPERATOR },
  })
  expect(promoted.ok(), await promoted.text()).toBe(true)
}

/** Every axe-core violation inside the open modal dialog, as `rule: target` lines. */
async function violationsInDialog(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("dialog[open]")
    .withTags(WCAG_TAGS).analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

/** Presses a key on the page itself, with nothing focused, as a person who clicked the page. */
async function press(page: Page, keys: string): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  for (const key of keys.split(" ")) await page.keyboard.press(key)
}

/**
 * Presses the physical keys `codes` on a Russian layout, where they type `keys`: what a browser
 * sends then, since Playwright's keyboard types the US layout only.
 */
async function pressRussian(page: Page, keys: string[], codes: string[]): Promise<void> {
  await page.evaluate(({ keys, codes }) => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    keys.forEach((key, i) =>
      document.body.dispatchEvent(
        new KeyboardEvent(`keydown`, { key, code: codes[i], bubbles: true, cancelable: true }),
      )
    )
  }, { keys, codes })
}

/** What the shortcuts list names for Now's answer keys, only while Now is open. */
const NOW_KEYS = [
  "Answer next",
  "Choose option 1 to 9 in the answer panel",
  "Mark done in the answer panel",
  "Add a note in the answer panel",
  "Next ask in the answer panel, else the next row",
  "Previous ask in the answer panel, else the previous row",
  "Undo the last answer",
]

/** Runs' keys as "This page" lists them while Runs is open. */
const RUNS_KEYS = [
  "Search runs",
  "Clear filters",
  "Next run",
  "Previous run",
  "Open the highlighted run",
]

test.describe("keyboard shortcuts", () => {
  test("g n, g p, g r, g s and g , go to each page, also on a Russian layout, and do nothing in a field", async ({ page, request }) => {
    const email = address("go-to")
    try {
      await signUpOperator(request, email)
      await signIn(page, email, password)
      await expect(page).toHaveURL(`/`)

      // The first page may still be settling, so the first sequence is pressed until it lands.
      await expect(async () => {
        await press(page, "g p")
        await expect(page).toHaveURL(`/projects`, { timeout: 1500 })
      }).toPass({ timeout: 15_000 })
      await press(page, "g r")
      await expect(page).toHaveURL(`/runs`)
      await press(page, "g s")
      await expect(page).toHaveURL(`/spend`)
      await press(page, "g ,")
      await expect(page).toHaveURL(/\/profile(\/account)?$/)
      await press(page, "g n")
      await expect(page).toHaveURL(`/`)

      // On a Russian layout the same physical keys type п and з: g p.
      await pressRussian(page, [`п`, `з`], [`KeyG`, `KeyP`])
      await expect(page).toHaveURL(`/projects`)

      // In the palette's field the letters are text, not shortcuts.
      await press(page, "Control+k")
      const palette = page.locator("[data-e2e=palette]")
      await expect(palette).toBeVisible()
      await page.keyboard.type("gr")
      await expect(page).toHaveURL(`/projects`)
      await page.keyboard.press("Escape")
      await expect(palette).toBeHidden()
    } finally {
      await cleanup(request, email)
    }
  })

  test("? lists every shortcut, with the answer keys on Now only, its single-key switch stays under the pointer, and off it unbinds the g sequences and / but not Ctrl K", async ({ page, request }) => {
    const email = address("switch")
    try {
      await signUpOperator(request, email)
      await signIn(page, email, password)
      await press(page, "?")
      const list = page.getByRole("dialog", { name: "Keyboard shortcuts" })
      await expect(list).toBeVisible()
      for (
        const text of [
          "Show keyboard shortcuts",
          "Open the command palette",
          "Close a dialog or menu",
          "Now",
          "Projects",
          "Runs",
          "Spend",
          "Profile",
        ]
      ) {
        await expect(list.locator("dt").getByText(text, { exact: true }).first()).toBeVisible()
      }
      await expect(list.getByText("Notes", { exact: true })).toHaveCount(0)
      await expect(list.getByText("Tags", { exact: true })).toHaveCount(0)
      // Now is open, so This page names the answer keys its screen binds.
      for (const text of NOW_KEYS) {
        await expect(list.locator("dt").getByText(text, { exact: true })).toBeVisible()
      }
      await page.keyboard.press("Escape")
      await expect(list).toBeHidden()
      await press(page, "g r")
      await expect(page).toHaveURL(`/runs`)
      await press(page, "?")
      await expect(list.getByText("Show keyboard shortcuts", { exact: true })).toBeVisible()
      for (const text of NOW_KEYS) {
        await expect(list.getByText(text, { exact: true })).toHaveCount(0)
      }
      // Runs is open, so This page names the keys its screen and its table bind.
      for (const text of RUNS_KEYS) {
        await expect(list.locator("dt").getByText(text, { exact: true })).toBeVisible()
      }
      await page.keyboard.press("Escape")
      await press(page, "g n")
      await expect(page).toHaveURL(`/`)

      for (const width of [390, 1440]) {
        // On the wide screen every row of Now fits, so the dialog scrolls only while it is pinned.
        await page.setViewportSize({ width, height: width === 1440 ? 1600 : 900 })
        await press(page, "?")
        const toggle = list.getByRole("switch", { name: "Single-key shortcuts" })
        await expect(toggle).toBeVisible()
        // The dialog slides in; measure once its opening animation has finished.
        await list.evaluate((dialog) =>
          Promise.all(
            dialog.getAnimations({ subtree: true }).map((animation) => animation.finished),
          )
        )
        // On a phone the list outgrows the screen and the dialog scrolls. A click scrolls the
        // switch into view before it presses; hovering first scrolls the same way, so `before` is
        // where the pointer is.
        await toggle.hover()
        const before = await toggle.boundingBox()
        await toggle.click()
        await expect(toggle).toHaveAttribute("aria-checked", "false")
        const off = await toggle.boundingBox()
        await toggle.click()
        await expect(toggle).toHaveAttribute("aria-checked", "true")
        const on = await toggle.boundingBox()
        expect([off?.y, on?.y], `width ${width}`).toEqual([before?.y, before?.y])

        // Opened with the single keys off, turning them on brings rows back above the switch.
        await toggle.click()
        await expect(toggle).toHaveAttribute("aria-checked", "false")
        await page.keyboard.press("Escape")
        await expect(list).toBeHidden()
        await press(page, "Control+k")
        await expect(page.locator("[data-e2e=palette]")).toBeVisible()
        await page.keyboard.type("Keyboard shortcuts")
        await page.getByRole("option", { name: /Keyboard shortcuts/ }).first().click()
        await expect(list).toBeVisible()
        await list.evaluate((dialog) =>
          Promise.all(
            dialog.getAnimations({ subtree: true }).map((animation) => animation.finished),
          )
        )
        await toggle.hover()
        const offStart = await toggle.boundingBox()
        await toggle.click()
        await expect(toggle).toHaveAttribute("aria-checked", "true")
        const onFromOff = await toggle.boundingBox()
        expect(onFromOff?.y, `width ${width}, opened off`).toBe(offStart?.y)
        // No row is drawn over the footer: the list ends above it and scrolls what does not fit.
        const gap = await list.evaluate((dialog) => {
          const footer = dialog.querySelector("footer")!
          const list = footer.previousElementSibling!
          const rows = dialog.querySelectorAll("dl > div")
          const clips = getComputedStyle(list).overflowY !== "visible"
          const last = (clips ? list : rows[rows.length - 1]).getBoundingClientRect()
          return footer.getBoundingClientRect().top - last.bottom
        })
        expect(gap, `width ${width}, opened off`).toBeGreaterThanOrEqual(0)
        // Once the pointer moves off the switch, the dialog drops the pinned height; on the wide
        // screen every row fits again without scrolling.
        await page.mouse.move(0, 0)
        await expect.poll(() => list.evaluate((dialog) => dialog.style.height)).toBe("")
        if (width === 1440) {
          const [scroll, client] = await list.evaluate((dialog) => [
            dialog.scrollHeight,
            dialog.clientHeight,
          ])
          expect(scroll, `width ${width}, pointer away`).toBeLessThanOrEqual(client)
        }
        await page.keyboard.press("Escape")
        await expect(list).toBeHidden()
      }

      // Off, the `g` sequences and `/` do nothing; Ctrl K still opens the palette.
      await press(page, "?")
      await list.getByRole("switch", { name: "Single-key shortcuts" }).click()
      await page.keyboard.press("Escape")
      await expect(list).toBeHidden()
      const url = page.url()
      await press(page, "g r")
      await press(page, "/")
      const palette = page.locator("[data-e2e=palette]")
      await expect(palette).toBeHidden()
      expect(page.url()).toBe(url)
      await press(page, "Control+k")
      await expect(palette).toBeVisible()
    } finally {
      await cleanup(request, email)
    }
  })

  test("the shortcuts dialog lists the palette's commands with the words that find them, on a phone too", async ({ page, request }) => {
    const email = address("commands")
    try {
      await signUpOperator(request, email)
      await signIn(page, email, password)
      await page.setViewportSize({ width: 390, height: 900 })
      await press(page, "?")
      const list = page.getByRole("dialog", { name: "Keyboard shortcuts" })
      await expect(list.getByRole("heading", { name: "Palette commands" })).toBeVisible()
      // Sign out has no keys: its row names it, a period only a screen reader hears, then the
      // words that find it.
      const signOut = list.locator("dt", { hasText: "log out, logout" })
      await expect(signOut).toHaveText("Sign out.log out, logout")
      // Nothing scrolls sideways: the long lines of words wrap.
      const sideways = await list.evaluate((dialog) =>
        [dialog, ...dialog.querySelectorAll("dl")].some((box) => box.scrollWidth > box.clientWidth)
      )
      expect(sideways).toBe(false)
    } finally {
      await cleanup(request, email)
    }
  })

  test("the palette finds a page by its alias, and it and the shortcuts dialog pass axe-core in light and dark", async ({ page, request }) => {
    const email = address("axe")
    try {
      await signUpOperator(request, email)
      await signIn(page, email, password)
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme })

        await press(page, "?")
        const list = page.getByRole("dialog", { name: "Keyboard shortcuts" })
        await expect(list).toBeVisible()
        await expect(list.getByRole("switch", { name: "Single-key shortcuts" })).toBeVisible()
        expect(await violationsInDialog(page), colorScheme).toEqual([])
        await page.keyboard.press("Escape")
        await expect(list).toBeHidden()

        await press(page, "/")
        const palette = page.locator("[data-e2e=palette]")
        await expect(palette).toBeVisible()
        expect(await violationsInDialog(page), colorScheme).toEqual([])
        await page.keyboard.press("Escape")
        await expect(palette).toBeHidden()
      }

      // "budget" is one of Spend's aliases: Enter opens the best match.
      await press(page, "Control+k")
      await page.keyboard.type("budget")
      await page.keyboard.press("Enter")
      await expect(page).toHaveURL(`/spend`)
    } finally {
      await cleanup(request, email)
    }
  })
})
