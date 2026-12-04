/// <reference lib="deno.ns" />
/**
 * Records the video of `/how-it-works`, the loop in four steps (spy4x/ringmaster#654), and
 * encodes it into `media/how-it-works/` (see README.md beside this file).
 *
 * `deno task demo-video:how-it-works` records and encodes; with `--encode` it only encodes the last
 * take again (`media/how-it-works/.take/`, gitignored), after a change to `captions.vtt` or the
 * music. The stack, the showcase, the recording page, the take and the encode are the home video's
 * (`media/demo/recipe/stage.ts`); this file holds the story and its shots.
 */
import { expectOk, SHOWCASE_DIGEST } from "../../../e2e/fixtures/showcase.ts"
import { nextMorning } from "../../../e2e/fixtures/next-morning.ts"
import { clickLike, parkLike, scrollLike } from "../../demo/recipe/human-mouse.ts"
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
  TIME_ZONE,
} from "../../demo/recipe/stage.ts"

/** The video: `media/how-it-works/`, its cards, and this script for `e2e:local`. */
const VIDEO = {
  out: new URL(`../`, import.meta.url).pathname.replace(/\/$/, ``),
  script: `media/how-it-works/recipe/record.ts`,
  title: `Issuemill`,
  claim: `How it works: the loop in four steps`,
  /** The repository is private, so the end card names where the panel and its website live. */
  end: `antonshubin.com`,
  /** Served beside the home video's files by one flat list of names (`routes/video/[file].ts`). */
  name: `how-it-works`,
  posterName: `how-it-works-poster`,
}

/**
 * The run the video follows, on shop: first in the showcase's priorities and today's focus, so
 * Priorities shows why its issue went next. A made-up issue of the showcase's made-up shop app.
 */
const STORY = {
  name: `lead-how-it-works`,
  project: `shop`,
  issue: `acme/shop#106`,
  title: `Alert when a category nears its budget`,
  status: `running`,
  costMicros: 1_940_000,
  startedMinutesAgo: 6,
  minutes: 0,
  activity: `Reading the issue and the budget page.`,
}
const STORY_PR = `https://github.com/acme/shop/pull/107`
/** What the lead reports while its page is on camera, before it asks. */
const WORKING = [
  `Adding a check of each category's spending against its budget.`,
  `The issue does not say when to alert. Asking the owner.`,
]
/** The question the run parks on, and the option the owner picks. */
const ASK = {
  kind: `decision`,
  project: `shop`,
  issue: STORY.issue,
  question: `Alert at 80% or at 90% of a category's budget?`,
  context: `The issue asks for an alert "before the budget runs out" but names no level.`,
  options: [
    { label: `At 80%`, detail: `Earlier warning, a few more emails.` },
    { label: `At 90%`, detail: `Fewer emails, less time to react.` },
  ],
}
const PICKED = `At 80%`
const RESUMED = `Got the answer: alert at 80%. Writing the alert email.`
const OPENED = `Opened the change for review: an email when a category reaches 80% of its budget.`
const REVIEWED = `Reviewer: approved, no findings left.`
const MERGED = `All checks passed. Merged the change.`
const SUMMARY = `Added an email when a category's spending reaches 80% of its monthly budget, ` +
  `sent once a month per category. Tests cover a budget of zero.`

/** The morning digest: the showcase's, with the story's merge on top. */
const DIGEST = {
  ...SHOWCASE_DIGEST,
  summary: `Merged 5 issues overnight for $14.04. Two things wait on you.`,
  done: 5,
  text: SHOWCASE_DIGEST.text.replace(
    `Merged overnight\n`,
    `Merged overnight\n- shop#106 ${STORY.title}: ${STORY_PR}\n`,
  ),
}

/** What the flow changes on the stack while it records. */
interface Stage {
  /** The id of the {@link STORY} run. */
  story: string
  /** Opens the story's question on "Needs you". */
  ask: () => Promise<void>
  /** Puts the morning digest in place of the last one and returns its id. */
  digest: () => Promise<string>
  post: Post
}

