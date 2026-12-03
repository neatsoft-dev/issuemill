/// <reference lib="deno.ns" />
/**
 * Records Ringmaster's demo video, one issue going from the queue to a merged change while nobody
 * watches, and encodes it into `media/demo/` (see README.md beside this file).
 *
 * `deno task demo-video` records and encodes. `deno task demo-video --encode` only encodes the last
 * take again (`media/demo/.take/`, gitignored), after a change to `captions.vtt` or the music.
 *
 * What it does:
 *
 * 1. Starts a stack of its own with `deno task e2e:local` (throwaway Postgres and Valkey, the API,
 *    the worker and the SPA on spare ports) and runs itself inside it with `--take`.
 * 2. With `--take`: stages the made-up operator and runs (`e2e/fixtures/showcase.ts`), sets the
 *    engine up as the owner would, and adds the one run the video follows ({@link STORY}). It
 *    records Now, Priorities, that run's page while it works, is reviewed and merges, the morning
 *    digest and Limits. It deletes the operator again, failed or not; `e2e:local` then removes the
 *    whole stack.
 * 3. `encode.ts` adds the title and end cards, burns in the captions this run wrote to
 *    `captions.vtt`, lays the music under it, and writes the videos and posters.
 */
import { type Browser, chromium, type Locator, type Page, request } from "playwright"
import postgres from "postgres"
import {
  cleanupShowcase,
  configureShowcase,
  expectOk,
  RUNNING_ISSUE,
  SHOWCASE_DIGEST,
  signInOperator,
  stageShowcase,
} from "../../../e2e/fixtures/showcase.ts"
import { nextMorning } from "../../../e2e/fixtures/next-morning.ts"
import { CARD_SECONDS, encodeDemo } from "./encode.ts"
import { moveLike, parkLike, type Point } from "./human-mouse.ts"
import { sleep, Take } from "./take.ts"

/** The browser's time zone, in which the digest is dated the morning after the merge. */
const TIME_ZONE = `Europe/London`

const OUT = new URL(`../`, import.meta.url).pathname.replace(/\/$/, ``)
const TAKE = `${OUT}/.take`
const RECIPE = new URL(`./`, import.meta.url).pathname
const ROOT = new URL(`../../../`, import.meta.url).pathname

/** Every frame is 2560×1600; the encoder scales it to 1280×800. */
const FRAME = { width: 2560, height: 1600 }
/** The pages are drawn at 960×600 CSS pixels, a third larger than 1280×800: readable when small. */
const PAGE_VIEWPORT = { width: 960, height: 600 }

const TITLE = `Ringmaster`
/** What the video shows, in a founder's words (spy4x/ringmaster#653). */
const CLAIM = `Work done, checked and merged while you're away`
/** The repository is private, so the end card names where the panel and its website live. */
const END = `antonshubin.com`

/**
 * The run the video follows, on pursekin: first in the showcase's priorities and today's focus,
 * so Priorities shows why its issue went next.
 */
const STORY = {
  name: `lead-demo`,
  project: `pursekin`,
  issue: `spy4x/pursekin#102`,
  title: `Monthly spending summary by email`,
  status: `running`,
  costMicros: 2_850_000,
  startedMinutesAgo: 9,
  minutes: 0,
  activity: `Reading the issue and the email templates.`,
}
const STORY_PR = `https://github.com/spy4x/pursekin/pull/103`
/** What the lead reports while its page is on camera: its line "Now", then its notes. */
const WORKING = [
  `Writing the email: each category's total for the month, and the change from last month.`,
  `Testing the email with three months of sample spending.`,
]
const OPENED = `Opened the change for review: a summary email on the 1st of each month.`
const REVIEWED = `Reviewer: approved, no findings left.`
const MERGED = `All checks passed. Merged the change.`
const SUMMARY = `Added a summary email on the 1st of each month, with each category's total and ` +
  `the change from the month before. Tests cover a month with no spending.`

/** The morning digest the video opens: the showcase's, with the story's merge on top. */
const DIGEST = {
  ...SHOWCASE_DIGEST,
  summary: `Merged 5 issues overnight for $14.95. Two things wait on you.`,
  done: 5,
  text: SHOWCASE_DIGEST.text.replace(
    `Merged overnight\n`,
    `Merged overnight\n- pursekin#102 ${STORY.title}: ${STORY_PR}\n`,
  ),
}

