/// <reference lib="deno.ns" />
/**
 * Records the video of `/how-it-works/queue`, how code picks the next issue (spy4x/issuemill#656),
 * and encodes it into `media/queue/` (see README.md beside this file).
 *
 * `deno task demo-video:queue` records and encodes; with `--encode` it only encodes the last take
 * again (`media/queue/.take/`, gitignored), after a change to `captions.vtt` or the music. The
 * stack, the showcase, the recording page, the take and the encode are the home video's
 * (`media/demo/recipe/stage.ts`); this file holds the story and its shots.
 */
import { expectOk, SHOWCASE_PRIORITIES } from "../../../e2e/fixtures/showcase.ts"
import { callOperation } from "../../../e2e/fixtures/app.ts"
import { clickLike, parkLike } from "../../demo/recipe/human-mouse.ts"
import {
  ANSWER_S,
  FRAME,
  jumpTo,
  LINGER_S,
  makeVideo,
  open,
  pause,
  pointAt,
  pointBeside,
  type Post,
  quietShowcase,
  say,
  type Shoot,
  shows,
  type Staging,
} from "../../demo/recipe/stage.ts"

/** The video: `media/queue/`, its cards, and this script for `e2e:local`. */
const VIDEO = {
  out: new URL(`../`, import.meta.url).pathname.replace(/\/$/, ``),
  script: `media/queue/recipe/record.ts`,
  title: `Issuemill`,
  claim: `How it works: code picks the next issue`,
  /** The repository is private, so the end card names where the panel and its website live. */
  end: `antonshubin.com`,
  /** Served beside the other videos' files by one flat list of names (`routes/video/[file].ts`). */
  name: `queue`,
  posterName: `queue-poster`,
}

/** The project the story moves up: third in the showcase's priorities. */
const PROJECT = `seed`

/**
 * Its queue, as the planner writes it (`docs/engine-queue.md`): a bug labelled critical first, then
 * a milestone's issue, then the backlog. Made-up issues of the showcase's public seed project.
 */
const QUEUE = [
  { issue: `spy4x/seed#430`, title: `Password reset link expires at once`, source: `p1`, rank: 1 },
  {
    issue: `spy4x/seed#431`,
    title: `Invite teammates by link`,
    source: `milestone:Teams`,
    rank: 2,
  },
  { issue: `spy4x/seed#432`, title: `Export notes as Markdown`, source: `backlog`, rank: 3 },
] as const

/** The run that starts once seed is first: on its first item, the critical bug. */
const NEXT_RUN = {
  name: `lead-queue`,
  project: PROJECT,
  issue: QUEUE[0].issue,
  title: QUEUE[0].title,
  costMicros: 120_000,
  activity: `Reading the issue and the password reset code.`,
}

/** What the flow changes on the stack while it records. */
interface Stage {
  post: Post
  app: string
}

/**
 * Off camera: ends the showcase's running runs, so Now shows the next run arrive alone, and queues
 * {@link QUEUE} with its reasons and ranks.
 */
async function stageStory(staging: Staging): Promise<Stage> {
  await quietShowcase(staging)
  for (const item of QUEUE) await staging.post(`engine-queue`, item)
  return { post: staging.post, app: staging.app }
}

const PRIORITY_ROW = `[data-e2e=priorities-row]`
const QUEUE_CARD = `[data-e2e=project-queue]`
const QUEUE_ROW = `[data-e2e=project-queue-row]`
const QUEUE_SOURCE = `[data-e2e=project-queue-source]`
const SAVE = `[data-e2e=priorities-save]`
const TOAST = `[data-e2e=priorities-toast]`
const NOW_RUNNING = `[data-e2e=now-running]`
const NOW_ROW = `[data-e2e=now-running-row]`

/**
 * Off camera: the showcase's priorities without "Focus today", so the project on top is the one
 * whose items go first ("The focus", `docs/engine-queue.md`) and moving seed up is all it takes.
 */
async function clearFocus(page: Shoot<Stage>[`page`], app: string): Promise<void> {
  const read = await page.request.get(`${app}/api/engine/projects`)
  await expectOk(`projects`, read)
  const { priorities } = await read.json() as { priorities: typeof SHOWCASE_PRIORITIES }
  await expectOk(
    `engine.priorities.set`,
    await callOperation(page, app, `engine.priorities.set`, {
      value: { ...SHOWCASE_PRIORITIES, focus: [] },
      expected: priorities,
    }),
  )
}

/**
 * The flow on camera: Priorities, seed's queue with each item's reason, seed moved to the top,
 * and Now as the next run starts on seed's first item.
 */
