/// <reference lib="deno.ns" />
/**
 * Records the video of `/how-it-works/digest`, the morning digest and the nightly retro
 * (spy4x/ringmaster#661), and encodes it into `media/digest/` (see README.md beside this file).
 *
 * `deno task demo-video:digest` records and encodes; with `--encode` it only encodes the last take
 * again (`media/digest/.take/`, gitignored), after a change to `captions.vtt` or the music. The
 * stack, the showcase, the recording page, the take and the encode are the home video's
 * (`media/demo/recipe/stage.ts`); this file holds the story and its shots.
 */
import { expectOk, SHOWCASE_DIGEST } from "../../../e2e/fixtures/showcase.ts"
import { nextMorning } from "../../../e2e/fixtures/next-morning.ts"
import {
  clickLike,
  moveLike,
  parkLike,
  type Point,
  scrollLike,
} from "../../demo/recipe/human-mouse.ts"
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
  TIME_ZONE,
} from "../../demo/recipe/stage.ts"
import type { Page } from "playwright"

/** The video: `media/digest/`, its cards, and this script for `e2e:local`. */
const VIDEO = {
  out: new URL(`../`, import.meta.url).pathname.replace(/\/$/, ``),
  script: `media/digest/recipe/record.ts`,
  title: `Issuemill`,
  claim: `How it works: the retro and the digest`,
  /** The repository is private, so the end card names where the panel and its website live. */
  end: `antonshubin.com`,
  /** Served beside the other videos' files by one flat list of names (`routes/video/[file].ts`). */
  name: `retro-digest`,
  posterName: `retro-digest-poster`,
}

const DAY_MS = 24 * 60 * 60 * 1000
/** The digest goes out at 9:00, as the topic page says (`HiwDigest.digest1`). */
const NINE_AM_MS = 2 * 60 * 60 * 1000

/**
 * 9:00 in the browser's time zone `days` mornings before the last one that has passed, so the
 * newest digest is this morning's (yesterday's when it is not 9:00 yet).
 */
function morning(days: number): Date {
  const now = Date.now()
  // `nextMorning` is 07:00 on the day after the one it is given.
  const at = (back: number) =>
    new Date(nextMorning(new Date(now - (back + 1) * DAY_MS), TIME_ZONE).getTime() + NINE_AM_MS)
  const today = at(0).getTime() <= now ? 0 : 1
  return at(today + days)
}

/**
 * The lesson the retro wrote and the rule it changed, in place of the showcase's first retro line.
 * The reviewer's rule is the one the next run is seen to follow.
 */
const LESSON =
  `- Lesson: shop#86 merged with a broken dashboard chart. No browser test of its page ran.`
const RULE = `- New rule: the reviewer runs the browser tests of a changed page before it approves.`
/**
 * The spend against the limits. At 9:00 today's spend is the night's, so it is the summary's $12.10
 * (`SHOWCASE_DIGEST`).
 */
const SPEND = [
  `Spend`,
  `- Today: $12.10 of the $40 daily limit`,
  `- This week: 38% of the weekly usage limit, on pace`,
].join(`\n`)

/** This morning's digest: the showcase's, with the spend and the retro's lesson and rule. */
const DIGEST = {
  ...SHOWCASE_DIGEST,
  text: SHOWCASE_DIGEST.text
    .replace(`\n\nWhat the retro changed\n`, `\n\n${SPEND}\n\nWhat the retro changed\n${LESSON}\n`)
    .replace(
      `- The reviewer now runs the browser tests of a changed page before it approves.`,
      RULE,
    ),
}

/** The four digests before it, oldest last, so the list has a few mornings to show. */
const EARLIER = [
  { done: 3, summary: `Merged 3 issues overnight for $9.80. Nothing waits on you.` },
  { done: 5, summary: `Merged 5 issues overnight for $14.30. One question waits on you.` },
  { done: 2, summary: `Merged 2 issues overnight for $6.20. Nothing waits on you.` },
  { done: 4, summary: `Merged 4 issues overnight for $11.70. Nothing waits on you.` },
].map((digest) => ({ ...digest, text: `Merged overnight\n- ${digest.done} issues` }))

/**
 * The run after the retro: a made-up issue of the showcase's shop app that changes a page, so its
 * reviewer has a page's browser tests to run.
 */
const NEXT_RUN = {
  name: `lead-next-run`,
  project: `shop`,
  issue: `acme/shop#121`,
  // Short enough for one line, so the shot fits the whole page above the captions.
  title: `Monthly spending chart`,
  status: `running`,
  costMicros: 2_140_000,
  startedMinutesAgo: 18,
  minutes: 0,
  activity: `The reviewer is running the dashboard page's browser tests.`,
}
/** What the run wrote before the shot: the lesson in its brief, and its change. */
const NOTES_BEFORE = [
  `Brief's open lesson: run a changed page's browser tests before approving.`,
  `Added the monthly chart to the dashboard and its API.`,
]
/** What its reviewer writes on camera, following the retro's rule. */
const REVIEWED = `Reviewer: ran the dashboard page's 14 browser tests first. All passed. Approved.`
const APPROVED = `Approved after the dashboard's browser tests passed. Waiting for the checks.`

/** What the flow changes on the stack while it records. */
interface Stage {
  /** The id of this morning's digest. */
  digest: string
  /** The id of the {@link NEXT_RUN}. */
  next: string
  post: Post
}

/**
 * Off camera: ends the showcase's other running runs, puts five mornings of digests in place of
 * the showcase's one, and adds the {@link NEXT_RUN} with its first notes.
 */
