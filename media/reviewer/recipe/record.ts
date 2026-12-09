/// <reference lib="deno.ns" />
/**
 * Records the video of `/how-it-works/reviewer`: a second agent sends a change back once, the lead
 * fixes it, and it merges only on a passed review and green checks (spy4x/ringmaster#657). It
 * encodes it into `media/reviewer/` (see README.md beside this file).
 *
 * `deno task demo-video:reviewer` records and encodes; with `--encode` it only encodes the last
 * take again (`media/reviewer/.take/`, gitignored), after a change to `captions.vtt` or the music.
 * The stack, the showcase, the recording page, the take and the encode are the home video's
 * (`media/demo/recipe/stage.ts`); this file holds the story and its shots.
 */
import { expectOk } from "../../../e2e/fixtures/showcase.ts"
import { parkLike, scrollLike } from "../../demo/recipe/human-mouse.ts"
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

/** The video: `media/reviewer/`, its cards, and this script for `e2e:local`. */
const VIDEO = {
  out: new URL(`../`, import.meta.url).pathname.replace(/\/$/, ``),
  script: `media/reviewer/recipe/record.ts`,
  title: `Issuemill`,
  claim: `The reviewer, and merge on green`,
  /** The repository is private, so the end card names where the panel and its website live. */
  end: `antonshubin.com`,
  /** Served beside the other videos' files by one flat list of names (`routes/video/[file].ts`). */
  name: `reviewer`,
  posterName: `reviewer-poster`,
}

/**
 * The run the video follows: the lead has opened its pull request and waits for the reviewer. A
 * made-up issue of the showcase's made-up shop app, a story neither other video tells.
 */
const STORY_PR = `https://github.com/acme/shop/pull/113`
const STORY = {
  name: `lead-reviewer`,
  project: `shop`,
  issue: `acme/shop#112`,
  title: `Export transactions to CSV`,
  status: `running`,
  costMicros: 2_310_000,
  startedMinutesAgo: 14,
  minutes: 0,
  activity: `Waiting for the reviewer's verdict.`,
  summary: `Added a CSV export of a month's transactions to the Transactions page. ` +
    `Tests cover an empty month.`,
  prs: [STORY_PR],
}
/** The notes the run already has when the video starts. */
const BEFORE = [
  `Took the issue: shop is first on the priority list.`,
  `Opened the change for review: a CSV export of a month's transactions.`,
]
const NEEDS_FIX = `Reviewer: needs a fix. A comma inside a note splits its CSV row in two, ` +
  `and no test covers it.`
const FIXING = `Fixing the reviewer's finding: quoting values with a comma.`
const FIXED = `Fixed: values with a comma are quoted now, with a test for it.`
const PASSED = `Reviewer: approved, no findings left.`
const CHECKS = `Checks started on the pull request.`
const MERGED = `All 3 checks passed. Merged the change.`
const SUMMARY = `Added a CSV export of a month's transactions to the Transactions page. Values ` +
  `with a comma are quoted, as the reviewer asked. Tests cover an empty month and a comma in a note.`

/** What the flow changes on the stack while it records. */
interface Stage {
  /** The id of the {@link STORY} run. */
  story: string
  post: Post
}

/**
 * Off camera: ends the showcase's other running runs, so the story's run is the only one at work,
 * and adds it with its report so far, its pull request and its first notes.
 */
async function stageStory(staging: Staging): Promise<Stage> {
  const { api, app, post } = staging
  await quietShowcase(staging)
  const response = await api.post(`${app}/api/test/engine-run`, { data: STORY })
  await expectOk(`engine-run`, response)
  const story = (await response.json() as { id: string }).id
  await post(`engine-run/notes`, { id: story, notes: BEFORE })
  return { story, post }
}

const ACTIVITY = `[data-e2e=engine-run-activity]`
const NOTES = `[data-e2e=engine-run-notes]`
const FACTS = `[data-e2e=engine-run-facts]`
const MEANING = `[data-e2e=engine-run-meaning]`

/**
 * The flow on camera, all on the run's page: its report and pull request, the reviewer's first
 * verdict (needs a fix), the fix and the second verdict (passed), the checks and the merge, and the
 * run's status once it merged.
 */
