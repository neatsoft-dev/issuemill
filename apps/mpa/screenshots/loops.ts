/**
 * Records the website's three feature loops (`feature-loops.ts`): short, silent, dark clips of
 * Ringmaster's panel doing one thing each, with a visible pointer moving at a person's pace.
 *
 * `deno task loops` in `apps/mpa` records all three; `deno task loops needs-you` remakes one. It
 * starts a stack of its own (`infra/scripts/e2e-local.sh`), which runs this file again with
 * `--take`: that run stages the showcase (`e2e/fixtures/showcase.ts`), records each loop from the
 * page's screencast (`media/demo/recipe/take.ts`), and encodes it into `media/video/` as WebM
 * (VP9), MP4 (H.264) and a WebP poster, each file under {@link MAX_BYTES}.
 */
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Locator,
  type Page,
  request,
} from "playwright"
import { gotoApp } from "../../../e2e/fixtures/app.ts"
import {
  cleanupShowcase,
  configureShowcase,
  expectOk,
  PARKED_QUESTION,
  signInOperator,
  stageShowcase,
} from "../../../e2e/fixtures/showcase.ts"
import { clickLike, parkLike, type Point } from "../../../media/demo/recipe/human-mouse.ts"
import { sleep, Take } from "../../../media/demo/recipe/take.ts"
import { FEATURE_LOOPS, type FeatureLoop } from "../feature-loops.ts"

const ROOT = new URL(`../../../`, import.meta.url).pathname
const RECIPE = `${ROOT}media/demo/recipe/`
const MPA = new URL(`..`, import.meta.url).pathname
const OUT = `${MPA}media/video`
const TAKES = `${MPA}screenshots/.out/loops`

type StorageState = Awaited<ReturnType<BrowserContext[`storageState`]>>

/** Each frame is 1280×800: the page at 1024×640 CSS pixels, drawn a quarter larger to read. */
const FRAME = { width: 1280, height: 800 }
const VIEWPORT = { width: 1024, height: 640 }
/** The heaviest a loop's file may be, so a page that plays three stays light. */
const MAX_BYTES = 600 * 1024
/** How long a page may take to answer on camera; the rest of a slow wait plays faster. */
const ANSWER_S = 0.4

/** The short answer loop `needs-you` types: a person's reply, readable in two seconds. */
const LOOP_ANSWER = `Yes, capped at one month's budget.`
/** The run loop `now-live` follows, and what it reports on its way to the merge. */
const LIVE_ISSUE = `spy4x/seed#421`
const LIVE_STEPS = [
  `Reviewer: approved PR #422, no findings left.`,
  `CI green on PR #422. Merging.`,
]
/** The group limit loop `limits` sets, under today's spend of the showcase's runs. */
const LOOP_LIMIT_USD = `30`

/** What a loop's recording needs from the stack. */
interface Stage {
  app: string
  ids: Map<string, string>
  post: (path: string, data: unknown) => Promise<void>
}

/** One loop: where it opens, what shows once it is ready, and what happens on camera. */
interface LoopPlan {
  path: string
  ready: string
  /** Scrolled to 12 px below the top of the page when given. */
  top?: string
  /** Scrolled so it ends 96 px above the bottom of the screen, clear of the collapsed dock. */
  bottom?: string
  act: (page: Page, take: Take, pointer: Point, stage: Stage) => Promise<void>
}

/** Waits for `target` in a shot of its own that plays in at most {@link ANSWER_S}. */
function seen(take: Take, target: Locator): Promise<void> {
  return take.within(ANSWER_S, () => target.waitFor())
}

