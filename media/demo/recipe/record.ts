/// <reference lib="deno.ns" />
/**
 * Records Issuemill's demo video, one issue going from the queue to a merged change while nobody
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
 *
 * What every screen demo shares (the stack, the showcase, the recording page, the take and the
 * encode) is in `stage.ts`; this file holds the story and its shots.
 */
import { expectOk, SHOWCASE_DIGEST } from "../../../e2e/fixtures/showcase.ts"
import { nextMorning } from "../../../e2e/fixtures/next-morning.ts"
import { parkLike } from "./human-mouse.ts"
import {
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
  TIME_ZONE,
} from "./stage.ts"

/** The video: `media/demo/`, its cards, and this script for `e2e:local`. */
const VIDEO = {
  out: new URL(`../`, import.meta.url).pathname.replace(/\/$/, ``),
  script: `media/demo/recipe/record.ts`,
  title: `Issuemill`,
  /** What the video shows, in a founder's words (spy4x/ringmaster#653). */
  claim: `Work done, checked and merged while you're away`,
  /** The repository is private, so the end card names where the panel and its website live. */
  end: `antonshubin.com`,
}

/**
 * The run the video follows, on shop: first in the showcase's priorities and today's focus,
 * so Priorities shows why its issue went next.
 */
const STORY = {
  name: `lead-demo`,
  project: `shop`,
  issue: `acme/shop#102`,
  title: `Monthly spending summary by email`,
  status: `running`,
  costMicros: 2_850_000,
  startedMinutesAgo: 9,
  minutes: 0,
  activity: `Reading the issue and the email templates.`,
}
const STORY_PR = `https://github.com/acme/shop/pull/103`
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
    `Merged overnight\n- shop#102 ${STORY.title}: ${STORY_PR}\n`,
  ),
}

/** What the flow changes on the stack while it records. */
interface Stage {
  /** The id of the {@link STORY} run. */
  story: string
  /** Puts the morning digest in place of the last one and returns its id. */
  digest: () => Promise<string>
  post: Post
}

/**
 * Off camera: ends the showcase's other running runs, so Now shows one run at work, adds the
 * {@link STORY} run, and puts the morning digest with its merge in place of the showcase's.
 */
async function stageStory(staging: Staging): Promise<Stage> {
  const { api, app, post } = staging
  await quietShowcase(staging)
  const response = await api.post(`${app}/api/test/engine-run`, { data: STORY })
  await expectOk(`engine-run`, response)
  const story = (await response.json() as { id: string }).id
  await post(`engine-run/notes`, {
    id: story,
    notes: [`Took the issue: shop is first on the priority list and today's focus.`],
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

const NOW_TODAY = `[data-e2e=now-today]`
const NOW_ROW = `[data-e2e=now-running-row]`
const PRIORITY_ROW = `[data-e2e=priorities-row]`
const ACTIVITY = `[data-e2e=engine-run-activity]`
const NOTES = `[data-e2e=engine-run-notes]`
const MEANING = `[data-e2e=engine-run-meaning]`
const DIGEST_TEXT = `[data-e2e=digest-text]`
const GROUPS = `[data-e2e=limits-groups]`
const GROUP_SPENT = `[data-e2e=limits-group-spent]`

/** The flow on camera: Now, Priorities, the run working, reviewed and merged, the digest, Limits. */
async function recordFlow({ take, page, start, stage, poster }: Shoot<Stage>): Promise<void> {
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
    await pointAt(page, p, page.locator(`#priorities-focus-shop`), 20)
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
    await page.screenshot({ path: poster })
    await page.evaluate(`__demoPointerVisible(true)`)

    // 5. The morning digest, made after the merge so its window holds it.
    await open(page, `/digests/${await stage.digest()}`, DIGEST_TEXT)
    await take.begin(screen)
    await say(take, `Next morning, the digest: what merged overnight`)
    await pointAt(page, p, page.getByText(`shop#102`).first(), 60)
    await pause(1600)
    await say(take, `And what waits for you: two questions to answer`)
    await pointBeside(page, p, page.getByText(`shop#91`).first(), `left`)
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

if (import.meta.main) await makeVideo(VIDEO, stageStory, recordFlow)
