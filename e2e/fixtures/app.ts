import type { APIResponse, ConsoleMessage, Locator, Page, Request } from "@playwright/test"
import process from "node:process"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"

/**
 * Sends the operation `name` with `data` as the person signed in on `page`, the way the SPA does
 * without a socket: `POST <appBase>/api/call/<name>` from the app's own origin, naming the person
 * and carrying a fresh idempotency key.
 */
export async function callOperation(
  page: Page,
  appBase: string,
  name: string,
  data: unknown,
): Promise<APIResponse> {
  const me = await page.request.get(`${appBase}/api/auth/me`)
  if (!me.ok()) throw new Error(`no signed-in person to call ${name} as: ${await me.text()}`)
  const { id } = await me.json() as { id: number }
  return await page.request.post(`${appBase}/api/call/${name}`, {
    headers: {
      origin: appBase,
      "sec-fetch-site": "same-origin",
      "x-realtime-user": String(id),
      "idempotency-key": uuidV7(),
    },
    data,
  })
}

/**
 * What Chromium reports for a request that was in flight when the host's network interfaces
 * changed. On a developer machine, any container that starts or stops (a veth link coming up)
 * triggers it, and the browser closes every open connection, including the ones carrying the
 * module scripts of a page that is loading. The app is not at fault, and no browser switch turns
 * the notification off, so a navigation that fails this way is made again.
 */
const NETWORK_CHANGED = "net::ERR_NETWORK_CHANGED"
const ATTEMPTS = 3
/** The requests without which the app cannot boot: its page and its module scripts. */
const BOOT_TYPES = new Set([`document`, `script`])
const MAX_LOGGED = 30

/**
 * Opens `path` through the app's router, without a page load, as a link would: Issuemill's rail
 * no longer links to Seed's pages (groups, notes), which still work and keep their live socket.
 */
export async function goInApp(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    history.pushState(null, "", to)
    dispatchEvent(new PopStateEvent("popstate"))
  }, path)
}

/**
 * Opens `url` and waits for `ready`, which proves the app booted. Only when a request to the
 * app's own origin failed with the network-change error during the attempt is the page loaded
 * again, up to three times. When the cut request was a script or the page itself, the app cannot
 * boot, so that load is made again at once instead of after `ready`'s whole timeout, which on a
 * busy machine would eat most of a test's own. Any other failure, or the same failure on the last
 * attempt, throws at once, with the uncaught errors of the page, the failed requests, the requests
 * still pending and the console of the last attempt added to the message, so a red run explains
 * itself without a trace. An uncaught error can leave a page blank with every request answered.
 *
 * `open` makes the first load and defaults to `page.goto(url)`. Where the app loads `url` itself
 * after a click, the click is passed instead (see `submitAuthForm`); every later attempt is
 * `page.goto(url)`.
 */
export async function gotoApp(
  page: Page,
  url: string,
  ready: Locator,
  open: () => Promise<unknown> = () => page.goto(url),
): Promise<void> {
  let networkChanged = false
  let cutOff = () => {}
  let appOrigin = ""
  let failed: string[] = []
  // Each request that has neither finished nor failed, with the time it started.
  let pending = new Map<Request, number>()
  let consoleLines: string[] = []
  let pageErrors: string[] = []
  const onRequest = (request: Request) => {
    if (!appOrigin && request.isNavigationRequest()) appOrigin = new URL(request.url()).origin
    pending.set(request, Date.now())
  }
  const onFinished = (request: Request) => pending.delete(request)
  const onFailed = (request: Request) => {
    pending.delete(request)
    const errorText = request.failure()?.errorText
    failed.push(`${request.url()} ${errorText}`)
    if (errorText === NETWORK_CHANGED && new URL(request.url()).origin === appOrigin) {
      networkChanged = true
      if (BOOT_TYPES.has(request.resourceType())) cutOff()
    }
  }
  // The service worker's own fetches reach only the context's listeners. When the worker answered a
  // module request with a fetch that failed, the page sees `net::ERR_FAILED`; this line has the
  // real error.
  const onWorkerFailed = (request: Request) => {
    if (!request.serviceWorker()) return
    failed.push(`${request.url()} ${request.failure()?.errorText} (fetched by the service worker)`)
  }
  const onConsole = (message: ConsoleMessage) => {
    consoleLines.push(`${message.type()}: ${message.text()}`)
  }
  // The stack names the module; an error thrown without one has only its message.
  const onPageError = (error: Error) => pageErrors.push(error.stack || error.message)
  page.on("request", onRequest)
  page.on("requestfinished", onFinished)
  page.on("requestfailed", onFailed)
  page.context().on("requestfailed", onWorkerFailed)
  page.on("console", onConsole)
  page.on("pageerror", onPageError)
  try {
    for (let attempt = 1;; attempt++) {
      networkChanged = false
      failed = []
      pending = new Map()
      consoleLines = []
      pageErrors = []
      const cut = new Promise<true>((resolve) => cutOff = () => resolve(true))
      try {
        await (attempt === 1 ? open() : page.goto(url))
        const booted = ready.waitFor()
        // Settles unseen when the page loads again first.
        booted.catch(() => {})
        // The last attempt waits `ready` out, so a cut the app survives still passes there.
        if (
          attempt < ATTEMPTS && await Promise.race([booted.then(() => false), cut]) &&
          !await ready.isVisible()
        ) continue
        await booted
        return
      } catch (error) {
        if (!networkChanged || attempt === ATTEMPTS) {
          if (error instanceof Error) {
            error.message += `\nAttempt ${attempt} of ${url}.` +
              `\nUncaught page errors (${pageErrors.length}):\n` +
              pageErrors.slice(0, MAX_LOGGED).join("\n") +
              `\nFailed requests (${failed.length}):\n${failed.slice(0, MAX_LOGGED).join("\n")}` +
              `\nPending requests (${pending.size}):\n` +
              [...pending].slice(0, MAX_LOGGED)
                .map(([request, start]) => `${request.url()} for ${Date.now() - start} ms`)
                .join("\n") +
              `\nConsole (${consoleLines.length}):\n${consoleLines.slice(0, MAX_LOGGED).join("\n")}`
          }
          throw error
        }
      }
    }
  } finally {
    page.off("request", onRequest)
    page.off("requestfinished", onFinished)
    page.off("requestfailed", onFailed)
    page.context().off("requestfailed", onWorkerFailed)
    page.off("console", onConsole)
    page.off("pageerror", onPageError)
  }
}

