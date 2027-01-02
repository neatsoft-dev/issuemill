import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { callOperation, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"
import type { EngineRunList, RunListRow } from "../libs/domain/engine/overview.ts"
import { RunMode } from "../libs/domain/engine/run-mode.ts"

/**
 * Runs (`/runs`, spy4x/ringmaster#196): the search and the filters live in the address, so a
 * reload shows the same rows; the page passes axe-core and fits a phone without scrolling
 * sideways; and the keyboard alone searches, clears, moves through the rows and opens one.
 */

const appBase = "http://app.localhost"
const password = "Passw0rd!"
const OPERATOR = 2

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/**
 * Signs `page` in as a new operator, who sees only the runs of their own groups: signs up `email`
 * as an administrator, adds `projects` on an account of that person's group, which only an
 * administrator may do, then makes them the operator.
 */
async function signInOperator(
  page: Page,
  request: APIRequestContext,
  email: string,
  projects: string[],
): Promise<void> {
  await signUpAdmin(request, email)
  const account = `e2e-${uuidV7().slice(-8)}`
  for (const name of projects) {
    const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
      data: { name, account, login: email },
    })
    expect(checkout.ok(), await checkout.text()).toBe(true)
  }
  await signIn(page, email, password)
  for (const name of projects) {
    const added = await callOperation(page, appBase, "engine.project.add", { name, account })
    expect(added.ok(), await added.text()).toBe(true)
  }
  const demoted = await request.post(`${appBase}/api/test/set-role`, {
    data: { login: email, role: OPERATOR },
  })
  expect(demoted.ok(), await demoted.text()).toBe(true)
  const me = await page.request.get(`${appBase}/api/auth/me`)
  expect(await me.json(), "the signed-in person's role").toMatchObject({ role: OPERATOR })
}

/** Adds one run through the test route and answers its id. */
async function addRun(request: APIRequestContext, data: Record<string, unknown>): Promise<string> {
  const added = await request.post(`${appBase}/api/test/engine-run`, {
    data: { name: `e2e-${uuidV7().slice(-8)}`, ...data },
  })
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

/** Presses a key on the page itself, with nothing focused, as a person who clicked the page. */
async function press(page: Page, key: string): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press(key)
}

