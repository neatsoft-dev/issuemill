/**
 * Captures the product screenshots of the public website: the operator's dashboard, one project's
 * page and one run's page, each in light and dark.
 *
 * `deno task screenshots` in `apps/mpa`; README.md beside this file says what it needs. It signs up
 * one operator on a running stack, adds lead runs of five public projects through the development
 * routes, photographs each screen, encodes the pictures as WebP into `static/shots/`, and deletes
 * the operator again whether or not the run succeeded.
 */
import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
  request,
} from "playwright"
import { gotoApp, signIn } from "../../../e2e/fixtures/app.ts"
import { signUpWithCode } from "../../../e2e/fixtures/sign-up.ts"

const APP = Deno.env.get("E2E_APP_URL") ?? `http://app.localhost`
const MPA = new URL(`..`, import.meta.url).pathname
const MASTERS = `${MPA}screenshots/.out/masters`
const SHOTS = `${MPA}static/shots`

const EMAIL = `operator@example.com`
/** Made per run and never written anywhere. */
const PASSWORD = `Sd-${crypto.getRandomValues(new Uint32Array(4)).join(``)}`
const OPERATOR = 2
const HEADERS = { origin: APP, "sec-fetch-site": `same-origin` }

type StorageState = Awaited<ReturnType<BrowserContext[`storageState`]>>

/** One lead run, as `POST /api/test/engine-run` takes it (apps/api/routes/dev.ts). */
interface Run {
  project: string
  issue: string
  title: string
  status: string
  costMicros: number
  startedMinutesAgo: number
  minutes: number
  model?: string
  activity?: string
  summary?: string
  prs?: string[]
}

/** The runs the screens show, newest first: the five public projects of the last week. */
const RUNS: Run[] = [
  {
    project: `ringmaster`,
    issue: `spy4x/ringmaster#164`,
    title: `Product screenshots for the site`,
    status: `running`,
    costMicros: 2_140_000,
    startedMinutesAgo: 18,
    minutes: 0,
    activity: `Encoding the dark dashboard shot at three widths.`,
  },
  {
    // The run whose page is photographed: a finished one, with its report.
    ...run(`financy`, 88, `Import bank statements from CSV`, `done`, 4.85, 140, 52),
    summary:
      `Added a CSV import on the Transactions page. It reads the date, amount and description ` +
      `columns of the five banks in the issue, shows a preview, and skips rows already imported. ` +
      `Tests cover each bank's sample file. The PR merged after one review round.`,
    prs: [`https://github.com/spy4x/financy/pull/89`],
  },
  run(`seed`, 412, `Offline search across notes`, `done`, 3.2, 300, 41),
  {
    ...run(`ts-libs`, 97, `Retry with backoff in the HTTP client`, `done`, 0.95, 420, 18),
    model: `sonnet`,
  },
  run(`preact-components`, 210, `Keyboard support for the date picker`, `timeout`, 6.4, 610, 90),
  run(`financy`, 91, `Budgets per category`, `parked`, 2.75, 900, 35),
  run(`seed`, 415, `Sign in with a passkey`, `done`, 5.1, 1500, 64),
  run(`financy`, 93, `Recurring transactions`, `blocked`, 1.8, 2000, 22),
  run(`ringmaster`, 160, `Lessons on the run page`, `done`, 3.95, 2900, 47),
  run(`ts-libs`, 99, `Typed environment loader`, `done`, 1.1, 4300, 15),
  run(`financy`, 95, `Split a transaction`, `done`, 3.6, 5200, 44),
  run(`seed`, 418, `Export users as CSV in the admin panel`, `done`, 2.4, 5800, 33),
  run(`preact-components`, 214, `Tooltips on the icon rail`, `done`, 0.8, 7000, 12),
  run(`financy`, 97, `Currency rates at the transaction date`, `failed`, 2.9, 8600, 38),
]

/** A finished run of `spy4x/<project>#<number>`, costing `usd`. */
function run(
  project: string,
  number: number,
  title: string,
  status: string,
  usd: number,
  startedMinutesAgo: number,
  minutes: number,
): Run {
  return {
    project,
    issue: `spy4x/${project}#${number}`,
    title,
    status,
    costMicros: Math.round(usd * 1_000_000),
    startedMinutesAgo,
    minutes,
  }
}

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

/** Throws with the response body unless the response is a 2xx. */
async function expectOk(
  what: string,
  response: { ok(): boolean; status(): number; text(): Promise<string> },
): Promise<void> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`)
}

/** Signs the operator up, makes them an operator and adds the runs; answers the reported run's id. */
async function seed(api: APIRequestContext): Promise<string> {
  await expectOk(
    `sign-up`,
    await signUpWithCode(api, `${APP}/api/auth/password/sign-up`, {
      headers: HEADERS,
      data: { email: EMAIL, password: PASSWORD },
    }),
  )
  await expectOk(`sign-out`, await api.post(`${APP}/api/auth/sign-out`, { headers: HEADERS }))
  await expectOk(
    `set-role`,
    await api.post(`${APP}/api/test/set-role`, { data: { login: EMAIL, role: OPERATOR } }),
  )
  let reportedId = ``
  // Oldest first, as the mirror would add them.
  for (const [i, run] of [...RUNS].reverse().entries()) {
    const response = await api.post(`${APP}/api/test/engine-run`, {
      data: { name: `lead-${i + 1}`, ...run },
    })
    await expectOk(`run ${run.issue}`, response)
    if (run.summary) reportedId = (await response.json() as { id: string }).id
  }
  return reportedId
}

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
    await signIn(page, EMAIL, PASSWORD)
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
  const cleanup = async () => {
    const response = await api.post(`${APP}/api/test/cleanup-user`, { data: { login: EMAIL } })
    await expectOk(`cleanup`, response)
  }
  try {
    await cleanup()
    try {
      const runId = await seed(api)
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
