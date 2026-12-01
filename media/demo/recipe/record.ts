/// <reference lib="deno.ns" />
/**
 * Records Ringmaster's demo video, "Every headless Claude Code run, live in one panel", and encodes
 * it into `media/demo/` (see README.md beside this file).
 *
 * `deno task demo-video` records and encodes. `deno task demo-video --encode` only encodes the last
 * take again (`media/demo/.take/`, gitignored), after a change to `captions.vtt` or the music.
 *
 * What it does:
 *
 * 1. Starts a stack of its own with `deno task e2e:local` (throwaway Postgres and Valkey, the API,
 *    the worker and the SPA on spare ports) and runs itself inside it with `--take`.
 * 2. With `--take`: signs up the made-up operator and adds the made-up lead runs
 *    (`e2e/fixtures/showcase.ts`), signs in off camera, and records the dashboard, one project's
 *    page, a finished run's report and a running run's page whose activity line changes live.
 *    It deletes the operator again, failed or not; `e2e:local` then removes the whole stack.
 * 3. `encode.ts` adds the title and end cards, burns in the captions this run wrote to
 *    `captions.vtt`, lays the music under it, and writes the videos and posters.
 */
import { type Browser, chromium, type Locator, type Page, request } from "playwright"
import {
  cleanupShowcase,
  REPORTED_ISSUE,
  RUNNING_ISSUE,
  signInOperator,
  stageShowcase,
} from "../../../e2e/fixtures/showcase.ts"
import { CARD_SECONDS, encodeDemo } from "./encode.ts"
import { clickLike, moveLike, parkLike, type Point, scrollLike } from "./human-mouse.ts"
import { sleep, Take } from "./take.ts"

const OUT = new URL("../", import.meta.url).pathname.replace(/\/$/, "")
const TAKE = `${OUT}/.take`
const RECIPE = new URL("./", import.meta.url).pathname
const ROOT = new URL("../../../", import.meta.url).pathname

/** Every frame is 2560×1600; the encoder scales it to 1280×800. */
const FRAME = { width: 2560, height: 1600 }
/** The pages are drawn at 960×600 CSS pixels, a third larger than 1280×800: readable when small. */
const PAGE_VIEWPORT = { width: 960, height: 600 }

const TITLE = "Ringmaster"
/** The home page's headline, `HomeHero.title` in `i18n/site/en.ts`. */
const CLAIM = "Every headless Claude Code run, live in one panel"
/** The repository is private, so the end card names where the panel and its website live. */
const END = `antonshubin.com`

/** The project whose page the video opens: the one with the most runs in the staged data. */
const PROJECT = "pursekin"
/** The running run's next words, sent one after the other while its page is on camera. */
const LIVE_ACTIVITY = [
  "Opening the pull request with the three new screenshots.",
  "Waiting for the reviewer's verdict on the pull request.",
]

/** How long a page may take to answer a click on camera; the rest of the wait plays faster. */
const ANSWER_S = 0.5

const pause = (ms: number) => sleep(ms)

/** Runs a command and returns its standard output; throws with its error output when it fails. */
async function run(cmd: string[]): Promise<string> {
  const result = await new Deno.Command(cmd[0], {
    args: cmd.slice(1),
    stdout: "piped",
    stderr: "piped",
  }).output()
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim()
  if (!result.success) throw new Error(`${cmd.join(" ")} failed: ${text(result.stderr).slice(-2000)}`)
  return text(result.stdout)
}

/** Opens `url` and waits for `ready`, loading again when a cold dev server stalls. */
async function open(page: Page, url: string, ready: string): Promise<void> {
  for (let attempt = 1;; attempt++) {
    try {
      await page.goto(url, { timeout: 120_000 })
      await page.locator(ready).first().waitFor({ timeout: 120_000 })
      await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {})
      return
    } catch (error) {
      if (attempt === 3) throw error
    }
  }
}

/** Scrolls the page at once so `target`'s top sits `gap` px below the viewport's top. */
async function jumpTo(target: Locator, gap: number): Promise<void> {
  await target.evaluate((el, gap) =>
    scrollTo({ top: el.getBoundingClientRect().top + scrollY - gap, behavior: "instant" }), gap)
}

/** Scrolls like a person until `target`'s top sits about `gap` px below the viewport's top. */
async function scrollLikeTo(page: Page, target: Locator, gap: number): Promise<void> {
  const box = await target.boundingBox()
  if (!box) throw new Error("the scroll target has no box")
  await scrollLike(page, Math.round(box.y - gap))
}

