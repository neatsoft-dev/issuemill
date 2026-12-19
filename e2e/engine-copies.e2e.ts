import type { APIRequestContext, Page } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { callOperation, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"

/**
 * The engine's pages read from the device first (spy4x/ringmaster#449): after one visit online,
 * Now, Projects, Runs, Spend and Limits show what they showed last at once after a reload, with no
 * skeleton, while the server's answer is still on its way, and they show it again with no network.
 */

const appBase = "http://app.localhost"
const password = "Passw0rd!"

/** One page: what proves it shows data, its skeleton, and the line that says it is offline. */
interface EnginePage {
  path: string
  ready: string
  loading: string
  offline: string
}

/** Each page with a fixed address; the run's page joins them once the run exists. */
const PAGES: EnginePage[] = [
  {
    path: `/`,
    ready: `[data-e2e=now-first-line]`,
    loading: `[data-e2e=now-loading]`,
    offline: `[data-e2e=now-offline]`,
  },
  {
    path: `/projects`,
    ready: `[data-e2e=projects-row-link], [data-e2e=projects-empty]`,
    loading: `[data-e2e=projects-loading]`,
    offline: `[data-e2e=projects-offline]`,
  },
  {
    path: `/runs`,
    ready: `[data-e2e=runs-row-link]`,
    loading: `[data-e2e=runs-loading]`,
    offline: `[data-e2e=runs-offline]`,
  },
  {
    path: `/spend`,
    ready: `[data-e2e=spend-figures], [data-e2e=spend-empty], [data-e2e=spend-nothing]`,
    loading: `[data-e2e=spend-loading]`,
    offline: `[data-e2e=spend-offline]`,
  },
  {
    path: `/limits`,
    ready: `[data-e2e=limits-pause-status]`,
    loading: `[data-e2e=limits-loading]`,
    offline: `[data-e2e=limits-offline]`,
  },
]

/** The page of run `id`, which is still running. */
const runPage = (id: string): EnginePage => ({
  path: `/runs/${id}`,
  ready: `[data-e2e=engine-run-status]`,
  loading: `[data-e2e=engine-run-loading]`,
  offline: `[data-e2e=engine-run-offline]`,
})

/** All groups' verdict under its title, computed only over the server's answer. */
const VERDICT = `[data-e2e=all-groups-verdict]`

/** All groups and project `name`'s page, which say on a 502 that they show the device's copy. */
const copyPages = (name: string): EnginePage[] => [
  {
    path: `/limits/groups`,
    ready: `[data-e2e=all-groups-row]`,
    loading: `[data-e2e=limits-loading]`,
    offline: `[data-e2e=all-groups-offline]`,
  },
  {
    path: `/projects/${name}`,
    ready: `[data-e2e=project-lead-limit]`,
    loading: `[data-e2e=project-loading]`,
    offline: `[data-e2e=project-copy]`,
  },
]

/** The run page's live line, "Working now. New notes appear as they come in." */
const LIVE_LINE = `[data-e2e=engine-run-meaning]`

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

const status = (page: Page) => page.locator(`[data-e2e=shell-ws-status]`)

test.describe("the engine's pages on the device", () => {
  test("after a reload Now, Projects, Runs, Spend, Limits and a run's page show their last data before the server answers, and offline say it is a copy", async ({ page, request }) => {
    test.setTimeout(150_000)
    const email = `e2e-engine-copies-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpAdmin(request, email)
      const added = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${uuidV7().slice(-8)}`, activity: `e2e` },
      })
      expect(added.ok(), await added.text()).toBe(true)
      const pages = [...PAGES, runPage((await added.json() as { id: string }).id)]
      // A project on an account of the admin's group: a row on All groups, and a project page.
      const project = `e2e-${uuidV7().slice(-8)}`
      const account = `e2e-${uuidV7().slice(-8)}`
      const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
        data: { name: project, account, login: email },
      })
      expect(checkout.ok(), await checkout.text()).toBe(true)
      const copied = copyPages(project)
      await signIn(page, email, password)
      await expect(status(page)).toHaveText(`Online`)
      const registered = await callOperation(page, appBase, `engine.project.add`, {
        name: project,
        account,
      })
      expect(registered.status(), await registered.text()).toBe(200)
      // One visit online, under the service worker, so the device keeps each page's copy.
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready
      })
      for (const { path, ready, offline } of [...pages, ...copied]) {
        await gotoApp(page, path, page.locator(ready).first())
        await expect(page.locator(offline), `${path} is live online`).toHaveCount(0)
        if (path === `/limits/groups`) {
          await expect(page.locator(VERDICT), `the verdict over the server's answer`).toBeVisible()
        }
      }
      await gotoApp(page, pages.at(-1)!.path, page.locator(pages.at(-1)!.ready).first())
      await expect(page.locator(LIVE_LINE), `the run is live online`).toBeVisible()

      // Every engine read waits, so whatever a reload shows came from the device.
      let held = 0
      let release!: () => void
      const gate = new Promise<void>((resolve) => release = resolve)
      const hold = async (route: Parameters<Parameters<Page["route"]>[1]>[0]) => {
        if (route.request().method() !== `GET`) return await route.fallback()
        held++
        await gate
        await route.fallback()
      }
      await page.context().route(`**/api/engine/**`, hold)
      try {
        for (const { path, ready, loading } of pages) {
          await gotoApp(page, path, page.locator(ready).first())
          if (path === `/limits`) {
            // Only Pushes reads live status separately. Every cached section must be ready.
            await expect(page.locator(loading)).toHaveCount(1)
            await expect(page.locator(`[data-e2e=limits-pushes]`).locator(loading))
              .toHaveAccessibleName(`Loading pushes`)
          } else {
            await expect(page.locator(loading), path).toHaveCount(0)
          }
        }
        expect(held, `the reloads asked the server`).toBeGreaterThanOrEqual(pages.length)
      } finally {
        release()
        await page.context().unroute(`**/api/engine/**`, hold)
      }

      // Online, a proxy's 502 (as during a deploy) is a server that did not answer: Now, Projects,
      // Runs, the run's page, All groups and a project's page show their copy and say it is one,
      // and All groups draws no verdict from it (spy4x/ringmaster#530, #581, #791).
      const copies = [`/`, `/projects`]
      const badGateway = async (route: Parameters<Parameters<Page["route"]>[1]>[0]) => {
        if (route.request().method() !== `GET`) return await route.fallback()
        await route.fulfill({ status: 502, contentType: `text/html`, body: `Bad Gateway` })
      }
      await page.context().route(`**/api/engine/**`, badGateway)
      try {
        const shown = pages.filter((p) => copies.includes(p.path) || p.path.startsWith(`/runs`))
        for (const { path, ready, offline } of [...copied, ...shown]) {
          await gotoApp(page, path, page.locator(ready).first())
          await expect(status(page), path).toHaveText(`Online`)
          await expect(page.locator(offline), path).toBeVisible()
          await expect(page.locator(offline), path).toContainText(/^Not live: /)
          if (copied.some((copy) => copy.path === path)) {
            await expect(page.locator(offline), path).toContainText(/^Not live: showing .+ as of /)
          }
          if (path === `/limits/groups`) {
            await expect(page.locator(VERDICT), `no verdict over a copy`).toHaveCount(0)
          }
        }
        await expect(page.locator(LIVE_LINE), `a copy is not live`).toHaveCount(0)

        // Limits over its copy changes nothing: a change from old numbers could stop or overspend
        // runs, and its notice names no list (spy4x/ringmaster#836).
        await gotoApp(page, `/limits`, page.locator(`[data-e2e=limits-pause-status]`))
        await expect(status(page)).toHaveText(`Online`)
        await expect(page.locator(`[data-e2e=limits-copy]`))
          .toContainText(/^Not live: showing this page as of /)
        await expect(page.locator(`[data-e2e=limits-pause]`), `Pause…`).toBeDisabled()
        await expect(page.locator(`[data-e2e=limits-load-change]`), `Change…`).toBeDisabled()
        await expect(page.getByRole(`spinbutton`, { name: `Lead ceiling` }))
          .toHaveAttribute(`aria-disabled`, `true`)
      } finally {
        await page.context().unroute(`**/api/engine/**`, badGateway)
      }

      // Offline, each page loads from the service worker: this spec runs against the built SPA
      // (`OFFLINE_SPECS` in `infra/scripts/e2e-local-plan.ts`).
      await page.context().setOffline(true)
      for (const { path, ready, loading, offline } of pages) {
        await gotoApp(page, path, page.locator(ready).first())
        await expect(status(page), path).not.toHaveText(`Online`)
        await expect(page.locator(loading), path).toHaveCount(0)
        await expect(page.locator(offline), path).toBeVisible()
      }
      // The run's page is the last one open: offline it no longer says the run works now.
      await expect(page.locator(LIVE_LINE)).toHaveCount(0)
      await page.context().setOffline(false)
    } finally {
      await cleanup(request, email)
    }
  })
})