/** How long a page may take to answer on camera; the rest of the wait plays faster. */
const ANSWER_S = 0.5

const pause = (ms: number) => sleep(ms)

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
async function open(page: Page, url: string, ready: string): Promise<void> {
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
async function jumpTo(target: Locator, gap: number): Promise<void> {
  await target.evaluate(
    (el, gap) =>
      scrollTo({ top: el.getBoundingClientRect().top + scrollY - gap, behavior: `instant` }),
    gap,
  )
}

/** Glides the pointer to `target`, `dx` px right of its left edge, as a person points at it. */
async function pointAt(page: Page, pointer: Point, target: Locator, dx = 40): Promise<void> {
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
async function pointBeside(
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

/** What the flow changes on the stack while it records. */
interface Stage {
  /** The id of the {@link STORY} run. */
  story: string
  /** Puts the morning digest in place of the last one and returns its id. */
  digest: () => Promise<string>
  post: (path: string, data: unknown) => Promise<void>
}

/** Records the take into {@link TAKE}, on the stack at `E2E_APP_URL`. */
async function recordTake(): Promise<void> {
  const app = Deno.env.get(`E2E_APP_URL`)
  if (!app) throw new Error(`--take runs inside deno task e2e:local, which sets E2E_APP_URL`)
  await Deno.remove(TAKE, { recursive: true }).catch(() => {})
  await Deno.mkdir(`${TAKE}/frames`, { recursive: true })
  const api = await request.newContext({ baseURL: app })
  const browser = await chromium.launch()
  try {
    await cleanupShowcase(api, app)
    try {
      const ids = await stageShowcase(api, app)
      const post = async (path: string, data: unknown) =>
        await expectOk(path, await api.post(`${app}/api/test/${path}`, { data }))
      const stage = await stageStory(api, app, ids, post)
      const agent = await browser.newPage()
      const userAgent = (await agent.evaluate(() => navigator.userAgent)).replace(`Headless`, ``)
      await agent.close()
      const start = { x: 700, y: 300 }
      const page = await recordingPage(browser, app, userAgent, start)
      const take = new Take(`${TAKE}/frames`)
      await recordFlow(take, page, start, stage)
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

/**
 * Off camera: ends the showcase's other running runs, so Now shows one run at work, adds the
 * {@link STORY} run, and puts the morning digest with its merge in place of the showcase's.
 */
async function stageStory(
  api: Awaited<ReturnType<typeof request.newContext>>,
  app: string,
  ids: Map<string, string>,
  post: Stage[`post`],
): Promise<Stage> {
  await ageFailedRun()
  for (const [issue, pr] of [[RUNNING_ISSUE, 165], [`spy4x/seed#421`, 422]] as const) {
    const repository = issue.split(`#`)[0]
    await post(`engine-run/finish`, {
      id: ids.get(issue),
      status: `done`,
      prs: [`https://github.com/${repository}/pull/${pr}`],
    })
  }
  const response = await api.post(`${app}/api/test/engine-run`, { data: STORY })
  await expectOk(`engine-run`, response)
  const story = (await response.json() as { id: string }).id
  await post(`engine-run/notes`, {
    id: story,
    notes: [`Took the issue: pursekin is first on the priority list and today's focus.`],
  })
  const digest = async () => {
    await post(`engine-digests/clear`, {})
    // Dated 07:00 the next morning, so the caption's "Next morning" matches the dates on screen.
    const at = nextMorning(new Date(), TIME_ZONE).toISOString()
    const made = await api.post(`${app}/api/test/engine-digest`, { data: { ...DIGEST, at } })
    await expectOk(`engine-digest`, made)
    return (await made.json() as { id: string }).id
  }
  return { story, digest, post }
}

/** The showcase's failed run, which the video does not follow. */
const FAILED_ISSUE = `spy4x/preact-components#210`

/**
 * Moves the showcase's failed run back a day, so Now's red "failed" alarm (shown for runs that
 * started in the last day) does not open a video about work going right. The development routes
 * cannot change an ended run, so this writes to the stack's own throwaway database.
 */
async function ageFailedRun(): Promise<void> {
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
      WHERE issue = ${FAILED_ISSUE} RETURNING id`
    if (moved.length !== 1) {
      throw new Error(`expected one run on ${FAILED_ISSUE}, moved ${moved.length}`)
    }
  } finally {
    await sql.end()
  }
}

const NOW_TODAY = `[data-e2e=now-today]`
const NOW_ROW = `[data-e2e=now-running-row]`
const PRIORITY_ROW = `[data-e2e=priorities-row]`
const ACTIVITY = `[data-e2e=engine-run-activity]`
const NOTES = `[data-e2e=engine-run-notes]`
const MEANING = `[data-e2e=engine-run-meaning]`
const DIGEST_TEXT = `[data-e2e=digest-text]`
const GROUPS = `[data-e2e=limits-groups]`
const GROUP_SPENT = `[data-e2e=limits-group-spent]`

/**
 * Seconds each caption stays up beyond its reading time, so a first-time viewer has time to look
 * at what it names, and the video runs about a minute.
 */
const LINGER_S = 1.3

/** Starts caption `text` once the one before has been up its reading time plus {@link LINGER_S}. */
async function say(take: Take, text: string): Promise<void> {
  await take.readPrevious(LINGER_S)
  await take.caption(text)
}

/** Waits until the page shows `text` in `selector`, in a shot that plays in {@link ANSWER_S}. */
async function shows(take: Take, page: Page, selector: string, text: string): Promise<void> {
  await take.within(ANSWER_S, () =>
    page.waitForFunction(
      ([selector, text]) => document.querySelector(selector)?.textContent?.includes(text),
      [selector, text],
      { timeout: 30_000 },
    ))
}

/** The flow on camera: Now, Priorities, the run working, reviewed and merged, the digest, Limits. */
async function recordFlow(take: Take, page: Page, start: Point, stage: Stage): Promise<void> {
  const runPath = `/runs/${stage.story}`
  // Off camera: open every screen once, so a cold dev server compiles nothing on camera.
  for (const [path, ready] of [[`/priorities`, PRIORITY_ROW], [runPath, ACTIVITY]]) {
    await open(page, path, ready)
  }
  await open(page, `/digests/${await stage.digest()}`, DIGEST_TEXT)
  await open(page, `/limits`, GROUPS)
  await open(page, `/`, NOW_ROW)
  await page.mouse.move(start.x, start.y)
  const p = { ...start }
  const screen = await take.watch(page, FRAME)
  try {
    // 1. Now: one run at work, today's spend under the limit.
    await pause(400)
    await take.begin(screen)
    await say(take, `Now: one run is working on an issue, on its own`)
    await pointBeside(page, p, page.locator(NOW_ROW).getByText(STORY.title).first(), `right`)
    await pause(1600)
    await say(take, `Today's spend so far, well under the daily limit`)
    await pointAt(page, p, page.locator(NOW_TODAY), 160)
    await pause(1600)
    await take.readPrevious(LINGER_S)
    take.end()

    // 2. Priorities: why this issue went next.
    await open(page, `/priorities`, PRIORITY_ROW)
    await take.begin(screen)
    await say(take, `Why this issue? Its project is first on your list`)
    await pointAt(page, p, page.locator(PRIORITY_ROW).first(), 90)
    await pause(1600)
    await say(take, `It is also today's focus, so its issues go first`)
    await pointAt(page, p, page.locator(`#priorities-focus-pursekin`), 20)
    await pause(1600)
    await take.readPrevious(LINGER_S)
    take.end()

    // 3. The run's page: its line changes as it works, then it opens the change.
    await open(page, runPath, ACTIVITY)
    await parkLike(page, p)
    await take.begin(screen)
    await say(take, `The run says what it is doing as it works`)
    for (const line of WORKING) {
      await pause(1500)
      await stage.post(`engine-run/activity`, { id: stage.story, activity: line })
      await shows(take, page, ACTIVITY, line)
    }
    await pause(1200)
    await say(take, `Then it opens the change for review`)
    await stage.post(`engine-run/activity`, { id: stage.story, activity: OPENED })
    await stage.post(`engine-run/notes`, { id: stage.story, notes: [OPENED] })
    await shows(take, page, NOTES, OPENED)
    await pause(1500)

    // 4. The reviewer's verdict, then the merge.
    await say(take, `A separate reviewer checks it. Verdict: passed`)
    await stage.post(`engine-run/notes`, { id: stage.story, notes: [REVIEWED] })
    await shows(take, page, NOTES, REVIEWED)
    await pause(1600)
    await say(take, `The change merges by itself`)
    await stage.post(`engine-run/notes`, { id: stage.story, notes: [MERGED] })
    await stage.post(`engine-run/finish`, {
      id: stage.story,
      status: `done`,
      summary: SUMMARY,
      prs: [STORY_PR],
    })
    await shows(take, page, MEANING, `merged`)
    await pause(1800)
    await take.readPrevious(LINGER_S)
    take.end()
    // The poster: the merged run, without the pointer.
    await jumpTo(page.locator(`main`).first(), 0)
    await page.evaluate(`__demoPointerVisible(false)`)
    await page.screenshot({ path: `${TAKE}/poster.png` })
    await page.evaluate(`__demoPointerVisible(true)`)

    // 5. The morning digest, made after the merge so its window holds it.
    await open(page, `/digests/${await stage.digest()}`, DIGEST_TEXT)
    await take.begin(screen)
    await say(take, `Next morning, the digest: what merged overnight`)
    await pointAt(page, p, page.getByText(`pursekin#102`).first(), 60)
    await pause(1600)
    await say(take, `And what waits for you: two questions to answer`)
    await pointBeside(page, p, page.getByText(`pursekin#91`).first(), `left`)
    await pause(1600)
    await take.readPrevious(LINGER_S)
    take.end()

    // 6. Limits: the day's spend stayed inside the limit.
    await open(page, `/limits`, GROUPS)
    // The page title and the group's spend do not fit in one 600 px view: the spend wins.
    await jumpTo(page.locator(GROUPS), 24)
    await take.begin(screen)
    await say(take, `The day's spend stayed inside the limit you set`)
    await pointBeside(page, p, page.locator(GROUP_SPENT).first(), `right`)
    await pause(1600)
    await say(take, `Nobody had to watch any of it`)
    await parkLike(page, p)
    await pause(1500)
    await take.readPrevious(LINGER_S)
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
    await Deno.link(file, `${seq}/${String(i).padStart(6, `0`)}.jpg`)
  }
  await run([
    ...[`ffmpeg`, `-y`, `-hide_banner`, `-loglevel`, `error`, `-threads`, `2`],
    ...[`-framerate`, `30`, `-i`, `${seq}/%06d.jpg`],
    ...[`-vf`, `scale=1280:800:flags=lanczos:out_range=tv`],
    ...[`-c:v`, `libx264`, `-qp`, `0`, `-preset`, `veryfast`, `-pix_fmt`, `yuv444p`],
    `${TAKE}/take.mkv`,
  ])
  await Deno.remove(seq, { recursive: true })
  await Deno.remove(`${TAKE}/frames`, { recursive: true })
}

/** Records the take on a stack of its own: `e2e:local` runs this file again with `--take`. */
async function recordOnStack(): Promise<void> {
  const { code } = await new Deno.Command(`bash`, {
    args: [`${ROOT}infra/scripts/e2e-local.sh`],
    cwd: ROOT,
    env: { E2E_COMMAND: `deno run -A media/demo/recipe/record.ts --take` },
  }).spawn().status
  if (code !== 0) throw new Error(`the recording on its own stack exited with ${code}`)
}

/** Encodes the last take into `media/demo/`, with ffmpeg on two threads for a shared machine. */
async function encode(): Promise<void> {
  await encodeDemo({
    take: `${TAKE}/take.mkv`,
    out: OUT,
    title: TITLE,
    claim: CLAIM,
    end: END,
    poster: `${TAKE}/poster.png`,
    threads: 2,
  })
}

if (import.meta.main) {
  if (Deno.args.includes(`--take`)) await recordTake()
  else {
    if (!Deno.args.includes(`--encode`)) await recordOnStack()
    await encode()
  }
}