/** A signed-in recording page: the page size, the dark theme, the drawn pointer and key caps. */
async function recordingPage(
  browser: Browser,
  app: string,
  userAgent: string,
  start: Point,
): Promise<Page> {
  const signing = await browser.newContext({ baseURL: app, userAgent, colorScheme: "dark" })
  const signInPage = await signing.newPage()
  signInPage.setDefaultTimeout(120_000)
  // A cold Vite dev server optimizes its dependencies on the first load and answers that load's
  // modules with 504 "Outdated Optimize Dep": the page stays blank until it loads again.
  await open(signInPage, `/sign-in`, `[data-e2e=auth-form-login]`)
  await signInOperator(signInPage)
  const storageState = await signing.storageState()
  await signing.close()

  const context = await browser.newContext({
    baseURL: app,
    viewport: PAGE_VIEWPORT,
    deviceScaleFactor: FRAME.width / PAGE_VIEWPORT.width,
    colorScheme: "dark",
    locale: "en-GB",
    timezoneId: "Etc/UTC",
    userAgent,
    storageState,
  })
  // The click mark keeps its 64 px on the finished video at this page scale.
  await context.addInitScript(
    `window.__demoPointerOptions = ${JSON.stringify({ ...start, mark: 48 })}`,
  )
  await context.addInitScript({ path: `${RECIPE}pointer.js` })
  await context.addInitScript({ path: `${RECIPE}keys.js` })
  return await context.newPage()
}

/** Records the take into {@link TAKE}, on the stack at `E2E_APP_URL`. */
async function recordTake(): Promise<void> {
  const app = Deno.env.get("E2E_APP_URL")
  if (!app) throw new Error("--take runs inside deno task e2e:local, which sets E2E_APP_URL")
  await Deno.remove(TAKE, { recursive: true }).catch(() => {})
  await Deno.mkdir(`${TAKE}/frames`, { recursive: true })
  const api = await request.newContext({ baseURL: app })
  const browser = await chromium.launch()
  try {
    await cleanupShowcase(api, app)
    try {
      const ids = await stageShowcase(api, app)
      const agent = await browser.newPage()
      const userAgent = (await agent.evaluate(() => navigator.userAgent)).replace("Headless", "")
      await agent.close()
      const start = { x: 640, y: 300 }
      const page = await recordingPage(browser, app, userAgent, start)
      const take = new Take(`${TAKE}/frames`)
      await recordFlow(take, page, start, {
        running: ids.get(RUNNING_ISSUE)!,
        reported: ids.get(REPORTED_ISSUE)!,
        setActivity: async (id, activity) => {
          const response = await api.post(`${app}/api/test/engine-run/activity`, {
            data: { id, activity },
          })
          if (!response.ok()) throw new Error(`activity: ${response.status()}`)
        },
      })
      await writeTake(take)
      await Deno.writeTextFile(`${OUT}/captions.vtt`, take.vtt(CARD_SECONDS.title))
      console.log(`take: ${take.seconds().toFixed(1)} s in ${take.shots.length} shots`)
    } finally {
      await cleanupShowcase(api, app)
    }
  } finally {
    await browser.close()
    await api.dispose()
  }
}

const TODAY = "[data-e2e=engine-today]"
const RUNS_CARD = "[data-e2e=engine-outcomes]"

/** The first of `matches` whose box sits fully inside the viewport, clear of the caption band. */
async function inView(page: Page, matches: Locator): Promise<Locator> {
  const height = page.viewportSize()!.height
  for (const match of await matches.all()) {
    const box = await match.boundingBox()
    if (box && box.y > 96 && box.y + box.height < height - 132) return match
  }
  throw new Error("no match in view")
}
const KPIS = "[data-e2e=engine-kpis]"
const RUN_STATUS = "[data-e2e=engine-run-status]"
const ACTIVITY = "[data-e2e=engine-run-activity]"

