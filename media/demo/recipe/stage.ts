/**
 * What every screen demo of the panel shares, so a video's `record.ts` holds only its story and
 * its shots: the stack of its own, the made-up operator and runs of `e2e/fixtures/showcase.ts`, the
 * recording page, the helpers that point, caption and wait on camera, the take written to disk and
 * the encode. The home page's video (`record.ts` beside this file), `/how-it-works`'s
 * (`media/how-it-works/recipe/record.ts`), `/how-it-works/reviewer`'s
 * (`media/reviewer/recipe/record.ts`), `/how-it-works/needs-you`'s
 * (`media/needs-you/recipe/record.ts`), `/how-it-works/limits`'s
 * (`media/limits/recipe/record.ts`), `/how-it-works/digest`'s (`media/digest/recipe/record.ts`)
 * and `/how-it-works/queue`'s (`media/queue/recipe/record.ts`) use it.
 *
 * A video calls {@link makeVideo} with its {@link Video}, how it stages its story off camera, and
 * its flow on camera. Without arguments it records on a stack of its own and encodes; with
 * `--encode` it only encodes the last take again; with `--take` (which `e2e:local` passes) it
 * records the take inside that stack.
 */
import {
  type APIRequestContext,
  type Browser,
  chromium,
  type Locator,
  type Page,
  request,
} from "playwright"
import postgres from "postgres"
import {
  cleanupShowcase,
  configureShowcase,
  expectOk,
  SHOWCASE_RUNS,
  signInOperator,
  stageShowcase,
} from "../../../e2e/fixtures/showcase.ts"
import { CARD_SECONDS, encodeDemo } from "./encode.ts"
import { moveLike, type Point } from "./human-mouse.ts"
import { sleep, Take } from "./take.ts"

/** The browser's time zone, in which a digest is dated the morning after a merge. */
export const TIME_ZONE = `Europe/London`

const RECIPE = new URL(`./`, import.meta.url).pathname
const ROOT = new URL(`../../../`, import.meta.url).pathname

/** Every frame is 2560×1600; the encoder scales it to 1280×800. */
export const FRAME = { width: 2560, height: 1600 }
/** The pages are drawn at 960×600 CSS pixels, a third larger than 1280×800: readable when small. */
const PAGE_VIEWPORT = { width: 960, height: 600 }

/** How long a page may take to answer on camera; the rest of the wait plays faster. */
export const ANSWER_S = 0.5

/**
 * Seconds each caption stays up beyond its reading time, so a first-time viewer has time to look
 * at what it names.
 */
export const LINGER_S = 1.3

export const pause = (ms: number) => sleep(ms)

/** One video: where it goes, the script that records it, and its cards. */
export interface Video {
  /** The folder it is encoded into, which holds its `captions.vtt` and `music.opus`. */
  out: string
  /** Its recording script from the repository root, which `e2e:local` runs again with `--take`. */
  script: string
  /** The title card: the product's name. */
  title: string
  /** The title card's second line. */
  claim: string
  /** The end card. */
  end: string
  /** The videos' and posters' file names, when they are not `demo` and `poster` (`encode.ts`). */
  name?: string
  posterName?: string
}

/** Posts `data` to the development route `/api/test/<path>`, throwing when it fails. */
export type Post = (path: string, data: unknown) => Promise<void>

/** What a video's staging gets, once the showcase is in the stack. */
export interface Staging {
  api: APIRequestContext
  app: string
  /** The showcase's run ids by issue, and its digest's id as `digest`. */
  ids: Map<string, string>
  post: Post
}

/** What a video's flow gets on camera. */
export interface Shoot<S> {
  take: Take
  /** The signed-in page in the dark theme, with the drawn pointer. */
  page: Page
  /** Where the pointer starts. */
  start: Point
  /** What the video's staging returned. */
  stage: S
  /** Where the flow saves the poster's screenshot. */
  poster: string
}

