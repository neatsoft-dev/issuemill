/**
 * Captures the product screenshots of the public website: the operator's dashboard, one project's
 * page and one run's page, each in light and dark.
 *
 * `deno task screenshots` in `apps/mpa`; README.md beside this file says what it needs. It signs up
 * one operator on a running stack, adds lead runs of five public projects through the development
 * routes, photographs each screen, encodes the pictures as WebP into `static/shots/`, and deletes
 * the operator again whether or not the run succeeded.
 */
import { type Browser, type BrowserContext, chromium, type Page, request } from "playwright"
import { gotoApp } from "../../../e2e/fixtures/app.ts"
import {
  cleanupShowcase,
  REPORTED_ISSUE,
  signInOperator,
  stageShowcase,
} from "../../../e2e/fixtures/showcase.ts"

const APP = Deno.env.get("E2E_APP_URL") ?? `http://app.localhost`
const MPA = new URL(`..`, import.meta.url).pathname
const MASTERS = `${MPA}screenshots/.out/masters`
const SHOTS = `${MPA}static/shots`

type StorageState = Awaited<ReturnType<BrowserContext[`storageState`]>>

/**
 * The screens, each opened at `path`, scrolled so `top` sits at the top when given, and
 * photographed once `ready` shows. The dashboard and the project start at their first card that
 * this data fills: the ones above need the mirror's sessions and GitHub checks.
 */
const SCREENS = [
  {
    name: `dashboard`,
    path: () => `/dashboard`,
    ready: `[data-e2e=engine-outcomes]`,
    top: `[data-e2e=engine-today]`,
  },
  {
    name: `project`,
    path: () => `/dashboard/projects/financy`,
    ready: `[data-e2e=engine-run]`,
    top: `[data-e2e=engine-kpis]`,
  },
  { name: `run`, path: (runId: string) => `/runs/${runId}`, ready: `[data-e2e=engine-run-status]` },
] as const

/** The widths every screen is delivered at; 1280 is the 1280×800 viewport at device scale 2. */
const WIDTHS = [1280, 800, 640]

/** Hidden caret, no transitions: added by the capturing browser, never by the site. */
const STEADY_CSS = `*, *::before, *::after { caret-color: transparent !important;
  transition: none !important; animation: none !important; }`

const failures: string[] = []

/** A page in `theme`, signed in when `session` is given, its clock fixed at `now`. */
async function openPage(
  browser: Browser,
  theme: `light` | `dark`,
  now: Date,
  session?: StorageState,
): Promise<Page> {
  const context = await browser.newContext({
    baseURL: APP,
    storageState: session,
    colorScheme: theme,
    reducedMotion: `reduce`,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    locale: `en-GB`,
    timezoneId: `Europe/London`,
  })
  const page = await context.newPage()
  await page.clock.setFixedTime(now)
  return page
}

/**
 * Signs the operator in once through the form and keeps the session for every screen. A cold dev
 * server compiles the app on this first load, so it gets two minutes.
 */
async function signInOnce(browser: Browser, now: Date): Promise<StorageState> {
  const page = await openPage(browser, `light`, now)
  try {
    page.setDefaultTimeout(120_000)
    await signInOperator(page)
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
  // A picture has no keyboard user nor a pointer: no focus ring, no hover colour.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.mouse.move(1278, 400)
  await page.waitForTimeout(300)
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
 * Encodes `name`'s master into every width with `cwebp`. Quality starts at 80 and steps down
 * until the file fits its budget: the dashboard hero 90 KB at 1280, every other file 70 KB.
 */
async function encode(name: string): Promise<void> {
  const [screen] = name.split(`-`)
  for (const width of WIDTHS) {
    const target = `${SHOTS}/${name}-${width}.webp`
    const budget = (screen === `dashboard` && width === 1280 ? 90 : 70) * 1024
    let quality = 80
    for (;;) {
      await exec(`cwebp`, [
        ...[`-quiet`, `-mt`, `-m`, `6`, `-q`, String(quality), `-resize`, String(width), `0`],
        ...[`${MASTERS}/${name}.png`, `-o`, target],
      ])
      if ((await Deno.stat(target)).size <= budget || quality <= 50) break
      quality -= 5
    }
    if ((await Deno.stat(target)).size > budget) {
      failures.push(`${target} is over its budget at quality ${quality}`)
    }
  }
}

/** The total size of `static/shots`, which stays under 2.5 MB. */
async function folderSize(): Promise<number> {
  let total = 0
  for await (const entry of Deno.readDir(SHOTS)) {
    total += (await Deno.stat(`${SHOTS}/${entry.name}`)).size
  }
  return total
}

async function main(): Promise<void> {
  for (const dir of [MASTERS, SHOTS]) await Deno.mkdir(dir, { recursive: true })
  const api = await request.newContext({ baseURL: APP })
  const browser = await chromium.launch()
  const cleanup = () => cleanupShowcase(api, APP)
  try {
    await cleanup()
    try {
      const runId = (await stageShowcase(api, APP)).get(REPORTED_ISSUE)!
      const now = new Date()
      const session = await signInOnce(browser, now)
      for (const theme of [`light`, `dark`] as const) {
        for (const screen of SCREENS) {
          const name = `${screen.name}-${theme}`
          await attempt(name, async () => {
            const page = await openPage(browser, theme, now, session)
            try {
              await gotoApp(page, screen.path(runId), page.locator(screen.ready).first())
              if (`top` in screen) {
                // 20 px of the canvas above the card: less than the gap to the card before it.
                await page.locator(screen.top).evaluate((card) =>
                  scrollTo({ top: card.getBoundingClientRect().top + scrollY - 20 })
                )
              }
              await snap(page, name)
              await encode(name)
            } finally {
              await page.context().close()
            }
          })
        }
      }
    } finally {
      await cleanup()
    }
  } finally {
    await browser.close()
    await api.dispose()
  }
  const size = await folderSize()
  if (size >= 2.5 * 1024 * 1024) failures.push(`${SHOTS} holds ${size} bytes, over 2.5 MB`)
  if (failures.length) {
    console.error(`\n${failures.length} failed:\n${failures.join(`\n`)}`)
    Deno.exit(1)
  }
  console.log(`Done: ${SHOTS}`)
}

if (import.meta.main) await main()
