/// <reference lib="deno.ns" />
/**
 * Records the video of `/how-it-works/limits`, a group's daily dollar limit, the weekly pace of
 * each Claude account and the Spend page (spy4x/issuemill#659), and encodes it into
 * `media/limits/` (see README.md beside this file).
 *
 * `deno task demo-video:limits` records and encodes; with `--encode` it only encodes the last
 * take again (`media/limits/.take/`, gitignored), after a change to `captions.vtt` or the music.
 * The stack, the showcase, the recording page, the take and the encode are the home video's
 * (`media/demo/recipe/stage.ts`); this file holds the story and its shots.
 */
import { SHOWCASE_ACCOUNTS, showcaseSpend } from "../../../e2e/fixtures/showcase.ts"
import { clickLike, parkLike, scrollLike } from "../../demo/recipe/human-mouse.ts"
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
  say,
  type Shoot,
  shows,
  type Staging,
} from "../../demo/recipe/stage.ts"

/** The video: `media/limits/`, its cards, and this script for `e2e:local`. */
const VIDEO = {
  out: new URL(`../`, import.meta.url).pathname.replace(/\/$/, ``),
  script: `media/limits/recipe/record.ts`,
  title: `Issuemill`,
  claim: `How it works: Limits and pace`,
  /** The repository is private, so the end card names where the panel and its website live. */
  end: `antonshubin.com`,
  /**
   * Served beside the other videos' files by one flat list of names (`routes/video/[file].ts`),
   * where the feature loop `limits` already has the plain name.
   */
  name: `limits-pace`,
  posterName: `limits-pace-poster`,
}

/**
 * The story, other than the other videos' runs and questions: a busy week ahead, so the owner
 * raises the group's daily limit from the showcase's $50 once, and one account's weekly use
 * catches up with the even pace of the week while the page is open.
 */
const NEW_LIMIT_USD = 60
/** The account whose reading moves on camera: the showcase's second, behind pace when staged. */
const CATCHING_UP = SHOWCASE_ACCOUNTS[1]
/** Its new weekly use in percent, past the even pace of the week at its reset. */
const CAUGHT_UP_WEEKLY = 62

/** What the flow changes on the stack while it records. */
interface Stage {
  post: Post
}

/** Off camera: nothing beyond the showcase, whose accounts all start behind pace. */
function stageStory({ post }: Staging): Promise<Stage> {
  return Promise.resolve({ post })
}

const GROUPS = `[data-e2e=limits-groups]`
const GROUP_SPENT = `[data-e2e=limits-group-spent]`
const GROUP_LIMIT = `[data-e2e^=limits-group-limit-]`
/** The toast that confirms the new limit and offers Undo (`group-limit-actions.ts`). */
const TOAST = `[data-e2e=group-limit-toast]`
const ACCOUNTS = `[data-e2e=limits-accounts]`
const ACCOUNT_ROW = `[data-e2e=limits-account-row]`
const PACE = `[data-e2e=limits-account-pace]`
const SPEND_KPIS = `[data-e2e=spend-kpis]`
const SPEND_DAILY = `[data-e2e=spend-daily]`

/**
 * The flow on camera: the group's limit and today's spend, the limit raised once, each account's
 * weekly pace with one catching up, and Spend's days under the limit line.
 */