/** Runs a command and returns its standard output; throws with its error output when it fails. */
async function run(cmd: string[]): Promise<string> {
  const result = await new Deno.Command(cmd[0], {
    args: cmd.slice(1),
    stdout: `piped`,
    stderr: `piped`,
  }).output()
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim()
  if (!result.success) {
    throw new Error(`${cmd.join(` `)} failed: ${text(result.stderr).slice(-2000)}`)
  }
  return text(result.stdout)
}

/** The decision dock's announcer, the first child of the dock's outermost element. */
const DOCK_ANNOUNCE = `[data-e2e=decision-dock-announce]`

/** Opens `url` and waits for `ready`, loading again when a cold dev server stalls. */
export async function open(page: Page, url: string, ready: string): Promise<void> {
  for (let attempt = 1;; attempt++) {
    try {
      await page.goto(url, { timeout: 120_000 })
      await page.locator(ready).first().waitFor({ timeout: 120_000 })
      await page.waitForLoadState(`networkidle`, { timeout: 30_000 }).catch(() => {})
      await page.evaluate(() => document.fonts.ready)
      // The route announcer focuses the heading, whose focus ring would draw a box on camera.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      // The collapsed "Needs your answer" dock sits where the captions go: hide it on camera.
      const dock = page.locator(DOCK_ANNOUNCE)
      await dock.waitFor({ state: `attached`, timeout: 10_000 }).catch(() => {})
      await page.evaluate((selector) => {
        const root = document.querySelector(selector)?.parentElement
        root?.style.setProperty(`display`, `none`)
      }, DOCK_ANNOUNCE)
      return
    } catch (error) {
      if (attempt === 3) throw error
    }
  }
}

/** Scrolls the page at once so `target`'s top sits `gap` px below the viewport's top. */
export async function jumpTo(target: Locator, gap: number): Promise<void> {
  await target.evaluate(
    (el, gap) =>
      scrollTo({ top: el.getBoundingClientRect().top + scrollY - gap, behavior: `instant` }),
    gap,
  )
}

/** Glides the pointer to `target`, `dx` px right of its left edge, as a person points at it. */
export async function pointAt(
  page: Page,
  pointer: Point,
  target: Locator,
  dx = 40,
): Promise<void> {
  const box = await target.boundingBox()
  if (!box) throw new Error(`the pointer's target has no box`)
  await moveLike(page, pointer, {
    x: Math.round(box.x + Math.min(dx, box.width - 8)),
    y: Math.round(box.y + box.height / 2),
  })
}

/**
 * Glides the pointer just outside `target`, to its left or right and level with its middle, so it
 * shows what a caption names without covering the words.
 */
export async function pointBeside(
  page: Page,
  pointer: Point,
  target: Locator,
  side: `left` | `right`,
): Promise<void> {
  const box = await target.boundingBox()
  if (!box) throw new Error(`the pointer's target has no box`)
  await moveLike(page, pointer, {
    x: Math.round(side === `left` ? box.x - 28 : box.x + box.width + 16),
    y: Math.round(box.y + box.height / 2),
  })
}

/** Starts caption `text` once the one before has been up its reading time plus {@link LINGER_S}. */
export async function say(take: Take, text: string): Promise<void> {
  await take.readPrevious(LINGER_S)
  await take.caption(text)
}

/** Waits until the page shows `text` in `selector`, in a shot that plays in {@link ANSWER_S}. */
export async function shows(take: Take, page: Page, selector: string, text: string): Promise<void> {
  await take.within(ANSWER_S, () =>
    page.waitForFunction(
      ([selector, text]) => document.querySelector(selector)?.textContent?.includes(text),
      [selector, text],
      { timeout: 30_000 },
    ))
}

