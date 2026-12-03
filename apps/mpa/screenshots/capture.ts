/**
 * Captures the product screenshots of the public website: Ringmaster's panel on every screen the
 * pages talk about ({@link SHOT_SCREENS} in `shots.ts`), on a desktop and a phone, light and dark.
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
  PARKED_ANSWER,
  PARKED_QUESTION,
  REPORTED_ISSUE,
  showcaseProjects,
  showcaseSpend,
  signInOperator,
  stageShowcase,
} from "../../../e2e/fixtures/showcase.ts"
import { SHOT_DEVICES, type ShotDevice, type ShotScreen, type ShotTheme } from "../shots.ts"

const APP = Deno.env.get(`E2E_APP_URL`) ?? `http://app.localhost`
const MPA = new URL(`..`, import.meta.url).pathname
const MASTERS = `${MPA}screenshots/.out/masters`
const SHOTS = `${MPA}static/shots`
/** `deno task screenshots now limits` captures only those screens. */
const ONLY = new Set(Deno.args)

type StorageState = Awaited<ReturnType<BrowserContext[`storageState`]>>

/** Where a screen opens and what shows once it is ready, from the staged ids. */
interface ScreenPlan {
  screen: ShotScreen
  path: (ids: Map<string, string>) => string
  ready: string
  /** Scrolled to 16 px below the top of the page when given, to frame what the text is about. */
  top?: string
  /** What the picture needs after the screen is ready, such as an open panel. */
  stage?: (page: Page) => Promise<void>
}

/** Opens the parked run's question in Now's answer panel and types the answer, unsent. */
async function answerParked(page: Page): Promise<void> {
  const row = page.locator(`[data-e2e=now-needs-row]`).filter({ hasText: PARKED_QUESTION })
  await row.getByRole(`link`).or(row.getByRole(`button`)).first().click()
  const panel = page.locator(`[data-e2e=now-answer-panel]`)
  await panel.getByRole(`heading`, { level: 2, name: PARKED_QUESTION }).waitFor()
  await panel.getByLabel(`Your answer`).fill(PARKED_ANSWER)
}

/**
 * The month Spend shows: the last one in the first half of a month, whose chart then has a full
 * month of days, and this one after that.
 */
function spendMonth(now: Date): string {
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  if (now.getUTCDate() < 15) month.setUTCMonth(month.getUTCMonth() - 1)
  return month.toISOString().slice(0, 7)
}

const SCREENS: ScreenPlan[] = [
  { screen: `now`, path: () => `/`, ready: `[data-e2e=now-needs-row]` },
  {
    screen: `run`,
    path: (ids) => `/runs/${ids.get(REPORTED_ISSUE)}`,
    ready: `[data-e2e=engine-run-notes]`,
  },
  { screen: `projects`, path: () => `/projects`, ready: `[data-e2e=projects-row-link]` },
  { screen: `runs`, path: () => `/runs`, ready: `[data-e2e=runs-row-link]` },
  {
    screen: `spend`,
    path: () => `/spend?month=${spendMonth(new Date())}`,
    ready: `[data-e2e=spend-daily]`,
  },
  {
    screen: `limits`,
    path: () => `/limits`,
    ready: `[data-e2e=limits-account-pace]`,
    top: `[data-e2e=limits-accounts]`,
  },
  { screen: `priorities`, path: () => `/priorities`, ready: `[data-e2e=priorities-row]` },
  {
    screen: `digest`,
    path: (ids) => `/digests/${ids.get(`digest`)}`,
    ready: `[data-e2e=digest-text]`,
  },
  {
    screen: `needs-you`,
    path: () => `/`,
    ready: `[data-e2e=now-needs-row]`,
    stage: answerParked,
  },
]

/** Hidden caret, no transitions: added by the capturing browser, never by the site. */
const STEADY_CSS = `*, *::before, *::after { caret-color: transparent !important;
  transition: none !important; animation: none !important; }`

/** The most a file may weigh, in KB, by device and width; the folder's sum is in README.md. */
const BUDGET_KB: Record<number, number> = { 1440: 110, 960: 70, 720: 50, 780: 90, 390: 40 }

const failures: string[] = []

/** A page on `device` in `theme`, signed in when `session` is given, its clock fixed at `now`. */
async function openPage(
  browser: Browser,
  device: ShotDevice,
  theme: ShotTheme,
  now: Date,
  session?: StorageState,
): Promise<Page> {
  const { width, height } = SHOT_DEVICES[device]
  const phone = device === `phone`
  const context = await browser.newContext({
    baseURL: APP,
    storageState: session,
    colorScheme: theme,
    reducedMotion: `reduce`,
    viewport: { width, height },
    deviceScaleFactor: 2,
    isMobile: phone,
    hasTouch: phone,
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
  const page = await openPage(browser, `desktop`, `light`, now)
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
async function snap(page: Page, device: ShotDevice, name: string): Promise<void> {
  await page.addStyleTag({ content: STEADY_CSS })
  await page.waitForLoadState(`networkidle`)
  await page.evaluate(() => document.fonts.ready)
  if (device === `desktop`) {
    // A picture has no pointer: no hover colour. A typed answer keeps its field's focus.
    await page.mouse.move(SHOT_DEVICES.desktop.width - 2, SHOT_DEVICES.desktop.height - 2)
  }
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
 * Encodes `name`'s master into every width of `device` with `cwebp`. Quality starts at 82 and
 * steps down until the file fits its {@link BUDGET_KB}, never below 50.
 */
async function encode(device: ShotDevice, name: string): Promise<void> {
  for (const width of SHOT_DEVICES[device].widths) {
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

/** The total size of the new screenshots in `static/shots`, every file named after a device. */
async function folderSize(): Promise<number> {
  let total = 0
  for await (const entry of Deno.readDir(SHOTS)) {
    if (!/-(desktop|phone)-/.test(entry.name)) continue
    total += (await Deno.stat(`${SHOTS}/${entry.name}`)).size
  }
  return total
}

/** Photographs one screen on one device in one theme, then encodes it. */
async function shoot(
  browser: Browser,
  plan: ScreenPlan,
  device: ShotDevice,
  theme: ShotTheme,
  ids: Map<string, string>,
  now: Date,
  session: StorageState,
): Promise<void> {
  const name = `${plan.screen}-${device}-${theme}`
  await attempt(name, async () => {
    const page = await openPage(browser, device, theme, now, session)
    try {
      await gotoApp(page, plan.path(ids), page.locator(plan.ready).first())
      if (plan.top) {
        await page.locator(plan.top).first().evaluate((card) =>
          scrollTo({ top: card.getBoundingClientRect().top + scrollY - 16 })
        )
      }
      await plan.stage?.(page)
      if (!plan.stage) await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
      await snap(page, device, name)
      await encode(device, name)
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
      const ids = await stageShowcase(api, APP, now)
      const session = await signInOnce(browser, now)
      const plans = SCREENS.filter((plan) => ONLY.size === 0 || ONLY.has(plan.screen))
      for (const device of [`desktop`, `phone`] as const) {
        for (const theme of [`light`, `dark`] as const) {
          for (const plan of plans) await shoot(browser, plan, device, theme, ids, now, session)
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
  if (size >= 6 * 1024 * 1024) failures.push(`${SHOTS} holds ${size} bytes of shots, over 6 MB`)
  console.log(`new shots: ${Math.round(size / 1024)} KB`)
  if (failures.length) {
    console.error(`\n${failures.length} failed:\n${failures.join(`\n`)}`)
    Deno.exit(1)
  }
  console.log(`Done: ${SHOTS}`)
}

if (import.meta.main) await main()