/**
 * Submits the auth form, after which the app loads `url` itself, and waits for `ready` there. A
 * load that a network change broke is made again, as in `gotoApp`.
 */
export async function submitAuthForm(page: Page, url: string, ready: Locator): Promise<void> {
  await gotoApp(page, url, ready, async () => {
    await page.locator("[data-e2e=auth-form-submit]").click()
    await page.waitForURL(url)
  })
}

/**
 * Waits until sign-in or sign-up has landed: on Now (`/`) for the operator, once its title shows,
 * or for anyone else where Seed's home sends them on: the notes list (the overview with the notes
 * off, `spaNotesOff`), or the group's Billing tab when the catalog's free plan allows nothing.
 * Everyone passes through `/` first, so the address alone cannot tell an operator's landing from
 * the step before another person's.
 */
export async function waitForLanding(page: Page): Promise<void> {
  await page.waitForFunction(
    (home) =>
      location.pathname === home ||
      /^\/groups\/[0-9a-f-]{36}\/billing$/.test(location.pathname) ||
      (location.pathname === `/` &&
        document.querySelector(`[data-e2e=now-title]`) !== null),
    signedInHome(),
  )
}

/**
 * Whether the API of this stack runs with the notes off: `NOTES=false`, which `deno task e2e:local`
 * passes on to it and to Playwright, read as the API reads it (`readNotesSetup`).
 */
export function apiNotesOff(): boolean {
  return process.env.NOTES?.trim() === `false`
}

/**
 * Whether the SPA of this stack runs with the notes off: `SPA_NOTES` `false` or `0`, which
 * `deno task e2e:local` writes into the SPA's `/config.json`, read as the SPA reads it
 * (`apps/spa/src/runtime-config.ts`).
 */
export function spaNotesOff(): boolean {
  return [`false`, `0`].includes(process.env.SPA_NOTES?.toLowerCase() ?? ``)
}

/** The page a signed-in person's home is: the notes, or the overview with the notes off. */
export function signedInHome(): string {
  return spaNotesOff() ? `/overview` : `/notes`
}

/**
 * Signs `email` in through the form and waits until the app has booted where sign-in lands. A load
 * that a network change broke is made again at `/`, the home, which lands everyone where the form
 * would have: the operator on Now, anyone else where Seed's home sends them.
 */
export async function signIn(page: Page, email: string, password: string): Promise<void> {
  await gotoApp(page, "/sign-in", page.locator("[data-e2e=auth-form-login]"))
  await page.locator("[data-e2e=auth-form-login]").fill(email)
  await page.locator("[data-e2e=auth-form-password]").fill(password)
  await gotoApp(page, "/", page.locator("[data-e2e=shell-ws-status]"), async () => {
    await page.locator("[data-e2e=auth-form-submit]").click()
    await waitForLanding(page)
  })
}

/**
 * Opens the profile the way a person does on a wide window: the name and portrait at the top of
 * the sidebar's account menu, which go through the app's router, then the section `section` from
 * the profile's list when one is named. Waits for the page's heading, then the section's.
 */
export async function openProfile(page: Page, section?: string): Promise<void> {
  await page.locator("[data-e2e=account-menu-button]").click()
  await page.locator("[data-e2e=account-menu-header]").click()
  await page.getByRole("heading", { level: 1, name: "Profile" }).waitFor()
  if (!section) return
  await page.locator(`[data-e2e=settings-nav-${section}]`).click()
  await page.waitForURL(`/profile/${section}`)
  await page.locator("[data-e2e=settings-heading]").waitFor()
}

/**
 * Presses Tab, then Shift+Tab, `presses` times each in the open dialog `dialog` matches, and fails
 * on the first press that puts focus on an element of the page behind it: a modal dialog keeps the
 * keyboard inside until it closes. Past its last control Chromium hands focus to the browser's own
 * toolbar, which leaves `document.activeElement` on `<body>`; the next press comes back into the
 * dialog, so `<body>` counts as staying, and at least one press must land inside.
 */
export async function expectTabStaysIn(page: Page, dialog: string, presses = 12): Promise<void> {
  let landedInside = 0
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let press = 1; press <= presses; press++) {
      await page.keyboard.press(key)
      const where = await page.evaluate((selector) => {
        const active = document.activeElement
        if (active?.closest(selector)) return `inside`
        if (!active || active === document.body) return `browser`
        return `${active.tagName.toLowerCase()} ${active.getAttribute("data-e2e") ?? ""}`.trim()
      }, dialog)
      if (where === `inside`) landedInside++
      else if (where !== `browser`) throw new Error(`${key} press ${press} reached ${where}`)
    }
  }
  if (landedInside === 0) throw new Error(`no Tab press reached ${dialog}`)
}
