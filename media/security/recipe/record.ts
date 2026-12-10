/// <reference lib="deno.ns" />
/**
 * Records the video of `/security`: a run stopped from its page, the engine paused until a set
 * time, and a reviewer and the checks before any merge (spy4x/ringmaster#662). It encodes it into
 * `media/security/` (see README.md beside this file).
 *
 * `deno task demo-video:security` records and encodes; with `--encode` it only encodes the last
 * take again (`media/security/.take/`, gitignored), after a change to `captions.vtt` or the music.
 * The stack, the showcase, the recording page, the take and the encode are the home video's
 * (`media/demo/recipe/stage.ts`); this file holds the story and its shots.
 */
import { expectOk } from "../../../e2e/fixtures/showcase.ts"
import { clickLike, parkLike, type Point, typeLike } from "../../demo/recipe/human-mouse.ts"
import {
  ANSWER_S,
  FRAME,
  jumpTo,
  LINGER_S,
  makeVideo,
  open,
  pause,
  pointBeside,
  type Post,
  quietShowcase,
  say,
  type Shoot,
  shows,
  type Staging,
} from "../../demo/recipe/stage.ts"

/** The video: `media/security/`, its cards, and this script for `e2e:local`. */
const VIDEO = {
  out: new URL(`../`, import.meta.url).pathname.replace(/\/$/, ``),
  script: `media/security/recipe/record.ts`,
  title: `Issuemill`,
  claim: `Security: every run has brakes`,
  /** The repository is private, so the end card names where the panel and its website live. */
  end: `antonshubin.com`,
  /** Served beside the other videos' files by one flat list of names (`routes/video/[file].ts`). */
  name: `security-brakes`,
  posterName: `security-brakes-poster`,
}

/**
 * The run the owner stops: one of the new engine, the only kind a run's page can stop. The
 * development route takes only its name, which the page shows as its title.
 */
const STOPPED = `lead-shop-121`

/**
 * The run whose change waits for the reviewer and the checks: a made-up issue of the showcase's
 * made-up shop app, a story the other videos do not tell.
 */
const REVIEWED_PR = `https://github.com/acme/shop/pull/125`
const REVIEWED = {
  name: `lead-security-review`,
  project: `shop`,
  issue: `acme/shop#124`,
  title: `Add a discount code field to checkout`,
  status: `running`,
  costMicros: 1_870_000,
  startedMinutesAgo: 22,
  minutes: 0,
  activity: `Waiting for the reviewer's verdict.`,
  summary: `Added a discount code field to checkout, checked on the server.`,
  prs: [REVIEWED_PR],
}
/** The notes the reviewed run already has when its shot starts. */
const BEFORE = [
  `Took the issue: shop is first on the priority list.`,
  `Opened the change for review: a discount code field at checkout.`,
]
const PASSED = `Reviewer: approved, no findings left.`
const RED = `Checks: 1 of 3 failed (checkout e2e). Not merging until all pass.`
const FIXING = `Fixing the failing checkout test. The merge waits for green checks.`

/** Why the owner pauses the engine, and for how long: a pause chip of the dialog. */
const PAUSE_REASON = `Updating the server tonight`
const PAUSE_END = `120`

/** What the flow changes on the stack while it records. */
interface Stage {
  /** The id of the {@link STOPPED} run. */
  stopped: string
  /** The id of the {@link REVIEWED} run. */
  reviewed: string
  post: Post
}

/**
 * Off camera: ends the showcase's other running runs, adds the run the owner stops and the run
 * whose change waits for its review, with its first notes.
 */
async function stageStory(staging: Staging): Promise<Stage> {
  const { api, app, post } = staging
  await quietShowcase(staging)
  const added = await api.post(`${app}/api/test/engine-new-run`, { data: { name: STOPPED } })
  await expectOk(`engine-new-run`, added)
  const stopped = (await added.json() as { id: string }).id
  const response = await api.post(`${app}/api/test/engine-run`, { data: REVIEWED })
  await expectOk(`engine-run`, response)
  const reviewed = (await response.json() as { id: string }).id
  await post(`engine-run/notes`, { id: reviewed, notes: BEFORE })
  return { stopped, reviewed, post }
}