/** The flow on camera: dashboard, a project, a finished run's report, a running run live. */
async function recordFlow(
  take: Take,
  page: Page,
  start: Point,
  runs: {
    running: string
    reported: string
    setActivity: (id: string, activity: string) => Promise<void>
  },
): Promise<void> {
  const projectLink = `a[href="/dashboard/projects/${PROJECT}"]`
  const runLink = (id: string) => `[data-e2e=engine-run-link][href="/runs/${id}"]`

  // Off camera: open every screen once, so a cold dev server compiles nothing on camera.
  await open(page, `/dashboard/projects/${PROJECT}`, KPIS)
  await open(page, `/runs/${runs.reported}`, RUN_STATUS)
  await open(page, `/runs/${runs.running}`, ACTIVITY)
  await open(page, `/dashboard`, RUNS_CARD)
  // The first card this data fills; the ones above need the mirror's sessions and GitHub checks.
  await jumpTo(page.locator(TODAY), 16)
  await pause(500)

  const screen = await take.watch(page, FRAME)
  try {
    // The poster: the dashboard, without the pointer.
    await page.evaluate(`__demoPointerVisible(false)`)
    await page.screenshot({ path: `${TAKE}/poster.png` })
    await page.evaluate(`__demoPointerVisible(true)`)
    await page.mouse.move(start.x, start.y)
    const p = { ...start }

    await take.begin(screen)
    await take.caption("Today's budget, and how many issues merged per $100")
    await pause(2200)
    await take.readPrevious(0.3)
    await take.caption("The last 20 lead runs, newest first, with status and cost")
    await moveLike(page, p, { x: 620, y: 360 })
    // The list's first run just under the top, its header and a few runs in view.
    await scrollLikeTo(page, page.locator(runLink(runs.running)), 110)
    await pause(2200)
    await take.readPrevious(0.3)

    await take.caption("Open a project: its runs, merged issues and spend")
    // The project link of a run in view, not the one in the page's header.
    await clickLike(page, p, await inView(page, page.locator(projectLink)))
    await take.within(ANSWER_S, async () => {
      await page.waitForURL(`**/dashboard/projects/${PROJECT}`)
      await page.locator(runLink(runs.reported)).waitFor()
    })
    await pause(700)
    // Past the cards that need the mirror's sessions and GitHub checks, to the key figures.
    await scrollLikeTo(page, page.locator(KPIS), 16)
    await parkLike(page, p)
    await pause(2000)
    await take.readPrevious(0.3)

    await take.caption("A finished run's report: what it did and its pull request")
    await clickLike(page, p, page.locator(runLink(runs.reported)).first())
    await take.within(ANSWER_S, () => page.locator(RUN_STATUS).waitFor())
    await parkLike(page, p)
    await pause(2000)
    await take.readPrevious(0.3)

    await take.caption("Back on the dashboard, one run is still going")
    await clickLike(page, p, page.locator(`a[href="/dashboard"]`).first(), { scroll: false })
    await take.within(ANSWER_S, async () => {
      await page.waitForURL(/\/dashboard$/)
      await page.locator(runLink(runs.running)).waitFor()
    })
    await pause(600)
    await clickLike(page, p, page.locator(runLink(runs.running)).first())
    await take.within(ANSWER_S, () => page.locator(ACTIVITY).waitFor())
    await parkLike(page, p)
    await pause(800)
    await take.readPrevious(0.2)

    await take.caption("Its page follows the lead live, with no reload")
    const activity = page.locator(ACTIVITY)
    for (const line of LIVE_ACTIVITY) {
      await pause(1800)
      await runs.setActivity(runs.running, line)
      await take.within(ANSWER_S, () =>
        page.waitForFunction(
          ([selector, text]) => document.querySelector(selector)?.textContent?.includes(text),
          [ACTIVITY, line],
          { timeout: 30_000 },
        ))
    }
    if (!(await activity.textContent())?.includes(LIVE_ACTIVITY.at(-1)!)) {
      throw new Error("the run's page did not show its new activity")
    }
    await pause(1800)
    await take.readPrevious(0.3)
    take.end()
  } finally {
    await take.stop([screen])
  }
}

/**
 * Writes the take as one lossless 1280×800, 30 fps video, `take.mkv`, from one frame per slot,
 * and drops the frames.
 */
async function writeTake(take: Take): Promise<void> {
  const seq = `${TAKE}/seq`
  await Deno.mkdir(seq)
  for (const [i, file] of take.sequence().entries()) {
    await Deno.link(file, `${seq}/${String(i).padStart(6, "0")}.jpg`)
  }
  await run([
    ...["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-threads", "2"],
    ...["-framerate", "30", "-i", `${seq}/%06d.jpg`],
    ...["-vf", "scale=1280:800:flags=lanczos:out_range=tv"],
    ...["-c:v", "libx264", "-qp", "0", "-preset", "veryfast", "-pix_fmt", "yuv444p"],
    `${TAKE}/take.mkv`,
  ])
  await Deno.remove(seq, { recursive: true })
  await Deno.remove(`${TAKE}/frames`, { recursive: true })
}

/** Records the take on a stack of its own: `e2e:local` runs this file again with `--take`. */
async function recordOnStack(): Promise<void> {
  const { code } = await new Deno.Command("bash", {
    args: [`${ROOT}infra/scripts/e2e-local.sh`],
    cwd: ROOT,
    env: { E2E_COMMAND: `deno run -A media/demo/recipe/record.ts --take` },
  }).spawn().status
  if (code !== 0) throw new Error(`the recording on its own stack exited with ${code}`)
}

/** Encodes the last take into `media/demo/`. */
async function encode(): Promise<void> {
  await encodeDemo({
    take: `${TAKE}/take.mkv`,
    out: OUT,
    title: TITLE,
    claim: CLAIM,
    end: END,
    poster: `${TAKE}/poster.png`,
  })
}

if (import.meta.main) {
  if (Deno.args.includes("--take")) await recordTake()
  else {
    if (!Deno.args.includes("--encode")) await recordOnStack()
    await encode()
  }
}
