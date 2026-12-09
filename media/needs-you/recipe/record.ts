/// <reference lib="deno.ns" />
/**
 * Records the video of `/how-it-works/needs-you`, a run that asks and an answer from a phone
 * (spy4x/ringmaster#660), and encodes it into `media/needs-you/` (see README.md beside this file).
 *
 * `deno task demo-video:needs-you` records and encodes; with `--encode` it only encodes the last
 * take again (`media/needs-you/.take/`, gitignored), after a change to `captions.vtt` or the music.
 * The stack, the showcase, the recording page, the take and the encode are the home video's
 * (`media/demo/recipe/stage.ts`); this file holds the story, its shots and the phone.
 */
import { expectOk } from "../../../e2e/fixtures/showcase.ts"
import { clickLike, parkLike, typeLike } from "../../demo/recipe/human-mouse.ts"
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
import type { FrameLocator, Locator, Page } from "playwright"

/** The video: `media/needs-you/`, its cards, and this script for `e2e:local`. */
const VIDEO = {
  out: new URL(`../`, import.meta.url).pathname.replace(/\/$/, ``),
  script: `media/needs-you/recipe/record.ts`,
  title: `Issuemill`,
  claim: `How it works: Needs you`,
  /** The repository is private, so the end card names where the panel and its website live. */
  end: `antonshubin.com`,
  /**
   * Served beside the other videos' files by one flat list of names (`routes/video/[file].ts`),
   * where the feature loop `needs-you` already has the plain name.
   */
  name: `needs-you-answer`,
  posterName: `needs-you-answer-poster`,
}

/**
 * The run the video follows: a made-up issue of the showcase's made-up shop app, other than the
 * one the `/how-it-works` video follows, since a visitor often plays both.
 */
const STORY = {
  name: `lead-needs-you`,
  project: `shop`,
  issue: `acme/shop#112`,
  title: `Let a user close their account`,
  status: `running`,
  costMicros: 1_320_000,
  startedMinutesAgo: 4,
  minutes: 0,
  activity: `Reading the issue and the account settings page.`,
}
/** What the run reports as it reaches the choice it leaves to the owner. */
const ASKING = `The issue does not say what happens to the data. Asking the owner.`
/** The question the run parks on, the option the owner taps and the note he adds. */
const ASK = {
  kind: `decision`,
  project: `shop`,
  issue: STORY.issue,
  question: `Close an account: delete its data at once or keep it 30 days?`,
  context: `The issue says "let a user close their account" but not what happens to their ` +
    `transactions.`,
  options: [
    { label: `Keep 30 days`, detail: `They can come back and find everything.` },
    { label: `Delete at once`, detail: `Nothing is kept, and there is no way back.` },
  ],
}
const PICKED = `Keep 30 days`
const NOTE = `Email them a day before deleting.`
const RESUMED = `Got the answer: keep 30 days, email a day before. Writing the clean-up job.`

/** What the flow changes on the stack while it records. */
interface Stage {
  /** The id of the {@link STORY} run. */
  story: string
  /** Opens the story's question on "Needs you". */
  ask: () => Promise<void>
  post: Post
}

/**
 * Off camera: ends the showcase's other running runs, so Now shows one run at work, and adds the
 * {@link STORY} run. Its question waits for its shot.
 */
async function stageStory(staging: Staging): Promise<Stage> {
  const { api, app, post } = staging
  await quietShowcase(staging)
  const response = await api.post(`${app}/api/test/engine-run`, { data: STORY })
  await expectOk(`engine-run`, response)
  const story = (await response.json() as { id: string }).id
  const ask = () => post(`engine-ask`, { ...ASK, runId: story })
  return { story, ask, post }
}

const NOW_ROW = `[data-e2e=now-running-row]`
const NEEDS_ROW = `[data-e2e=now-needs-row]`
const ACTIVITY = `[data-e2e=engine-run-activity]`
const ANSWERED = `[data-e2e=engine-run-answered]`
const STATUS = `[data-e2e=now-answer-status]`
/** The decision dock's announcer, as `stage.ts` hides it on the recording page. */
const DOCK_ANNOUNCE = `[data-e2e=decision-dock-announce]`

/**
 * The phone: the panel at a phone's width, 390 CSS px, in a same-origin frame of a page the
 * recording serves itself. The recording page stays 960×600, so the phone keeps the page's scale
 * (text as large as on the desktop shots) and sits centred, its bottom edge above the caption band
 * (the bottom 63 CSS px). A second browser page at 390 px would paint frames of another size,
 * which the take's one 1280×800 sequence cannot hold.
 */