/** A signed-in recording page: the page size, the dark theme, the drawn pointer. */
async function recordingPage(
  browser: Browser,
  app: string,
  userAgent: string,
  start: Point,
): Promise<Page> {
  const signing = await browser.newContext({ baseURL: app, userAgent, colorScheme: `dark` })
  const signInPage = await signing.newPage()
  // A cold dev server compiles the app on this first load: minutes on a busy machine.
  signInPage.setDefaultTimeout(300_000)
  await signInOperator(signInPage)
  await configureShowcase(signInPage, app)
  const storageState = await signing.storageState()
  await signing.close()

  const context = await browser.newContext({
    baseURL: app,
    viewport: PAGE_VIEWPORT,
    deviceScaleFactor: FRAME.width / PAGE_VIEWPORT.width,
    colorScheme: `dark`,
    reducedMotion: `reduce`,
    locale: `en-GB`,
    timezoneId: TIME_ZONE,
    userAgent,
    storageState,
  })
  // The click mark keeps its 64 px on the finished video at this page scale.
  await context.addInitScript(
    `window.__demoPointerOptions = ${JSON.stringify({ ...start, mark: 48 })}`,
  )
  await context.addInitScript({ path: `${RECIPE}pointer.js` })
  await context.addInitScript({ path: `${RECIPE}keys.js` })
  // The decision dock starts collapsed, so it covers nothing a caption talks about.
  await context.addInitScript(() => localStorage.setItem(`ringmaster:decision-dock`, `closed`))
  return await context.newPage()
}

/** The raw take's folder, gitignored: `<out>/.take`. */
const takeDir = (video: Video) => `${video.out}/.take`

/** Records the take into the video's `.take`, on the stack at `E2E_APP_URL`. */
async function recordTake<S>(
  video: Video,
  stage: (staging: Staging) => Promise<S>,
  flow: (shoot: Shoot<S>) => Promise<void>,
): Promise<void> {
  const app = Deno.env.get(`E2E_APP_URL`)
  if (!app) throw new Error(`--take runs inside deno task e2e:local, which sets E2E_APP_URL`)
  const dir = takeDir(video)
  await Deno.remove(dir, { recursive: true }).catch(() => {})
  await Deno.mkdir(`${dir}/frames`, { recursive: true })
  const api = await request.newContext({ baseURL: app })
  const browser = await chromium.launch()
  try {
    await cleanupShowcase(api, app)
    try {
      const ids = await stageShowcase(api, app)
      const post = async (path: string, data: unknown) =>
        await expectOk(path, await api.post(`${app}/api/test/${path}`, { data }))
      const staged = await stage({ api, app, ids, post })
      const agent = await browser.newPage()
      const userAgent = (await agent.evaluate(() => navigator.userAgent)).replace(`Headless`, ``)
      await agent.close()
      const start = { x: 700, y: 300 }
      const page = await recordingPage(browser, app, userAgent, start)
      const take = new Take(`${dir}/frames`)
      await flow({ take, page, start, stage: staged, poster: `${dir}/poster.png` })
      await writeTake(take, dir)
      await Deno.writeTextFile(`${video.out}/captions.vtt`, take.vtt(CARD_SECONDS.title))
      console.log(`take: ${take.seconds().toFixed(1)} s in ${take.shots.length} shots`)
    } finally {
      await cleanupShowcase(api, app)
    }
  } finally {
    await browser.close()
    await api.dispose()
  }
}

/** A day in minutes: Now's red alarm shows runs that failed or timed out within it. */
const DAY_MINUTES = 24 * 60

/** The showcase's runs that failed or timed out in the last day, which no video follows. */
const FAILED_ISSUES = SHOWCASE_RUNS
  .filter(({ status, startedMinutesAgo }) =>
    [`failed`, `timeout`].includes(status) && startedMinutesAgo < DAY_MINUTES
  )
  .map(({ issue }) => issue)

/**
 * Off camera: ends the showcase's running runs as merged, each with the pull request numbered
 * after its issue, so Now shows only the run a video follows at work, and moves its recent failed
 * runs back a day, so Now's red alarm does not open a video about work going right.
 */
export async function quietShowcase({ ids, post }: Staging): Promise<void> {
  await ageFailedRuns()
  for (const { issue } of SHOWCASE_RUNS.filter(({ status }) => status === `running`)) {
    const [repository, number] = issue.split(`#`)
    const id = ids.get(issue)
    if (!id) throw new Error(`the showcase staged no run on ${issue}`)
    await post(`engine-run/finish`, {
      id,
      status: `done`,
      prs: [`https://github.com/${repository}/pull/${Number(number) + 1}`],
    })
  }
}