async function stageStory(staging: Staging): Promise<Stage> {
  const { api, app, post } = staging
  await quietShowcase(staging)
  await post(`engine-digests/clear`, {})
  for (const [i, digest] of EARLIER.entries()) {
    await post(`engine-digest`, { ...digest, at: morning(EARLIER.length - i).toISOString() })
  }
  const made = await api.post(`${app}/api/test/engine-digest`, {
    data: { ...DIGEST, at: morning(0).toISOString() },
  })
  await expectOk(`engine-digest`, made)
  const digest = (await made.json() as { id: string }).id
  const response = await api.post(`${app}/api/test/engine-run`, { data: NEXT_RUN })
  await expectOk(`engine-run`, response)
  const next = (await response.json() as { id: string }).id
  await post(`engine-run/notes`, { id: next, notes: NOTES_BEFORE })
  return { digest, next, post }
}

/**
 * Glides the pointer just left of the line of the digest's text that starts with `line`. The text
 * is one paragraph, so a locator would point at its middle; a range finds the line itself.
 */
async function pointAtLine(page: Page, pointer: Point, line: string): Promise<void> {
  const box = await page.locator(DIGEST_TEXT).evaluate((p, line) => {
    const node = [...p.childNodes].find((n) => n.nodeType === 3 && n.textContent?.includes(line))
    if (!node) return null
    const range = document.createRange()
    const from = node.textContent!.indexOf(line)
    range.setStart(node, from)
    range.setEnd(node, from + line.length)
    const { x, y, height } = range.getClientRects()[0]
    return { x, y, height }
  }, line)
  if (!box) throw new Error(`the digest has no line "${line}"`)
  await moveLike(page, pointer, {
    x: Math.round(box.x - 28),
    y: Math.round(box.y + box.height / 2),
  })
}

const ROW = `[data-e2e=digests-row]`
const DIGEST_TEXT = `[data-e2e=digest-text]`
const ACTIVITY = `[data-e2e=engine-run-activity]`
const NOTES = `[data-e2e=engine-run-notes]`

/**
 * The flow on camera: the digests, newest first; this morning's, with what merged, what waits and
 * the spend; its retro section; and the next run's page, whose reviewer follows the new rule.
 */
async function recordFlow({ take, page, start, stage, poster }: Shoot<Stage>): Promise<void> {
  const runPath = `/runs/${stage.next}`
  const digestText = page.locator(DIGEST_TEXT)
  // Off camera: open every screen once, so a cold dev server compiles nothing on camera.
  await open(page, runPath, ACTIVITY)
  await open(page, `/digests/${stage.digest}`, DIGEST_TEXT)
  await open(page, `/digests`, ROW)
  await page.mouse.move(start.x, start.y)
  const p = { ...start }
  const screen = await take.watch(page, FRAME)
  try {
    // 1. The digests, one each morning, newest first.
    await pause(400)
    await take.begin(screen)
    await say(take, `Every morning, a digest of the night, newest first`)
    const newest = page.locator(ROW).first()
    await pointBeside(page, p, newest.locator(`[data-e2e=digests-row-meta]`), `left`)
    await pause(1400)
    await clickLike(page, p, newest.locator(`[data-e2e=digests-row-link]`))
    await take.within(ANSWER_S, () => digestText.waitFor({ timeout: 30_000 }))
    await parkLike(page, p)

    // 2. This morning's: what merged, what waits, the spend against the limits.
    await say(take, `What merged overnight, each with its pull request`)
    await pointAtLine(page, p, `- shop#88`)
    await pause(1600)
    await say(take, `What waits for you, and the spend against your limits`)
    await scrollLike(page, 150)
    await pointAtLine(page, p, `- Today: $12.10`)
    await pause(1800)

    // 3. The retro's section: the lesson it wrote and the rule it changed.
    await say(take, `Each night the retro reads the runs and writes the lesson`)
    await scrollLike(page, 200)
    await pointAtLine(page, p, `- Lesson: shop#86`)
    await pause(1800)
    await say(take, `And it changes the rule, so the mistake is not made again`)
    await pointAtLine(page, p, `- New rule:`)
    await pause(1800)
    await take.readPrevious(LINGER_S)
    take.end()

    // 4. The next run's page: its brief carries the lesson, and its reviewer follows the rule.
    await open(page, runPath, ACTIVITY)
    await jumpTo(page.getByRole(`heading`, { level: 1 }), 16)
    await take.begin(screen)
    await say(take, `The next run reads the lesson in its brief`)
    await pointBeside(page, p, page.getByText(NOTES_BEFORE[0]).first(), `left`)
    await pause(1600)
    await say(take, `Its reviewer runs the page's browser tests, then approves`)
    await stage.post(`engine-run/notes`, { id: stage.next, notes: [REVIEWED] })
    await stage.post(`engine-run/activity`, { id: stage.next, activity: APPROVED })
    await shows(take, page, NOTES, `All passed`)
    await pointBeside(page, p, page.getByText(`ran the dashboard page`).first(), `left`)
    await pause(1800)
    await say(take, `Five minutes each morning, and old mistakes stay fixed`)
    await parkLike(page, p)
    await pause(1500)
    await take.readPrevious(LINGER_S)
    take.end()
    // The poster: the reviewer following the retro's rule, without the pointer.
    await page.evaluate(`__demoPointerVisible(false)`)
    await page.screenshot({ path: poster })
    await page.evaluate(`__demoPointerVisible(true)`)
  } finally {
    await take.stop([screen])
  }
}

if (import.meta.main) await makeVideo(VIDEO, stageStory, recordFlow)