const PLANS: Record<FeatureLoop[`name`], LoopPlan> = {
  "now-live": {
    path: `/`,
    ready: `[data-e2e=now-running-row]`,
    async act(page, take, pointer, stage) {
      const id = stage.ids.get(LIVE_ISSUE)!
      const row = page.locator(`[data-e2e=now-running-row]`).filter({ hasText: `#421` })
      await parkLike(page, pointer, { x: 760, y: 420 })
      await sleep(900)
      // The row's "Now:" line is the run's newest progress note, as a mirror pass writes it.
      for (const note of LIVE_STEPS) {
        await stage.post(`engine-run/notes`, { id, notes: [note] })
        await seen(take, row.filter({ hasText: note }))
        await sleep(1500)
      }
      await stage.post(`engine-run/finish`, {
        id,
        status: `done`,
        summary: `Passkey sign-in on the admin host, merged after one review.`,
        prs: [`https://github.com/spy4x/seed/pull/422`],
      })
      await take.within(ANSWER_S, () => row.waitFor({ state: `detached` }))
      await sleep(1600)
    },
  },
  "needs-you": {
    path: `/`,
    ready: `[data-e2e=now-needs-row]`,
    async act(page, take, pointer) {
      const row = page.locator(`[data-e2e=now-needs-row]`).filter({ hasText: PARKED_QUESTION })
      await sleep(200)
      await clickLike(page, pointer, row.getByRole(`button`).first())
      const panel = page.locator(`[data-e2e=now-answer-panel]`)
      const field = panel.getByLabel(`Your answer`)
      await seen(take, field)
      // Focused without a pointer trip, so the loop stays within 8 seconds.
      await field.focus()
      await page.keyboard.type(LOOP_ANSWER, { delay: 30 })
      await sleep(250)
      await clickLike(page, pointer, panel.getByRole(`button`, { name: `Send answer` }))
      // The panel says the answer is saved and moves on to the next ask; back on Now, the row
      // shows the answer.
      await seen(take, panel.locator(`[data-e2e=now-answer-status]`).getByText(`Answer saved.`))
      await sleep(250)
      await clickLike(page, pointer, panel.getByRole(`button`, { name: `Back` }))
      await seen(take, row.filter({ hasText: `Answered:` }))
      await sleep(500)
    },
  },
  limits: {
    path: `/limits`,
    ready: `[data-e2e=limits-account-pace]`,
    // "Group limits" at the top, so its row sits well above the toast in the bottom right corner.
    top: `[data-e2e=limits-groups]`,
    async act(page, take, pointer) {
      const edit = page.locator(`[data-e2e^=limits-group-limit-]`).first()
      await sleep(1100)
      await clickLike(page, pointer, edit.getByRole(`button`), { scroll: false })
      await seen(take, edit.locator(`input`))
      await page.keyboard.type(LOOP_LIMIT_USD, { delay: 160 })
      await sleep(250)
      await page.keyboard.press(`Enter`)
      await seen(take, edit.filter({ hasText: `$${LOOP_LIMIT_USD}` }))
      await parkLike(page, pointer, { x: 620, y: 360 })
      await sleep(2400)
    },
  },
}

/** Runs a command and throws with the end of its error output when it fails. */
async function run(command: string, args: string[]): Promise<void> {
  const { success, stderr } = await new Deno.Command(command, { args, stdout: `null` }).output()
  if (!success) throw new Error(`${command}: ${new TextDecoder().decode(stderr).slice(-1500)}`)
}

/** A signed-in dark page at {@link VIEWPORT}, with the drawn pointer starting at `start`. */
async function loopPage(browser: Browser, app: string, start: Point, signedIn: StorageState) {
  const context = await browser.newContext({
    baseURL: app,
    viewport: VIEWPORT,
    deviceScaleFactor: FRAME.width / VIEWPORT.width,
    colorScheme: `dark`,
    reducedMotion: `reduce`,
    locale: `en-GB`,
    timezoneId: `Europe/London`,
    storageState: signedIn,
  })
  await context.addInitScript(
    `window.__demoPointerOptions = ${JSON.stringify({ ...start, mark: 52 })}`,
  )
  await context.addInitScript({ path: `${RECIPE}pointer.js` })
  // The decision dock starts collapsed, so it hides nothing the loop is about.
  await context.addInitScript(() => localStorage.setItem(`ringmaster:decision-dock`, `closed`))
  return await context.newPage()
}

/**
 * Encodes a take's frames into `<name>.webm` and `<name>.mp4`, stepping the quality down until
 * each is under {@link MAX_BYTES}, and the poster into `<name>-poster.webp`.
 */
async function encode(name: string, take: Take, dir: string): Promise<void> {
  const seq = `${dir}/seq`
  await Deno.mkdir(seq)
  for (const [i, file] of take.sequence().entries()) {
    await Deno.link(file, `${seq}/${String(i).padStart(6, `0`)}.jpg`)
  }
  const input = [`-y`, `-hide_banner`, `-loglevel`, `error`, `-framerate`, `30`, `-i`]
  // The screencast sends frames in CSS pixels, the viewport's size: scaled up to the poster's.
  const scale = [`-vf`, `scale=${FRAME.width}:${FRAME.height}:flags=lanczos`]
  const formats = {
    webm: (crf: number) => [`-c:v`, `libvpx-vp9`, `-crf`, `${crf}`, `-b:v`, `0`, `-row-mt`, `1`],
    mp4: (crf: number) => [
      ...[`-c:v`, `libx264`, `-crf`, `${crf}`, `-preset`, `slow`, `-pix_fmt`, `yuv420p`],
      ...[`-movflags`, `+faststart`],
    ],
  }
  for (const [ext, codec] of Object.entries(formats)) {
    const target = `${OUT}/${name}.${ext}`
    for (let crf = ext === `webm` ? 36 : 26;; crf += 3) {
      await run(`ffmpeg`, [...input, `${seq}/%06d.jpg`, ...scale, `-an`, ...codec(crf), target])
      const { size } = await Deno.stat(target)
      if (size <= MAX_BYTES) {
        console.log(`  ${name}.${ext} ${Math.round(size / 1024)} KB crf ${crf}`)
        break
      }
      if (crf > 48) throw new Error(`${target} is ${size} bytes, over ${MAX_BYTES}`)
    }
  }
  await run(`cwebp`, [
    `-quiet`,
    `-q`,
    `80`,
    `${dir}/poster.png`,
    `-o`,
    `${OUT}/${name}-poster.webp`,
  ])
  console.log(`  ${name}: ${take.seconds().toFixed(1)} s`)
}