async function recordFlow({ take, page, start, stage, poster }: Shoot<Stage>): Promise<void> {
  // Spend adds up imported sessions, which no development route writes: the showcase's read, at
  // the limit the video sets, as the screenshots serve it (`apps/mpa/screenshots/capture.ts`).
  // The page asks without a range, so the API's own read gives this month's.
  await page.route((url) => url.pathname === `/api/engine/spend`, async (route) => {
    const response = await route.fetch()
    const { range } = await response.json() as { range: { from: string; to: string } }
    const spend = showcaseSpend(range.from, range.to, new Date())
    return route.fulfill({ response, json: { ...spend, limitsUsd: NEW_LIMIT_USD } })
  })
  // Off camera: open every screen once, so a cold dev server compiles nothing on camera.
  await open(page, `/spend`, SPEND_DAILY)
  await open(page, `/limits`, GROUPS)
  await page.mouse.move(start.x, start.y)
  const p = { ...start }
  const screen = await take.watch(page, FRAME)
  try {
    // 1. Limits: the group's daily limit and today's spend against it.
    await jumpTo(page.locator(GROUPS), 24)
    await pause(400)
    await take.begin(screen)
    await say(take, `A daily dollar limit, and today's spend against it`)
    await pointBeside(page, p, page.locator(GROUP_SPENT).first(), `right`)
    await pause(1800)
    await say(take, `Once it is reached, no new run starts; a started run finishes`)
    await pause(1800)

    // 2. The limit raised once, as a person would: the amount, the new one, Enter.
    await say(take, `Set it once: click the amount, type the new one`)
    await clickLike(page, p, page.locator(`${GROUP_LIMIT} button`).first(), { scroll: false })
    const field = page.locator(`${GROUP_LIMIT} input`).first()
    await take.within(ANSWER_S, () => field.waitFor())
    await pause(500)
    // The field opens with the amount selected, so typing replaces it.
    await page.keyboard.type(String(NEW_LIMIT_USD), { delay: 90 })
    await pause(500)
    await page.keyboard.press(`Enter`)
    await shows(take, page, GROUP_SPENT, `$${NEW_LIMIT_USD}`)
    // The toast that confirms it reaches into the caption band: read, then closed by its ×.
    await pause(1200)
    const toast = page.locator(TOAST)
    await clickLike(page, p, toast.getByRole(`button`, { name: `Dismiss` }), {
      scroll: false,
    })
    await take.within(ANSWER_S, () => toast.waitFor({ state: `hidden` }))
    await parkLike(page, p)
    await say(take, `From now on, the queue stays under $${NEW_LIMIT_USD} a day by itself`)
    await pause(1600)
    await take.readPrevious(LINGER_S)
    take.end()

    // 3. Accounts: each one's weekly pace; one catches up with the week.
    await jumpTo(page.locator(ACCOUNTS), 24)
    await take.begin(screen)
    await say(take, `Each Claude account shows its weekly pace`)
    // A pace line spans its row, so the pointer stands at its start, next to the words.
    await pointBeside(page, p, page.locator(PACE).first(), `left`)
    await pause(1600)
    await say(take, `Behind pace: spare quota, so its work ranks first among equals`)
    await pause(1800)
    const row = page.locator(ACCOUNT_ROW).filter({ hasText: CATCHING_UP.projects[0] })
    const pace = row.locator(PACE)
    await pointBeside(page, p, pace, `left`)
    await stage.post(`engine-usage`, {
      account: CATCHING_UP.name,
      session: CATCHING_UP.session,
      weekly: CAUGHT_UP_WEEKLY,
      weeklyResetsInHours: CATCHING_UP.resets,
    })
    await take.within(ANSWER_S, () => row.locator(`${PACE}[data-state=on]`).waitFor())
    await say(take, `Once an account catches up with the week, it reads On pace`)
    await pause(1600)
    await say(take, `Pace only ranks the work; it never stops a run`)
    await parkLike(page, p)
    await pause(1500)
    await take.readPrevious(LINGER_S)
    take.end()

    // 4. Spend: merged changes per $100, and each day's cost under the limit line.
    await open(page, `/spend`, SPEND_DAILY)
    await take.begin(screen)
    await say(take, `Spend: how many changes merged for each $100`)
    await pointBeside(page, p, page.locator(SPEND_KPIS), `right`)
    await pause(1600)
    await say(take, `And what each day cost, under the limit line`)
    const chart = await page.locator(SPEND_DAILY).boundingBox()
    if (!chart) throw new Error(`Spend drew no daily chart`)
    await scrollLike(page, Math.max(0, Math.round(chart.y - 24)))
    await pause(1800)
    await say(take, `Set the ceiling once; the queue stays under it by itself`)
    await parkLike(page, p)
    await pause(1500)
    await take.readPrevious(LINGER_S)
    take.end()
    // The poster: Spend's days under the limit line, without the pointer.
    await page.evaluate(`__demoPointerVisible(false)`)
    await page.screenshot({ path: poster })
    await page.evaluate(`__demoPointerVisible(true)`)
  } finally {
    await take.stop([screen])
  }
}

if (import.meta.main) await makeVideo(VIDEO, stageStory, recordFlow)