const PHONE_PATH = `/__needs-you-phone`
const PHONE = `#phone`
const PHONE_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="dark">
<title>Issuemill on a phone</title>
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: #09090b }
  body { display: flex; justify-content: center; align-items: flex-start }
  .phone {
    margin-top: 6px; padding: 14px 10px 10px; border-radius: 44px;
    background: #18181b; box-shadow: 0 0 0 1px #3f3f46, 0 24px 60px #000c;
    transform: scale(0.74); transform-origin: top center;
  }
  .phone::before {
    content: ""; display: block; width: 72px; height: 5px; margin: -9px auto 4px;
    border-radius: 3px; background: #3f3f46;
  }
  iframe { display: block; width: 390px; height: 680px; border: 0; border-radius: 30px }
</style></head>
<body><div class="phone"><iframe id="phone" src="/" title="Issuemill on a phone"></iframe></div></body>
</html>`

/**
 * An init script for the phone's frame. The recording page's drawn pointer (`pointer.js`) lives in
 * the top page only, which hears no mouse event while the mouse is over a frame: the frame passes
 * each one up, moved into the top page's coordinates, so the pointer and its click marks follow.
 */
const PHONE_FRAME = `(() => {
  if (globalThis === globalThis.top || !frameElement) return
  // A phone's scrollbars take no room; the desktop's would narrow the 390 px page.
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(\`* { scrollbar-width: none !important }\`)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  for (const type of [\`mousemove\`, \`mousedown\`, \`mouseup\`]) {
    addEventListener(type, (e) => {
      if (!e.isTrusted) return
      // The phone is drawn scaled down, so a frame pixel is \`scale\` pixels of the top page.
      const box = frameElement.getBoundingClientRect()
      const scale = box.width / frameElement.offsetWidth
      top.dispatchEvent(new MouseEvent(type, {
        clientX: box.left + e.clientX * scale,
        clientY: box.top + e.clientY * scale,
      }))
    }, true)
  }
})()`

/**
 * An init script that keeps the app's service worker from registering on the recording page: a
 * worker answers every navigation with the app's shell, and Playwright's routes never see what it
 * answers, so {@link PHONE_PATH} would open Now instead of the phone. The registration never
 * settles, so the app waits on it quietly. The page is new when the flow starts, and the worker
 * is registered per browser context, so none is running yet.
 */
const NO_SERVICE_WORKER = `if (navigator.serviceWorker) {
  navigator.serviceWorker.register = () => new Promise(() => {})
}`

/** Opens the phone and waits until its Now page shows `ready`; the dock stays hidden there too. */
async function openPhone(page: Page, ready: string): Promise<FrameLocator> {
  await open(page, PHONE_PATH, PHONE)
  const phone = page.frameLocator(PHONE)
  await phone.locator(ready).first().waitFor({ timeout: 120_000 })
  await phone.locator(`body`).evaluate((body, selector) => {
    body.ownerDocument.querySelector(selector)?.parentElement?.style.setProperty(`display`, `none`)
    ;(body.ownerDocument.activeElement as HTMLElement | null)?.blur()
  }, DOCK_ANNOUNCE)
  return phone
}

/**
 * Fails unless `target` shows whole on the phone's screen. The answer panel grows past a short
 * screen and does not scroll, and a click on a target below the screen lands beside the phone
 * without a word, so the take would show an answer never typed.
 */
async function onPhone(page: Page, target: Locator): Promise<Locator> {
  const screen = await page.locator(PHONE).boundingBox()
  const box = await target.boundingBox()
  if (!screen || !box || box.y < screen.y || box.y + box.height > screen.y + screen.height) {
    throw new Error(
      `${target} is off the phone's screen (${JSON.stringify(box)} on ${
        JSON.stringify(screen)
      }): make the phone's frame taller in PHONE_PAGE`,
    )
  }
  return target
}

/**
 * The flow on camera: the run asks under "Needs you" on Now, the owner answers on his phone with
 * one tap and a note, and the run's page shows the answer and the run going on.
 */
async function recordFlow({ take, page, start, stage, poster }: Shoot<Stage>): Promise<void> {
  const runPath = `/runs/${stage.story}`
  await page.context().addInitScript(NO_SERVICE_WORKER)
  await page.context().addInitScript(PHONE_FRAME)
  await page.route(
    `**${PHONE_PATH}`,
    (route) => route.fulfill({ contentType: `text/html; charset=utf-8`, body: PHONE_PAGE }),
  )
  // Off camera: open every screen once, so a cold dev server compiles nothing on camera.
  await open(page, runPath, ACTIVITY)
  await openPhone(page, NOW_ROW)
  await open(page, `/`, NOW_ROW)
  await page.mouse.move(start.x, start.y)
  const p = { ...start }
  const screen = await take.watch(page, FRAME)
  try {
    // Now: the run reaches the choice and moves under "Needs you" with its question.
    await pause(400)
    await take.begin(screen)
    await say(take, `A run reaches a choice it should not make alone`)
    await pointBeside(page, p, page.locator(NOW_ROW).getByText(STORY.title).first(), `right`)
    await stage.post(`engine-run/activity`, { id: stage.story, activity: ASKING })
    await pause(1800)
    await stage.ask()
    const asked = page.locator(NEEDS_ROW).filter({ hasText: ASK.question }).first()
    await take.within(ANSWER_S, () => asked.waitFor({ timeout: 30_000 }))
    await say(take, `So it stops and asks under Needs you, instead of guessing`)
    await pointBeside(page, p, asked.getByText(ASK.question).first(), `right`)
    await pause(1600)
    await take.readPrevious(LINGER_S)
    take.end()

    // The phone: one tap opens the question, a note, one tap on an option sends both. A coarse
    // pointer, as a phone's, so the app hides its key hints there.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send(`Emulation.setTouchEmulationEnabled`, { enabled: true, maxTouchPoints: 1 })
    const phone = await openPhone(page, NEEDS_ROW)
    const mine = phone.locator(NEEDS_ROW).filter({ hasText: ASK.question }).first()
    await jumpTo(mine, 140)
    await take.begin(screen)
    await say(take, `You answer from your phone, wherever you are`)
    await pause(1200)
    await clickLike(page, p, mine, { scroll: false })
    const panel = phone.getByRole(`dialog`)
    await take.within(ANSWER_S, () => panel.getByText(ASK.question).first().waitFor())
    await parkLike(page, p)
    await say(take, `The question, with two options and what each one means`)
    await pause(1800)
    await say(take, `Add a short note, then one tap on an option sends both`)
    const note = panel.getByRole(`button`, { name: /^Add a note/ })
    await clickLike(page, p, await onPhone(page, note), { scroll: false })
    const field = panel.getByRole(`textbox`)
    await typeLike(page, p, await onPhone(page, field), NOTE, { scroll: false })
    await pause(700)
    const option = panel.getByRole(`button`, { name: new RegExp(`^${PICKED}`) })
    await clickLike(page, p, await onPhone(page, option), { scroll: false })
    await take.within(ANSWER_S, () => phone.locator(STATUS).first().waitFor({ timeout: 30_000 }))
    await parkLike(page, p)
    await pause(1400)
    await take.readPrevious(LINGER_S)
    take.end()
    await cdp.send(`Emulation.setTouchEmulationEnabled`, { enabled: false })
    await cdp.detach()

    // The run's page: the answer it got, and on the next tick its "Now" line moves on.
    await open(page, runPath, ACTIVITY)
    await page.locator(ANSWERED).first().waitFor({ timeout: 30_000 })
    await take.begin(screen)
    await say(take, `On the next tick, the run goes on with your answer`)
    await pause(800)
    await stage.post(`engine-run/activity`, { id: stage.story, activity: RESUMED })
    await shows(take, page, ACTIVITY, RESUMED)
    await pointBeside(page, p, page.locator(ACTIVITY), `left`)
    await pause(1600)
    await say(take, `Its page shows the answer it got: ${PICKED}`)
    await pointBeside(page, p, page.locator(ANSWERED).first(), `left`)
    await pause(1600)
    await say(take, `Runs ask instead of guessing, and you answer in one line`)
    await parkLike(page, p)
    await pause(1500)
    await take.readPrevious(LINGER_S)
    take.end()
    // The poster: the run going on with the answer, without the pointer.
    await page.evaluate(`__demoPointerVisible(false)`)
    await page.screenshot({ path: poster })
    await page.evaluate(`__demoPointerVisible(true)`)
  } finally {
    await take.stop([screen])
  }
}

if (import.meta.main) await makeVideo(VIDEO, stageStory, recordFlow)