/** Records one loop into its take folder, then encodes it. */
async function record(browser: Browser, loop: FeatureLoop, stage: Stage, signedIn: StorageState) {
  const plan = PLANS[loop.name]
  const dir = `${TAKES}/${loop.name}`
  await Deno.remove(dir, { recursive: true }).catch(() => {})
  await Deno.mkdir(`${dir}/frames`, { recursive: true })
  const start = { x: 820, y: 520 }
  const page = await loopPage(browser, stage.app, start, signedIn)
  try {
    page.setDefaultTimeout(60_000)
    await gotoApp(page, plan.path, page.locator(plan.ready).first())
    if (plan.top) {
      await page.locator(plan.top).first().evaluate((el) =>
        scrollTo({ top: el.getBoundingClientRect().top + scrollY - 12, behavior: `instant` })
      )
    }
    if (plan.bottom) {
      await page.locator(plan.bottom).first().evaluate((el) =>
        scrollTo({
          top: el.getBoundingClientRect().bottom + scrollY - innerHeight + 96,
          behavior: `instant`,
        })
      )
    }
    await page.waitForLoadState(`networkidle`)
    await page.evaluate(() => document.fonts.ready)
    await sleep(400)
    // The poster: the loop's first screen, without the pointer.
    await page.evaluate(`__demoPointerVisible(false)`)
    await page.screenshot({ path: `${dir}/poster.png` })
    await page.evaluate(`__demoPointerVisible(true)`)
    await page.mouse.move(start.x, start.y)
    const take = new Take(`${dir}/frames`)
    const screen = await take.watch(page, FRAME)
    try {
      await take.begin(screen)
      await plan.act(page, take, { ...start }, stage)
      take.end()
    } finally {
      await take.stop([screen])
    }
    const seconds = take.seconds()
    if (seconds < 5 || seconds > 8) throw new Error(`${loop.name} runs ${seconds.toFixed(1)} s`)
    await encode(loop.name, take, dir)
  } finally {
    await page.context().close()
  }
}

/** Records the loops named in `names` (all when empty) on the stack at `E2E_APP_URL`. */
async function recordTakes(names: string[]): Promise<void> {
  const app = Deno.env.get(`E2E_APP_URL`)
  if (!app) throw new Error(`--take runs inside deno task e2e:local, which sets E2E_APP_URL`)
  const loops = FEATURE_LOOPS.filter((loop) => names.length === 0 || names.includes(loop.name))
  await Deno.mkdir(OUT, { recursive: true })
  const api = await request.newContext({ baseURL: app })
  const browser = await chromium.launch()
  try {
    // One showcase for every loop: each changes something the others do not show (one running
    // run ends, the parked question is answered, the group's limit moves), and runs, once staged,
    // stay until `e2e:local` throws its database away.
    await cleanupShowcase(api, app)
    try {
      const ids = await stageShowcase(api, app)
      const signing = await browser.newPage({ baseURL: app })
      // A cold dev server compiles the app on this first load: minutes on a busy machine.
      signing.setDefaultTimeout(300_000)
      await signInOperator(signing)
      await configureShowcase(signing, app)
      const signedIn = await signing.context().storageState()
      await signing.context().close()
      const post = async (path: string, data: unknown) =>
        await expectOk(path, await api.post(`${app}/api/test/${path}`, { data }))
      for (const loop of loops) await record(browser, loop, { app, ids, post }, signedIn)
    } finally {
      await cleanupShowcase(api, app)
    }
  } finally {
    await browser.close()
    await api.dispose()
  }
}

/** Records on a stack of its own: `e2e:local` runs this file again with `--take`. */
async function recordOnStack(names: string[]): Promise<void> {
  const unknown = names.filter((name) => !FEATURE_LOOPS.some((loop) => loop.name === name))
  if (unknown.length) throw new Error(`no such loop: ${unknown.join(`, `)}`)
  const command = [`deno run -A apps/mpa/screenshots/loops.ts --take`, ...names].join(` `)
  const { code } = await new Deno.Command(`bash`, {
    args: [`${ROOT}infra/scripts/e2e-local.sh`],
    cwd: ROOT,
    env: { E2E_COMMAND: command },
  }).spawn().status
  if (code !== 0) throw new Error(`the recording on its own stack exited with ${code}`)
}

if (import.meta.main) {
  const names = Deno.args.filter((arg) => arg !== `--take`)
  if (Deno.args.includes(`--take`)) await recordTakes(names)
  else await recordOnStack(names)
}