test.describe("Runs", () => {
  test("keeps its filters through a reload, passes axe-core, fits a phone and works by keyboard", async ({ page, request }) => {
    // Two widths through axe-core on the dev server, a reload and the keyboard outgrow 30 s.
    test.setTimeout(90_000)
    const email = `e2e-runs-${uuidV7().slice(-8)}@example.com`
    // One word no other run's title holds, so the search finds this test's runs only.
    const word = `Runsprobe${uuidV7().slice(-8).replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`
    const number = () => 1 + Math.floor(Math.random() * 999_999)
    const long = `a-project-with-a-long-name-${uuidV7().slice(-8)}`
    const short = `seed-${uuidV7().slice(-8)}`
    try {
      await signInOperator(page, request, email, [long, short])
      // A long status and cost beside the long name: the widest row the table has to fit.
      const limited = await addRun(request, {
        project: long,
        issue: `acme/${long}#${number()}`,
        title: `${word} limited run with a long title that wraps on a phone`,
        status: "limited",
        startedMinutesAgo: 90,
        minutes: 72,
        costMicros: 12_500_000,
      })
      await addRun(request, {
        project: short,
        issue: `acme/${short}#${number()}`,
        title: `${word} merged run`,
        status: "done",
        startedMinutesAgo: 60,
        minutes: 20,
      })
      const running = await addRun(request, {
        project: short,
        issue: `acme/${short}#${number()}`,
        title: `${word} running run`,
        activity: "Working.",
        startedMinutesAgo: 240,
      })

      await expect(page).toHaveURL(`/`)
      const rows = page.locator("[data-e2e=runs-row]")
      const search = page.locator("[data-e2e=runs-filters] [data-e2e=filter-search]")

      // The address carries the search and the status filter; a reload keeps both.
      await gotoApp(page, `/runs?q=${word}&status=limited`, rows.first())
      await expect(page.locator("[data-e2e=page-title]")).toHaveText("Runs")
      await expect(rows).toHaveCount(1)
      await expect(rows.first().locator(`a[href="/runs/${limited}"]`)).toBeVisible()
      await page.reload()
      await expect(rows).toHaveCount(1)
      await expect(search).toHaveValue(word)
      await expect(page).toHaveURL(new RegExp(`[?&]status=limited`))

      // Tall enough that nothing sits under the phone's fixed tab bar (axe-core's target-size).
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 2400 })
        // The desktop pass is in French, whose status is the longest of all the app's languages.
        if (width === 1440) await page.evaluate(() => localStorage.setItem("language", "fr"))
        await gotoApp(page, `/runs?q=${word}`, rows.first())
        await expect(rows).toHaveCount(3)
        await expect(rows.filter({ hasText: long })).toContainText(
          width === 1440 ? "Limite d’utilisation atteinte" : "At usage limit",
        )
        expect(await violationsInMain(page), `/runs at ${width} px`).toEqual([])
        // Neither the page nor a box inside it, such as the table's own scroller, scrolls sideways.
        const fits = await page.evaluate(() =>
          document.documentElement.scrollWidth <= globalThis.innerWidth &&
          [...document.querySelectorAll("main *")].every((el) =>
            el.scrollWidth <= el.clientWidth + 1 ||
            !/auto|scroll/.test(getComputedStyle(el).overflowX)
          )
        )
        expect(fits, `/runs scrolls sideways at ${width} px`).toBe(true)
        if (width === 390) {
          // A phone row is two lines: the title, then the rest on one line, however long the
          // project's name.
          const metaLines = await page.locator("[data-e2e=runs-row-meta]").evaluateAll((els) =>
            els.map((el) => Math.round(el.getBoundingClientRect().height / 24))
          )
          expect(metaLines, `rows' second lines at 390 px`).toEqual([1, 1, 1])
        } else {
          // A cut name is still readable: the pointer reaches its tooltip above the row's link.
          const name = await rows.filter({ has: page.locator(`a[href="/runs/${limited}"]`) })
            .locator("td").nth(1).locator("bdi").evaluate((el) => {
              const box = el.getBoundingClientRect()
              const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
              return { title: el.getAttribute("title"), reached: at === el }
            })
          expect(name, `the long project name's tooltip`).toEqual({ title: long, reached: true })
        }
      }

      // The keyboard alone: x clears, f focuses the search, j highlights the pinned running run,
      // and Enter opens it inside the app.
      await press(page, "x")
      await expect(page).toHaveURL(`/runs`)
      await expect(search).toHaveValue("")
      await press(page, "f")
      await expect(search).toBeFocused()
      await page.keyboard.type(word)
      await expect(rows).toHaveCount(3)
      await press(page, "j")
      await expect(rows.first()).toHaveAttribute("aria-current", "true")
      await page.keyboard.press("Enter")
      await expect(page).toHaveURL(`/runs/${running}`)
    } finally {
      await cleanup(request, email)
    }
  })

  test("loads fifty runs, then the next page on Show more", async ({ page, request }) => {
    test.setTimeout(60_000)
    const email = `e2e-runs-more-${uuidV7().slice(-8)}@example.com`
    const word = `Morerunsprobe${uuidV7().slice(-8).replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`
    const base = 1 + Math.floor(Math.random() * 999_000)
    const project = `seed-${uuidV7().slice(-8)}`
    try {
      await signInOperator(page, request, email, [project])
      // 51 runs, one past a page; the oldest is the one the second page brings.
      const ids = await Promise.all(
        Array.from({ length: 51 }, (_, i) =>
          addRun(request, {
            project,
            issue: `acme/${project}#${base + i}`,
            title: `${word} run ${i}`,
            status: "done",
            startedMinutesAgo: 10 + i,
            minutes: 1,
          })),
      )
      // The newest run, which the search leaves out.
      await addRun(request, { project })
      await expect(page).toHaveURL(`/`)
      const rows = page.locator("[data-e2e=runs-row]")
      const more = page.locator("[data-e2e=runs-more]")

      const asked: (string | null)[] = []
      page.on("request", (sent) => {
        const url = new URL(sent.url())
        if (url.pathname === `/api/engine/runs`) asked.push(url.searchParams.get("q"))
      })
      // An old link with a page number still opens, at the first page.
      await gotoApp(page, `/runs?q=${word}&page=3`, rows.first())
      // The table counts its header's row, and every loaded run whether mounted or not.
      const table = page.locator("main table")
      await expect(table).toHaveAttribute("aria-rowcount", "51")
      await expect(page.locator(`a[href="/runs/${ids[50]}"]`)).toHaveCount(0)
      await expect(more).toHaveText("Show more")

      // Pressed without scrolling to it: coming into view loads the next page too, and removes it.
      await more.dispatchEvent("click")
      await expect(table).toHaveAttribute("aria-rowcount", "52")
      await expect(page.locator(`a[href="/runs/${ids[50]}"]`)).toBeVisible()
      await expect(more).toHaveCount(0)
      // No read since opening the link went without its search.
      expect(asked).toEqual(asked.map(() => word))
      expect(asked.length).toBeGreaterThan(0)
    } finally {
      await cleanup(request, email)
    }
  })

  test("keeps 1,000 loaded runs light: only rows near the viewport are in the page", async ({ page, request }) => {
    // Twenty pages at each of two widths, and axe-core on each.
    test.setTimeout(120_000)
    const email = `e2e-runs-window-${uuidV7().slice(-8)}@example.com`
    const all = syntheticRuns(1000)
    await page.route(
      (url) => url.pathname === "/api/engine/runs",
      (route) => {
        const params = new URL(route.request().url()).searchParams
        const from = Number(params.get("cursor") ?? 0)
        const to = from + Number(params.get("limit"))
        const answer: EngineRunList = {
          runs: all.slice(from, to),
          next: to < all.length ? String(to) : null,
          total: all.length,
          counts: { status: {}, project: {}, kind: {} },
          choices: { status: [], project: [], kind: [] },
        }
        return route.fulfill({ json: answer })
      },
    )
    try {
      await signUpAdmin(request, email)
      await signIn(page, email, password)
      const table = page.locator("main table")
      const rows = page.locator("[data-e2e=runs-row]")
      const more = page.locator("[data-e2e=runs-more]")
      const link = (i: number) => page.locator(`a[href="/runs/${all[i].id}"]`)

      for (const [width, height] of [[390, 844], [1440, 900]]) {
        await page.setViewportSize({ width, height })
        await gotoApp(page, `/runs`, rows.first())
        await expect(table).toHaveAttribute("aria-rowcount", "51")
        // No row is shorter than 40 px: a screenful of them, and 80% of one more on each side.
        const bound = Math.ceil(2.6 * height / 40)
        const mounted = async (where: string) => {
          const count = await rows.count()
          console.log(`runs mounted at ${width} px, ${where}: ${count}, bound ${bound}`)
          expect(count, `${where} at ${width} px`).toBeLessThan(bound)
        }
        await more.dispatchEvent("click")
        await expect(link(50)).toBeFocused()

        // Coming into view reads each next page, until the last one removes the button.
        await expect(async () => {
          await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
          await expect(link(999)).toBeInViewport({ timeout: 200 })
        }).toPass({ timeout: 45_000, intervals: [50] })
        await expect(more).toHaveCount(0)
        await expect(table).toHaveAttribute("aria-rowcount", "1001")
        await mounted("end")

        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight / 2))
        await expect(link(0)).toHaveCount(0)
        await expect(link(999)).toHaveCount(0)
        await expect(rows.first()).toBeAttached()
        await mounted("middle")
        if (width === 1440) {
          // The status, start, duration and cost each fit one line, beside a title that wraps.
          const wrapped = await rows.locator("td:nth-child(n+3) > span").evaluateAll((els) =>
            els.filter((el) => el.getBoundingClientRect().height > 30).map((el) => el.textContent)
          )
          expect(wrapped, "cells on more than one line").toEqual([])
        }
        expect(await violationsInMain(page), `/runs at ${width} px`).toEqual([])
        const sideways = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
        expect(sideways, `/runs scrolls sideways at ${width} px`).toBeLessThanOrEqual(0)

        await page.evaluate(() => scrollTo(0, 0))
        await expect(link(0)).toBeInViewport()
        await expect(link(999)).toHaveCount(0)
        await mounted("top")
      }
    } finally {
      await cleanup(request, email)
    }
  })
})

/** `count` finished runs, newest first; some titles wrap, and some rows carry a second line. */
function syntheticRuns(count: number): RunListRow[] {
  const long = "Keep the list, its filters and its keyboard cursor in step while pages arrive, " +
    "even when the title runs well past one line on a wide screen"
  return Array.from({ length: count }, (_, i) => {
    const failedJob = i % 7 === 3
    const startedAt = new Date(Date.now() - (i + 1) * 3_600_000)
    return {
      id: uuidV7(),
      name: failedJob ? `weekly-content-${i}` : `run-${i}`,
      mode: RunMode.Write,
      issue: failedJob ? null : `acme/shop#${count - i}`,
      title: failedJob ? null : i % 5 === 0 ? long : `Run number ${i}`,
      project: "shop",
      status: failedJob ? "failed" : "done",
      startedAt: startedAt.toISOString(),
      endedAt: new Date(startedAt.getTime() + 600_000).toISOString(),
      costMicros: 1_500_000,
    }
  })
}
