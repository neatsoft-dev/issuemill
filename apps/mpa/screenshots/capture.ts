/**
 * Captures the product screenshots of the public website: Issuemill's panel on every screen a page
 * shows ({@link SHOT_SCREENS} in `shots.ts`), on a desktop, light and dark.
 *
 * `deno task screenshots` in `apps/mpa`; README.md beside this file says what it needs. It signs up
 * one operator on a running stack, stages the showcase (`e2e/fixtures/showcase.ts`) through the
 * development routes and the panel's own operations, photographs each screen, encodes the
 * pictures as WebP into `static/shots/`, and deletes the operator again whether or not the run
 * succeeded.
 */
import { type Browser, type BrowserContext, chromium, type Page, request } from "playwright"
import { gotoApp } from "../../../e2e/fixtures/app.ts"
import {
  cleanupShowcase,
  configureShowcase,
  showcaseProjects,
  showcaseSpend,
  signInOperator,
  stageShowcase,
} from "../../../e2e/fixtures/showcase.ts"
import { SHOT_DEVICES, SHOT_SCREENS, type ShotScreen, type ShotTheme } from "../shots.ts"

const APP = Deno.env.get(`E2E_APP_URL`) ?? `http://app.localhost`
const MPA = new URL(`..`, import.meta.url).pathname
const MASTERS = `${MPA}screenshots/.out/masters`
const SHOTS = `${MPA}static/shots`

type StorageState = Awaited<ReturnType<BrowserContext[`storageState`]>>

/** Where each screen opens and what shows once it is ready. */
const SCREENS: Record<ShotScreen, { path: string; ready: string }> = {
  now: { path: `/`, ready: `[data-e2e=now-needs-row]` },
}

/** Hidden caret, no transitions: added by the capturing browser, never by the site. */
const STEADY_CSS = `*, *::before, *::after { caret-color: transparent !important;
  transition: none !important; animation: none !important; }`

/** The most a file may weigh, in KB, by width (README.md). */
const BUDGET_KB: Record<number, number> = { 1440: 110, 960: 70, 720: 50 }

const failures: string[] = []

/** A desktop page in `theme`, signed in when `session` is given, its clock fixed at `now`. */
async function openPage(
  browser: Browser,
  theme: ShotTheme,
  now: Date,
  session?: StorageState,
): Promise<Page> {
  const { width, height } = SHOT_DEVICES.desktop
  const context = await browser.newContext({
    baseURL: APP,
    storageState: session,
    colorScheme: theme,
    reducedMotion: `reduce`,
    viewport: { width, height },
    deviceScaleFactor: 2,
    locale: `en-GB`,
    timezoneId: `Europe/London`,
  })
  // The decision dock starts collapsed, so it hides no screen; Now's own panel answers there.
  await context.addInitScript(() => localStorage.setItem(`ringmaster:decision-dock`, `closed`))
  const page = await context.newPage()
  await page.clock.setFixedTime(now)
  // Spend adds up imported sessions, which no development route writes: `showcaseSpend`.
  await page.route((url) => url.pathname === `/api/engine/spend`, (route) => {
    const url = new URL(route.request().url())
    const from = url.searchParams.get(`from`) ?? ``
    const to = url.searchParams.get(`to`) ?? ``
    return route.fulfill({ json: showcaseSpend(from, to, now) })
  })
  // Projects' queued issues and week of spend have no development route either.
  await page.route((url) => url.pathname === `/api/engine/projects`, async (route) => {
    const response = await route.fetch()
    return route.fulfill({ response, json: showcaseProjects(await response.json()) })
  })
  return page
}

/**
 * Signs the operator in once through the form, sets the engine up as the owner would, and keeps
 * the session for every screen. A cold dev server compiles the app on this first load, which on a
 * busy machine takes minutes, so it gets five.
 */