async function recordFlow({ take, page, start, stage, poster }: Shoot<Stage>): Promise<void> {
  await clearFocus(page, stage.app)
  // Off camera: open every screen once, so a cold dev server compiles nothing on camera.
  await open(page, `/`, NOW_RUNNING)
  await open(page, `/projects/${PROJECT}`, QUEUE_SOURCE)
  await open(page, `/priorities`, PRIORITY_ROW)
  await page.mouse.move(start.x, start.y)
  const p = { ...start }
  const screen = await take.watch(page, FRAME)
  try {
    // 1. Priorities: the projects in order, and Focus today.
    await pause(400)
    await take.begin(screen)
    await say(take, `Priorities: your projects, in the order you want them done`)
    await pointBeside(
      page,
      p,
      page.locator(`${PRIORITY_ROW} [data-e2e=priorities-name]`).first(),
      `right`,
    )
    await pause(1800)
    await say(take, `Focus today puts one project first, until midnight`)
    await pointAt(page, p, page.locator(`#priorities-focus-${PROJECT}`), 20)
    await pause(1800)
    await parkLike(page, p)
    await take.readPrevious(LINGER_S)
    take.end()

    // 2. seed's page: its queue, each item with the reason it sits there.
    await open(page, `/projects/${PROJECT}`, QUEUE_SOURCE)
    await jumpTo(page.locator(QUEUE_CARD), 24)
    await take.begin(screen)
    await say(take, `Each project lists its queue, and why each issue sits there`)
    await pause(1600)
    const reasons = [
      `A bug labelled critical goes first`,
      `Then the issues of a milestone`,
      `Then the backlog`,
    ]
    for (const [i, caption] of reasons.entries()) {
      const row = page.locator(QUEUE_ROW).filter({ hasText: QUEUE[i].title })
      await say(take, caption)
      await pointBeside(page, p, row.locator(QUEUE_SOURCE), `left`)
      await pause(1600)
    }
    await parkLike(page, p)
    await take.readPrevious(LINGER_S)
    take.end()
    // The poster: seed's queue with each reason, without the pointer.
    await page.evaluate(`__demoPointerVisible(false)`)
    await page.screenshot({ path: poster })
    await page.evaluate(`__demoPointerVisible(true)`)

    // 3. seed moved to the top of Priorities and saved; the order follows.
    await open(page, `/priorities`, PRIORITY_ROW)
    await take.begin(screen)
    await say(take, `Want ${PROJECT} sooner? Move it up the list`)
    const menu = page.getByRole(`button`, { name: `Move ${PROJECT}`, exact: true })
    const up = page.getByRole(`menuitem`, { name: `Move up` })
    // The menu closes after each move, so each place takes two clicks.
    for (let place = 0; place < 2; place++) {
      await clickLike(page, p, menu, { scroll: false })
      await clickLike(page, p, up, { scroll: false })
      await pause(800)
    }
    await say(take, `Save, and ${PROJECT} gets the next free run`)
    // Save sits under the sharing settings, below the fold: the page scrolls to it, as a person's.
    await clickLike(page, p, page.locator(SAVE))
    await shows(take, page, TOAST, `${PROJECT} gets the next free run`)
    await pause(1800)
    // The toast reaches into the caption band: read, then closed by its ×.
    const toast = page.locator(TOAST)
    await clickLike(page, p, toast.getByRole(`button`, { name: `Dismiss` }), { scroll: false })
    await take.within(ANSWER_S, () => toast.waitFor({ state: `hidden` }))
    await parkLike(page, p)
    await take.readPrevious(LINGER_S)
    take.end()

    // 4. Now: the next run starts on seed's first item, the critical bug.
    await open(page, `/`, NOW_RUNNING)
    await take.begin(screen)
    await say(take, `Now: the next run starts on ${PROJECT}'s critical bug`)
    await pause(1200)
    await stage.post(`engine-run`, NEXT_RUN)
    const row = page.locator(NOW_ROW).filter({ hasText: NEXT_RUN.title })
    await take.within(ANSWER_S, () => row.waitFor({ timeout: 30_000 }))
    await pointBeside(page, p, row.getByText(NEXT_RUN.title).first(), `right`)
    await pause(1800)
    await say(take, `The order is a rule you can read and change, never a guess`)
    await parkLike(page, p)
    await pause(1800)
    await take.readPrevious(LINGER_S)
    take.end()
  } finally {
    await take.stop([screen])
  }
}

if (import.meta.main) await makeVideo(VIDEO, stageStory, recordFlow)
