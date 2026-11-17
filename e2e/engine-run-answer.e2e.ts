import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * A run's "Needs you" and its neighbours (docs/engine-run-page.md, "Needs you"): a run with an
 * open decision shows it after the header with Answer as the primary action, takes an answer in
 * place and then reads "Answered: …" (axe-core checks the page before and after); Tab walks the
 * rows' buttons without losing focus, a first click answers, and `1` outside the rows answers
 * nothing; a run without
 * one shows no "Needs you"; and `]` and `[` move to the next and the previous run.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const ADMIN = 4
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

/** Signs up `email` as an administrator, who may answer, signed out again. */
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

/** Adds a run through the development route and answers its id. */
async function addRun(request: APIRequestContext, data: Record<string, unknown>): Promise<string> {
  const added = await request.post(`${appBase}/api/test/engine-run`, {
    data: { name: `e2e-${uuidV7().slice(-8)}`, ...data },
  })
  expect(added.ok(), await added.text()).toBe(true)
  return (await added.json() as { id: string }).id
}

/** Opens an ask in the mirror, as a mirror pass would; answers its id. */
async function openAsk(request: APIRequestContext, data: Record<string, unknown>): Promise<string> {
  const opened = await request.post(`${appBase}/api/test/engine-ask`, { data })
  expect(opened.ok(), await opened.text()).toBe(true)
  return ((await opened.json()) as { id: string }).id
}

/** An issue number of its own (at most seven digits), so no other spec renames its queue item. */
const uniqueIssue = () =>
  `spy4x/seed#${1_000_000 + Number.parseInt(uuidV7().slice(-6), 16) % 9_000_000}`

/** Every axe-core violation inside the page's `<main>`, as `rule: target` lines. */
async function violationsInMain(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("main").withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

/** Answers `email`'s cleanup; a failure only marks the test, as every spec does. */
async function cleanup(request: APIRequestContext, email: string, asks: string[]): Promise<void> {
  for (const id of asks) {
    await request.post(`${appBase}/api/test/engine-ask/close`, { data: { id } })
  }
  const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, { data: { login: email } })
  expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
}