/**
 * Off camera: ends the showcase's other running runs, so Now shows one run at work, and adds the
 * {@link STORY} run. Its question and the morning digest wait for their shots.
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
  const ask = () => post(`engine-ask`, { ...ASK, runId: story })
  const digest = async () => {
    await post(`engine-digests/clear`, {})
    // Dated 07:00 the next morning, so the caption's "Next morning" matches the dates on screen.
    const at = nextMorning(new Date(), TIME_ZONE).toISOString()
    const made = await api.post(`${app}/api/test/engine-digest`, { data: { ...DIGEST, at } })
    await expectOk(`engine-digest`, made)
    return (await made.json() as { id: string }).id
  }
  return { story, ask, digest, post }
}

const NOW_ROW = `[data-e2e=now-running-row]`
const NEEDS_ROW = `[data-e2e=now-needs-row]`
const PRIORITY_ROW = `[data-e2e=priorities-row]`
const ACTIVITY = `[data-e2e=engine-run-activity]`
const NOTES = `[data-e2e=engine-run-notes]`
const FACTS = `[data-e2e=engine-run-facts]`
const MEANING = `[data-e2e=engine-run-meaning]`
const NEEDS_YOU = `[data-e2e=engine-run-needs-you]`
const ANSWERED = `[data-e2e=engine-run-answered]`
const DIGEST_TEXT = `[data-e2e=digest-text]`
/** The Undo toast a saved answer shows for 10 s ("Ctrl+Z undoes it."). */
const UNDO_HINT = /undoes it/

/**
 * The flow on camera: Priorities (picked), Now and the run's page (worked), the question on Now
 * and its answer on the run's page, the reviewer's verdict (reviewed), the merge and the digest
 * (merged).
 */