/**
 * Moves {@link FAILED_ISSUES} back a day. The development routes cannot change an ended run, so
 * this writes to the stack's own throwaway database.
 */
async function ageFailedRuns(): Promise<void> {
  const env = (name: string) => {
    const value = Deno.env.get(name)
    if (!value) throw new Error(`${name} is missing: --take runs inside deno task e2e:local`)
    return value
  }
  const sql = postgres({
    host: env(`DB_HOST`),
    port: Number(env(`DB_PORT`)),
    user: env(`DB_USER`),
    password: env(`DB_PASS`),
    database: env(`DB_NAME`),
    max: 1,
  })
  try {
    const moved = await sql`
      UPDATE engine_runs SET started_at = started_at - INTERVAL '1 day',
        ended_at = ended_at - INTERVAL '1 day'
      WHERE issue IN ${sql(FAILED_ISSUES)} RETURNING id`
    if (moved.length !== FAILED_ISSUES.length) {
      throw new Error(
        `expected a run on each of ${FAILED_ISSUES.join(`, `)}, moved ${moved.length}`,
      )
    }
  } finally {
    await sql.end()
  }
}

/**
 * Writes the take as one lossless 1280×800, 30 fps video, `take.mkv` in `dir`, from one frame per
 * slot, and drops the frames.
 */
async function writeTake(take: Take, dir: string): Promise<void> {
  const seq = `${dir}/seq`
  await Deno.mkdir(seq)
  for (const [i, file] of take.sequence().entries()) {
    await Deno.link(file, `${seq}/${String(i).padStart(6, `0`)}.jpg`)
  }
  await run([
    ...[`ffmpeg`, `-y`, `-hide_banner`, `-loglevel`, `error`, `-threads`, `2`],
    ...[`-framerate`, `30`, `-i`, `${seq}/%06d.jpg`],
    ...[`-vf`, `scale=1280:800:flags=lanczos:out_range=tv`],
    ...[`-c:v`, `libx264`, `-qp`, `0`, `-preset`, `veryfast`, `-pix_fmt`, `yuv444p`],
    `${dir}/take.mkv`,
  ])
  await Deno.remove(seq, { recursive: true })
  await Deno.remove(`${dir}/frames`, { recursive: true })
}

/** Records the take on a stack of its own: `e2e:local` runs the video's script with `--take`. */
async function recordOnStack(video: Video): Promise<void> {
  const { code } = await new Deno.Command(`bash`, {
    args: [`${ROOT}infra/scripts/e2e-local.sh`],
    cwd: ROOT,
    env: { E2E_COMMAND: `deno run -A ${video.script} --take` },
  }).spawn().status
  if (code !== 0) throw new Error(`the recording on its own stack exited with ${code}`)
}

/** Encodes the last take into the video's folder, with ffmpeg on two threads for a shared machine. */
async function encode(video: Video): Promise<void> {
  await encodeDemo({
    take: `${takeDir(video)}/take.mkv`,
    out: video.out,
    title: video.title,
    claim: video.claim,
    end: video.end,
    poster: `${takeDir(video)}/poster.png`,
    threads: 2,
    name: video.name,
    posterName: video.posterName,
  })
}

/**
 * Makes `video` as the command line asks: `--take` records the take inside the stack `e2e:local`
 * started, `--encode` only encodes the last take again, and nothing records on a stack of its own
 * and encodes. `stage` sets up the video's story off camera, after the showcase; `flow` records it.
 */
export async function makeVideo<S>(
  video: Video,
  stage: (staging: Staging) => Promise<S>,
  flow: (shoot: Shoot<S>) => Promise<void>,
): Promise<void> {
  if (Deno.args.includes(`--take`)) await recordTake(video, stage, flow)
  else {
    if (!Deno.args.includes(`--encode`)) await recordOnStack(video)
    await encode(video)
  }
}