async function signInOnce(browser: Browser, now: Date): Promise<StorageState> {
  const page = await openPage(browser, `light`, now)
  try {
    page.setDefaultTimeout(300_000)
    await signInOperator(page)
    await configureShowcase(page, APP)
    return await page.context().storageState()
  } finally {
    await page.context().close()
  }
}

/** Waits until the page is still, then writes the master PNG. */
async function snap(page: Page, name: string): Promise<void> {
  await page.addStyleTag({ content: STEADY_CSS })
  await page.waitForLoadState(`networkidle`)
  await page.evaluate(() => document.fonts.ready)
  // A picture has no pointer: no hover colour.
  await page.mouse.move(SHOT_DEVICES.desktop.width - 2, SHOT_DEVICES.desktop.height - 2)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${MASTERS}/${name}.png`, animations: `disabled`, caret: `hide` })
}

/** Runs `shoot`, recording a failure instead of stopping, so one broken screen hides no other. */
async function attempt(name: string, shoot: () => Promise<void>): Promise<void> {
  try {
    await shoot()
    console.log(`captured ${name}`)
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.message.split(`\n`)[0] : error}`)
    console.error(`FAILED ${name}`, error)
  }
}

/** Runs a command and throws with its error output when it fails. */
async function exec(command: string, args: string[]): Promise<void> {
  const { code, stderr } = await new Deno.Command(command, { args, stdout: `null` }).output()
  if (code !== 0) throw new Error(`${command}: ${new TextDecoder().decode(stderr)}`)
}

/**
 * Encodes `name`'s master into every desktop width with `cwebp`. Quality starts at 82 and steps
 * down until the file fits its {@link BUDGET_KB}, never below 50.
 */
async function encode(name: string): Promise<void> {
  for (const width of SHOT_DEVICES.desktop.widths) {
    const target = `${SHOTS}/${name}-${width}.webp`
    const budget = BUDGET_KB[width] * 1024
    let quality = 82
    for (;;) {
      await exec(`cwebp`, [
        ...[`-quiet`, `-mt`, `-m`, `6`, `-q`, String(quality), `-resize`, String(width), `0`],
        ...[`${MASTERS}/${name}.png`, `-o`, target],
      ])
      if ((await Deno.stat(target)).size <= budget || quality <= 50) break
      quality -= 4
    }
    const size = (await Deno.stat(target)).size
    if (size > budget) failures.push(`${target} is over its budget at quality ${quality}`)
    console.log(`  ${target.slice(SHOTS.length + 1)} ${Math.round(size / 1024)} KB q${quality}`)
  }
}

/** Photographs one screen on the desktop in one theme, then encodes it. */
async function shoot(
  browser: Browser,
  screen: ShotScreen,
  theme: ShotTheme,
  now: Date,
  session: StorageState,
): Promise<void> {
  const name = `${screen}-desktop-${theme}`
  await attempt(name, async () => {
    const page = await openPage(browser, theme, now, session)
    try {
      const { path, ready } = SCREENS[screen]
      await gotoApp(page, path, page.locator(ready).first())
      await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
      await snap(page, name)
      await encode(name)
    } finally {
      await page.context().close()
    }
  })
}

async function main(): Promise<void> {
  for (const dir of [MASTERS, SHOTS]) await Deno.mkdir(dir, { recursive: true })
  const api = await request.newContext({ baseURL: APP })
  const browser = await chromium.launch()
  const cleanup = () => cleanupShowcase(api, APP)
  try {
    await cleanup()
    try {
      const now = new Date()
      await stageShowcase(api, APP, now)
      const session = await signInOnce(browser, now)
      for (const theme of [`light`, `dark`] as const) {
        for (const screen of SHOT_SCREENS) await shoot(browser, screen, theme, now, session)
      }
    } finally {
      await cleanup()
    }
  } finally {
    await browser.close()
    await api.dispose()
  }
  if (failures.length) {
    console.error(`\n${failures.length} failed:\n${failures.join(`\n`)}`)
    Deno.exit(1)
  }
  console.log(`Done: ${SHOTS}`)
}

if (import.meta.main) await main()