async function recordFlow({ take, page, start, stage, poster }: Shoot<Stage>): Promise<void> {
  const runPath = `/runs/${stage.story}`
  // Off camera: open every screen once, so a cold dev server compiles nothing on camera.
  await open(page, runPath, ACTIVITY)
  await open(page, `/digests/${await stage.digest()}`, DIGEST_TEXT)
  await open(page, `/`, NOW_ROW)
  await open(page, `/priorities`, PRIORITY_ROW)
  await page.mouse.move(start.x, start.y)
  const p = { ...start }
  const screen = await take.watch(page, FRAME)
  try {
    // Step 1, picked: Priorities shows the queue and why the story's issue is first.
    await pause(400)
    await take.begin(screen)
    await say(take, `Step 1, picked: code chooses the next issue, not a person`)
    await pause(1200)
    await say(take, `An issue is a task written down on GitHub, like a to-do`)
    await pointAt(page, p, page.locator(PRIORITY_ROW).first(), 90)
    await pause(1400)
    await say(take, `Priorities: your projects, in the order you want them done`)
    await pause(1600)
    await say(take, `shop is first and today's focus, so its issue goes next`)
    await pointAt(page, p, page.locator(`#priorities-focus-shop`), 20)
    await pause(1600)
    await take.readPrevious(LINGER_S)
    take.end()

    // Step 2, worked: Now shows the run at work; its page shows what the lead does now.
    await open(page, `/`, NOW_ROW)
    await take.begin(screen)
    await say(take, `Step 2, worked: an AI agent works on the issue by itself`)
    const row = page.locator(NOW_ROW).getByText(STORY.title).first()
    await pointBeside(page, p, row, `right`)
    await pause(1600)
    await say(take, `Now lists each run: one agent on one issue`)
    await pause(1400)
    await clickLike(page, p, row)
    await take.within(ANSWER_S, () => page.locator(ACTIVITY).waitFor({ timeout: 30_000 }))
    await parkLike(page, p)
    await say(take, `The run's page says what the agent is doing right now`)
    for (const line of WORKING) {
      await pause(1800)
      await stage.post(`engine-run/activity`, { id: stage.story, activity: line })
      await shows(take, page, ACTIVITY, line)
    }
    await pause(1400)
    await take.readPrevious(LINGER_S)
    take.end()

    // A question: the run parks under "Needs you" on Now, and an answer sends it on.
    await stage.ask()
    await open(page, `/`, NEEDS_ROW)
    const asked = page.locator(NEEDS_ROW).filter({ hasText: ASK.question }).first()
    await asked.waitFor({ timeout: 30_000 })
    await take.begin(screen)
    await say(take, `A question: the run stops and waits for you under Needs you`)
    await pointBeside(page, p, asked.getByText(ASK.question).first(), `right`)
    await pause(1600)
    await say(take, `The only time you step in: the agents ask, you answer`)
    await pause(1600)
    await take.readPrevious(LINGER_S)
    take.end()

    await open(page, runPath, NEEDS_YOU)
    await jumpTo(page.locator(NEEDS_YOU), 24)
    await take.begin(screen)
    await say(take, `Its page shows the question with each option`)
    await pause(1600)
    await say(take, `You pick one, and your answer sends the run on`)
    await clickLike(
      page,
      p,
      page.locator(NEEDS_YOU).getByRole(`button`, { name: new RegExp(`^${PICKED}`) }),
    )
    await shows(take, page, ANSWERED, `Answered: ${PICKED}`)
    await parkLike(page, p)
    await pause(1200)
    await jumpTo(page.locator(`main`).first(), 0)
    await stage.post(`engine-run/activity`, { id: stage.story, activity: RESUMED })
    await shows(take, page, ACTIVITY, RESUMED)
    await pause(1600)
    await take.readPrevious(LINGER_S)
    take.end()

    // Step 3, reviewed: the reviewer's verdict on the run's page. Off camera, the answer's Undo
    // toast runs out, and the notes move up, so each new note lands above the caption band. The
    // notes are near the page's end, so room below it (never on camera) lets them scroll that far.
    await page.getByText(UNDO_HINT).first().waitFor({ state: `detached`, timeout: 30_000 })
    // Under the last section, so the app's shell and its rail grow with it.
    await page.locator(FACTS).evaluate((el) =>
      (el as HTMLElement).style.setProperty(`margin-bottom`, `100vh`)
    )
    await jumpTo(page.locator(NOTES), 96)
    await take.begin(screen)
    await say(take, `Step 3, reviewed: a second agent checks the change`)
    await stage.post(`engine-run/activity`, { id: stage.story, activity: OPENED })
    await stage.post(`engine-run/notes`, { id: stage.story, notes: [OPENED] })
    await shows(take, page, NOTES, OPENED)
    await pause(1600)
    await say(take, `Its verdict: passed, nothing left to fix`)
    await stage.post(`engine-run/notes`, { id: stage.story, notes: [REVIEWED] })
    await shows(take, page, NOTES, REVIEWED)
    await pause(1600)

    // Step 4, merged: green checks, merged, and the morning digest lists it.
    await say(take, `Step 4, merged: the automatic checks pass, so it merges`)
    await stage.post(`engine-run/notes`, { id: stage.story, notes: [MERGED] })
    await stage.post(`engine-run/finish`, {
      id: stage.story,
      status: `done`,
      summary: SUMMARY,
      prs: [STORY_PR],
    })
    await shows(take, page, MEANING, `merged`)
    await pause(1200)
    // Up to the top, where the run says it is done and its report sits.
    await scrollLike(page, -(await page.evaluate(() => scrollY)))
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

    // The morning digest, made after the merge so its window holds it.
    await open(page, `/digests/${await stage.digest()}`, DIGEST_TEXT)
    await take.begin(screen)
    await say(take, `Next morning, the digest lists what merged overnight`)
    await pointAt(page, p, page.getByText(`shop#106`).first(), 60)
    await pause(1600)
    await say(take, `Four steps on their own. You answered one question`)
    await parkLike(page, p)
    await pause(1500)
    await take.readPrevious(LINGER_S)
    take.end()
  } finally {
    await take.stop([screen])
  }
}

if (import.meta.main) await makeVideo(VIDEO, stageStory, recordFlow)