async function recordFlow({ take, page, start, stage, poster }: Shoot<Stage>): Promise<void> {
  const runPath = `/runs/${stage.story}`
  const note = (text: string) => stage.post(`engine-run/notes`, { id: stage.story, notes: [text] })
  const p = { ...start }
  await open(page, runPath, ACTIVITY)
  // Room under the last section (never on camera), so the notes can scroll up to the top and each
  // new note lands above the caption band. Under the last section, so the app's rail grows with it.
  await page.locator(FACTS).evaluate((el) =>
    (el as HTMLElement).style.setProperty(`margin-bottom`, `100vh`)
  )
  await jumpTo(page.locator(`main`).first(), 0)
  await page.mouse.move(start.x, start.y)
  const screen = await take.watch(page, FRAME)
  try {
    // 1. The run's page: the lead's report and its pull request, waiting for the reviewer.
    await pause(400)
    await take.begin(screen)
    await say(take, `A run's page: the lead's report and its pull request`)
    await pointBeside(page, p, page.locator(`main a[href="${STORY_PR}"]`).first(), `right`)
    await pause(1800)
    await say(take, `It cannot merge it alone: a second agent reviews it first`)
    await pointBeside(page, p, page.locator(ACTIVITY), `right`)
    await pause(1800)
    await take.readPrevious(LINGER_S)
    take.end()

    // 2. The reviewer's first verdict, in the run's notes, moved up off camera.
    await parkLike(page, p)
    await jumpTo(page.locator(NOTES), 96)
    await take.begin(screen)
    await say(take, `The reviewer's first verdict: needs a fix`)
    await note(NEEDS_FIX)
    await shows(take, page, NOTES, NEEDS_FIX)
    await pause(1600)
    await say(take, `It found a missing case: a comma in a note breaks the file`)
    await pointBeside(page, p, page.locator(NOTES).getByText(NEEDS_FIX).first(), `left`)
    await pause(1800)

    // 3. The lead fixes it; the second verdict passes.
    await say(take, `The lead fixes it and adds a test for that case`)
    await stage.post(`engine-run/activity`, { id: stage.story, activity: FIXING })
    await pause(1200)
    await note(FIXED)
    await shows(take, page, NOTES, FIXED)
    await pause(1600)
    await say(take, `Second verdict: passed, nothing left to fix`)
    await note(PASSED)
    await shows(take, page, NOTES, PASSED)
    await pointBeside(page, p, page.locator(NOTES).getByText(PASSED).first(), `left`)
    await pause(1800)

    // 4. The checks turn green, and only then does it merge.
    await say(take, `Then the automatic checks run on the pull request`)
    await note(CHECKS)
    await shows(take, page, NOTES, CHECKS)
    await pause(2000)
    await say(take, `All green, so the change merges`)
    await note(MERGED)
    await stage.post(`engine-run/finish`, {
      id: stage.story,
      status: `done`,
      summary: SUMMARY,
      prs: [STORY_PR],
    })
    await shows(take, page, NOTES, MERGED)
    await take.within(ANSWER_S, () => page.locator(MEANING).waitFor({ timeout: 30_000 }))
    await pause(1600)
    // Up to the top, where the run's status says it merged.
    await parkLike(page, p)
    await say(take, `The run's status says so: done, its pull request merged`)
    await scrollLike(page, -(await page.evaluate(() => scrollY)))
    await pointBeside(page, p, page.locator(MEANING), `right`)
    await pause(1800)
    await say(take, `Nothing merges without a passed review and green checks`)
    await parkLike(page, p)
    await pause(1600)
    await take.readPrevious(LINGER_S)
    take.end()
    // The poster: the merged run from the top of its page, nothing cut, without the pointer.
    await jumpTo(page.locator(`main`).first(), 0)
    await page.evaluate(`__demoPointerVisible(false)`)
    await page.screenshot({ path: poster })
    await page.evaluate(`__demoPointerVisible(true)`)
    await page.locator(FACTS).evaluate((el) =>
      (el as HTMLElement).style.removeProperty(`margin-bottom`)
    )
  } finally {
    await take.stop([screen])
  }
}

if (import.meta.main) await makeVideo(VIDEO, stageStory, recordFlow)