const STATUS = `[data-e2e=engine-run-status]`
/** The page header's menu has no `data-e2e` hook; its button's name is its handle. */
const MORE = `More actions`
const STOP = `[data-e2e=engine-run-stop]`
const STOP_DIALOG = `[data-e2e=engine-run-stop-dialog]`
const WRAP = `[data-e2e=engine-run-stop-dialog-wrap]`
const WRAPPING = `[data-e2e=engine-run-wrapping-up]`
const STOP_NOW = `[data-e2e=engine-run-stop-now]`
const STOP_TOAST = `[data-e2e=engine-run-stop-toast]`
const PAUSE = `[data-e2e=limits-pause]`
const PAUSE_STATUS = `[data-e2e=limits-pause-status]`
const PAUSE_DIALOG = `[data-e2e=limits-pause-dialog]`
const PAUSE_REASON_FIELD = `[data-e2e=limits-pause-reason]`
const PAUSE_CONFIRM = `[data-e2e=limits-dialog-confirm]`
const ACTIVITY = `[data-e2e=engine-run-activity]`
const NOTES = `[data-e2e=engine-run-notes]`
const FACTS = `[data-e2e=engine-run-facts]`
const TOASTS = `[data-e2e=toasts]`

/**
 * Holds the toast that just appeared long enough to read, then closes it with its Dismiss button,
 * so the next caption's band never covers a toast.
 */
async function dismissToast({ take, page }: Pick<Shoot<Stage>, `take` | `page`>, p: Point) {
  const dismiss = page.locator(TOASTS).getByRole(`button`, { name: `Dismiss` }).first()
  await take.within(ANSWER_S, () => dismiss.waitFor())
  await pause(1500)
  await clickLike(page, p, dismiss, { scroll: false })
  await take.within(ANSWER_S, () => dismiss.waitFor({ state: `detached`, timeout: 30_000 }))
}

/**
 * The flow on camera: the run's page and its Stop, the wrap-up's countdown, Stop now and the run's
 * status once stopped; Limits' pause until a set time; the reviewed run's verdict and the red check
 * that holds its merge.
 */