test.describe("a run's Needs you", () => {
  test("shows the run's open decision, takes an answer in place, then reads Answered", async ({ page, request }) => {
    test.setTimeout(90_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-run-answer-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      const runId = await addRun(request, { status: "done", startedMinutesAgo: 30, minutes: 20 })
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Ship ${tag}?`,
          options: [{ label: `Ship today`, detail: `CI is green` }, { label: `Wait`, detail: `` }],
          context: `One flaky test`,
          runId,
          minutesAgo: 10,
        }),
      )
      await signIn(page, email, password)
      await page.setViewportSize({ width: 390, height: 2400 })
      const section = page.locator("[data-e2e=engine-run-needs-you]")
      await gotoApp(page, `/runs/${runId}`, section)
      await expect(section.getByRole(`heading`, { level: 3 })).toHaveText(`Ship ${tag}?`)
      expect(await violationsInMain(page), `a run with an open decision at 390 px`).toEqual([])

      // Answer, the header's primary action, takes focus to the question.
      await page.locator("[data-e2e=engine-run-answer]").click()
      await expect(section.getByRole(`heading`, { level: 3 })).toBeFocused()
      await section.getByRole(`button`, { name: /Ship today/ }).click()
      const answered = section.locator("[data-e2e=engine-run-answered]")
      await expect(answered).toContainText(/Answered: Ship today · \d{1,2}:\d{2}( [AP]M)?$/)
      await expect(page.locator("[data-e2e=engine-run-ask]")).toHaveCount(0)
      // With nothing left to answer, Answer leaves the header.
      await expect(page.locator("[data-e2e=engine-run-answer]")).toHaveCount(0)
      expect(await violationsInMain(page), `a run with an answered decision at 390 px`).toEqual([])
    } finally {
      await cleanup(request, email, asks)
    }
  })

  test("Tab from Answer walks every row's buttons and leaves the section, focus never on body", async ({ page, request }) => {
    test.setTimeout(90_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-run-tab-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      // An issue gives the page a link below the section (in Facts) for Tab to reach: past the
      // page's last link, Tab leaves for the browser's own controls.
      const runId = await addRun(request, {
        issue: uniqueIssue(),
        title: "Fix the sync",
        status: "done",
        startedMinutesAgo: 30,
        minutes: 20,
      })
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Ship ${tag}?`,
          options: [{ label: `Ship today`, detail: `` }, { label: `Wait`, detail: `` }],
          runId,
          minutesAgo: 10,
        }),
        await openAsk(request, {
          kind: `manual`,
          question: `Rotate the key ${tag}`,
          runId,
          minutesAgo: 9,
        }),
      )
      await signIn(page, email, password)
      await page.setViewportSize({ width: 1280, height: 2400 })
      const section = page.locator("[data-e2e=engine-run-needs-you]")
      await gotoApp(page, `/runs/${runId}`, section)
      await expect(section.locator("[data-e2e=engine-run-ask]")).toHaveCount(2)
      await page.locator("[data-e2e=engine-run-answer]").focus()
      // Each Tab's landing place: on body, inside the section, and its accessible text.
      const walk: { body: boolean; inside: boolean; text: string }[] = []
      for (let step = 0; step < 12; step++) {
        await page.keyboard.press(`Tab`)
        walk.push(
          await page.evaluate(() => {
            const at = document.activeElement
            return {
              body: at === null || at === document.body,
              inside: at?.closest(`[data-e2e=engine-run-needs-you]`) !== null,
              text: at?.textContent?.trim() ?? ``,
            }
          }),
        )
        if (walk.some((place) => place.inside) && !walk.at(-1)!.inside) break
      }
      expect(walk.filter((place) => place.body), JSON.stringify(walk)).toEqual([])
      const texts = walk.map((place) => place.text)
      const index = (text: string) => texts.findIndex((at) => at.startsWith(text))
      // The first option, then the rest of its row, then the next row, then the page below.
      expect(index(`Ship today`), JSON.stringify(walk)).toBeGreaterThanOrEqual(0)
      expect(index(`Wait`), JSON.stringify(walk)).toBeGreaterThan(index(`Ship today`))
      expect(index(`Mark done`), JSON.stringify(walk)).toBeGreaterThan(index(`Wait`))
      expect(walk.at(-1)!.inside, JSON.stringify(walk)).toBe(false)
    } finally {
      await cleanup(request, email, asks)
    }
  })

  test("answers on a first click of an option or Mark done, and never on 1 pressed outside the rows", async ({ page, request }) => {
    test.setTimeout(90_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-run-click-${tag}@example.com`
    const asks: string[] = []
    try {
      await signUpAdmin(request, email)
      const runId = await addRun(request, { status: "done", startedMinutesAgo: 30, minutes: 20 })
      asks.push(
        await openAsk(request, {
          kind: `decision`,
          question: `Ship ${tag}?`,
          options: [{ label: `Ship today`, detail: `` }, { label: `Wait`, detail: `` }],
          runId,
          minutesAgo: 10,
        }),
        await openAsk(request, {
          kind: `manual`,
          question: `Rotate the key ${tag}`,
          runId,
          minutesAgo: 9,
        }),
      )
      await signIn(page, email, password)
      await page.setViewportSize({ width: 1280, height: 2400 })
      const section = page.locator("[data-e2e=engine-run-needs-you]")
      const answered = section.locator("[data-e2e=engine-run-answered]")
      await gotoApp(page, `/runs/${runId}`, section)
      await expect(section.locator("[data-e2e=engine-run-ask]")).toHaveCount(2)
      // Focus on the header's Answer, outside the rows: 1 answers nothing, so the first click
      // below still finds the decision waiting and its answer reads "Wait", not "Ship today".
      await page.locator("[data-e2e=engine-run-answer]").focus()
      await page.keyboard.press(`1`)
      await section.getByRole(`button`, { name: /^Wait/ }).click()
      await expect(answered).toHaveCount(1)
      await expect(answered).toContainText(/Answered: Wait · /)
      await page.reload()
      await expect(section.locator("[data-e2e=engine-run-ask]")).toHaveCount(1)
      await section.getByRole(`button`, { name: /^Mark done/ }).click()
      await expect(answered).toHaveCount(2)
      await expect(section.locator("[data-e2e=engine-run-ask]")).toHaveCount(0)
    } finally {
      await cleanup(request, email, asks)
    }
  })

  test("shows no Needs you on a run that has none", async ({ page, request }) => {
    test.setTimeout(60_000)
    const email = `e2e-run-none-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpAdmin(request, email)
      const runId = await addRun(request, {
        issue: uniqueIssue(),
        title: "Fix the sync",
        status: "done",
        startedMinutesAgo: 30,
        minutes: 20,
      })
      await signIn(page, email, password)
      await gotoApp(page, `/runs/${runId}`, page.locator("[data-e2e=engine-run-status]"))
      await expect(page.locator("[data-e2e=engine-run-needs-you]")).toHaveCount(0)
      await expect(page.locator("[data-e2e=engine-run-answer]")).toHaveCount(0)
    } finally {
      await cleanup(request, email, [])
    }
  })

  test("] opens the next run and [ the previous one", async ({ page, request }) => {
    test.setTimeout(60_000)
    const email = `e2e-run-around-${uuidV7().slice(-8)}@example.com`
    // Weeks back, a minute apart, so no other spec's run starts between them.
    const at = 20_000 + Number.parseInt(uuidV7().slice(-6), 16) % 20_000
    try {
      await signUpAdmin(request, email)
      const older = await addRun(request, {
        issue: uniqueIssue(),
        title: "Older",
        status: "done",
        startedMinutesAgo: at + 2,
      })
      const middle = await addRun(request, {
        issue: uniqueIssue(),
        title: "Middle",
        status: "done",
        startedMinutesAgo: at + 1,
      })
      const newer = await addRun(request, {
        issue: uniqueIssue(),
        title: "Newer",
        status: "done",
        startedMinutesAgo: at,
      })
      await signIn(page, email, password)
      const title = page.locator("[data-e2e=engine-run-title]")
      await gotoApp(page, `/runs/${middle}`, title)
      await expect(title).toContainText(`Middle`)
      await page.locator("body").click({ position: { x: 1, y: 1 } })
      // A run's page binds its keys in an effect after paint, so a press right after the title
      // shows can land before them. Press again only while the address has not moved.
      const go = async (key: string, id: string, name: string) => {
        const url = `${appBase}/runs/${id}`
        await expect(async () => {
          if (page.url() !== url) await page.keyboard.press(key)
          await expect(page).toHaveURL(url, { timeout: 2_000 })
        }).toPass({ timeout: 15_000 })
        await expect(title).toContainText(name)
      }
      await go(`]`, newer, `Newer`)
      await go(`[`, middle, `Middle`)
      await go(`[`, older, `Older`)
    } finally {
      await cleanup(request, email, [])
    }
  })
})