async function recordFlow({ take, page, start, stage, poster }: Shoot<Stage>): Promise<void> {
  const stoppedPath = `/runs/${stage.stopped}`
  const reviewedPath = `/runs/${stage.reviewed}`
  const note = (text: string) =>
    stage.post(`engine-run/notes`, { id: stage.reviewed, notes: [text] })
  // Off camera: open every screen once, so a cold dev server compiles nothing on camera.
  await open(page, reviewedPath, ACTIVITY)
  await open(page, `/limits`, PAUSE)
  await open(page, `/`, `main`)
  await open(page, stoppedPath, STATUS)
  await page.mouse.move(start.x, start.y)
  const p = { ...start }
  const screen = await take.watch(page, FRAME)
  try {
    // 1. The run's page as it works, and Stop one click away in its menu.
    await pause(400)
    await take.begin(screen)
    await say(take, `A run at work: its page shows what it is doing and since when`)
    await pointBeside(page, p, page.locator(STATUS), `right`)
    await pause(1800)
    await say(take, `Stop is in the run's menu, one click away`)
    await clickLike(page, p, page.getByRole(`button`, { name: MORE }), { scroll: false })
    await take.within(ANSWER_S, () => page.locator(STOP).waitFor())
    await pause(900)
    await clickLike(page, p, page.locator(STOP), { scroll: false })
    const dialog = page.locator(STOP_DIALOG)
    await take.within(ANSWER_S, () => dialog.waitFor())
    await parkLike(page, p)
    await say(take, `Wrap up and stop: it pushes its work and parks`)
    await pause(1800)

    // 2. Wrap up: when it was asked, the deadline and the time left; then Stop now.
    await clickLike(page, p, page.locator(WRAP), { scroll: false })
    await take.within(ANSWER_S, () => page.locator(WRAPPING).waitFor({ timeout: 30_000 }))
    await dismissToast({ take, page }, p)
    await parkLike(page, p)
    await say(take, `Within 10 minutes it is stopped anyway: the page counts down`)
    await pointBeside(page, p, page.locator(WRAPPING).locator(`time`).first(), `right`)
    await pause(2200)
    await say(take, `Or stop it now, and its page says why it ended`)
    await clickLike(page, p, page.locator(STOP_NOW), { scroll: false })
    await shows(take, page, STOP_TOAST, `Stopped.`)
    // What the engine then does with the unit: it ends the run as stopped by hand. The stack has
    // no engine, so the development route does it, and the open page learns it live.
    await stage.post(`engine-new-run/end`, { id: stage.stopped, stopped: true })
    await shows(take, page, STATUS, `Stopped`)
    await dismissToast({ take, page }, p)
    await pointBeside(page, p, page.locator(STATUS), `right`)
    await pause(2200)
    await take.readPrevious(LINGER_S)
    take.end()
    // The poster: the stopped run's page, without the pointer or a toast.
    await parkLike(page, p)
    await page.evaluate(`__demoPointerVisible(false)`)
    await page.screenshot({ path: poster })
    await page.evaluate(`__demoPointerVisible(true)`)

    // 3. Limits: pause the engine until a set time.
    await open(page, `/limits`, PAUSE)
    await jumpTo(page.locator(PAUSE), 160)
    await take.begin(screen)
    await say(take, `Pause the whole engine until a time you pick`)
    await clickLike(page, p, page.locator(PAUSE), { scroll: false })
    const pauseDialog = page.locator(PAUSE_DIALOG)
    await take.within(ANSWER_S, () => pauseDialog.waitFor())
    await typeLike(page, p, page.locator(PAUSE_REASON_FIELD), PAUSE_REASON, { scroll: false })
    await pause(500)
    const chip = page.locator(`[data-e2e=limits-pause-end-${PAUSE_END}]`).locator(`xpath=..`)
    await clickLike(page, p, chip, { scroll: false })
    await pause(700)
    await clickLike(page, p, pauseDialog.locator(PAUSE_CONFIRM), { scroll: false })
    await shows(take, page, PAUSE_STATUS, `Paused until`)
    await dismissToast({ take, page }, p)
    await parkLike(page, p)
    await say(take, `No new run starts while it is paused; runs already going finish`)
    await pointBeside(page, p, page.locator(PAUSE_STATUS), `right`)
    await pause(1800)
    await take.readPrevious(LINGER_S)
    take.end()

    // 4. The reviewed run: the reviewer's verdict, then a red check that holds the merge.
    await open(page, reviewedPath, ACTIVITY)
    // Room under the last section (never on camera), so the notes can scroll up to the top.
    await page.locator(FACTS).evaluate((el) =>
      (el as HTMLElement).style.setProperty(`margin-bottom`, `100vh`)
    )
    await jumpTo(page.locator(NOTES), 96)
    await take.begin(screen)
    await say(take, `Before any merge, a second agent reviews the change`)
    await note(PASSED)
    await shows(take, page, NOTES, PASSED)
    await pointBeside(page, p, page.locator(NOTES).getByText(PASSED).first(), `left`)
    await pause(1800)
    await say(take, `A failing check holds the merge until it is fixed`)
    await note(RED)
    await shows(take, page, NOTES, RED)
    await stage.post(`engine-run/activity`, { id: stage.reviewed, activity: FIXING })
    await pointBeside(page, p, page.locator(NOTES).getByText(RED).first(), `left`)
    await pause(1800)
    await say(take, `Every run is boxed in, and one click stops it`)
    await parkLike(page, p)
    await pause(1600)
    await take.readPrevious(LINGER_S)
    take.end()
  } finally {
    await take.stop([screen])
  }
}

if (import.meta.main) await makeVideo(VIDEO, stageStory, recordFlow)
