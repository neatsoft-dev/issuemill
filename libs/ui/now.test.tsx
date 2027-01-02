/**
 * Now, `NowScreen`, in a happy-dom page: the first line, the alarms and banners it shows and the
 * ones it leaves out, every empty, loading, error and offline state, "Show N more", and the row
 * cursor's keys.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { spy } from "@std/testing/mock"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import {
  type BannerFacts,
  type EngineOverview,
  needsYouCount,
  type OverviewBanner,
  type RunningRun,
  type Standstill,
  type WaitingRow,
} from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createFormatters } from "@spy4x/time/format"
import { ARABIC, ENGLISH, englishLeft, PSEUDO } from "./shell/i18n-testing.ts"
import { duration } from "./engine-overview-text.ts"
import { NO_BREAK_SPACE } from "./engine-parts.tsx"
import { NowScreen, type NowScreenProps } from "./now-screen.tsx"
import { age, dayAwareTime, firstLine } from "./now-text.ts"

const NOW = `2026-11-12T10:00:00.000Z`
const ago = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString()
const RUN_ID = `01900000-0000-7000-8000-000000000001`
const ASK_RUN = `01900000-0000-7000-8000-0000000000a1`

const running = (over: Partial<RunningRun> = {}): RunningRun => ({
  id: RUN_ID,
  name: `lead`,
  project: `shop`,
  mode: 3,
  title: `Crypto accounts valued at today's coin price`,
  parent: null,
  parentIssue: null,
  issue: `acme/shop#104`,
  status: `running`,
  startedAt: ago(27),
  endedAt: null,
  costMicros: 4_000_000,
  reviewRounds: null,
  ciWaitSec: null,
  note: `running tests`,
  noteAt: ago(12),
  ...over,
})

const waitingRow = (over: Partial<WaitingRow> = {}): WaitingRow => ({
  project: `ringmaster`,
  kind: `decision`,
  title: `Ship v2?`,
  url: null,
  issue: `acme/ringmaster#191`,
  runId: ASK_RUN,
  reason: ``,
  options: [],
  context: ``,
  since: ago(120),
  ask: true,
  pushedAt: null,
  askId: null,
  answer: null,
  ...over,
})

/** Now's answer, which holds the banner a project's page does not. */
type NowOverview = EngineOverview & { banner: OverviewBanner }

function overview(over: Partial<NowOverview> = {}): NowOverview {
  return {
    now: NOW,
    project: null,
    repo: null,
    projects: [`shop`, `ringmaster`],
    banner: {
      now: NOW,
      paused: null,
      todayMicros: 42_000_000,
      limitsUsd: 200,
      held: [],
    },
    kpis: {
      merged7: 8,
      cost7Micros: 250_000_000,
      merged30: 0,
      cost30Micros: 0,
      runsToday: 4,
      runningNow: 1,
      failed7: 0,
    },
    runs: null,
    running: [running()],
    anyLeadLimit: true,
    leadLimit: null,
    spend7Micros: null,
    account: null,
    review: null,
    waiting: { rows: [], checkedAt: ago(3), failures: [] },
    queue: null,
    ...over,
  }
}

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
  })
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

let root: HTMLElement | null = null

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  document.body.innerHTML = ``
  root = null
})

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` })

interface Calls {
  navigated: string[]
  opened: string[]
  retried: number
}

/** Renders Now with `props` over the defaults; a second call re-renders the same root. */
async function mount(
  props: Partial<NowScreenProps> = {},
  translator = ENGLISH,
  format = formats,
  beforePaint?: () => void,
): Promise<Calls> {
  const calls: Calls = { navigated: [], opened: [], retried: 0 }
  if (!root) {
    root = document.createElement(`div`)
    document.body.append(root)
  }
  await act(() => {
    render(
      <I18nContext.Provider value={translator}>
        <FormatContext.Provider value={format}>
          <NowScreen
            overview={overview()}
            failure={null}
            onRetry={() => calls.retried++}
            online
            connection="open"
            runHref={(id) => `/runs/${id}`}
            onOpenUrl={(url) => calls.opened.push(url)}
            navigate={(href) => calls.navigated.push(href)}
            onAnswerNext={() => {}}
            onOpenRow={() => {}}
            {...props}
          />
        </FormatContext.Provider>
      </I18nContext.Provider>,
      root!,
    )
    beforePaint?.()
  })
  return calls
}

const pageText = () => (document.body.textContent ?? ``).replace(/\s+/g, ` `)
const all = (e2e: string) => [...document.querySelectorAll(`[data-e2e="${e2e}"]`)]
const one = (e2e: string) => document.querySelector(`[data-e2e="${e2e}"]`)
/** The class of the Today bar's fill, which carries its tone. */
const barFill = () => one(`now-today`)?.querySelector(`[role="progressbar"] > div`)?.className

/** Groups held by their daily limit, as the server lists them. */
const NEATSOFT = {
  id: `01900000-0000-7000-8000-0000000000b1`,
  name: `NeatSoft`,
  limitUsd: 200,
  todayMicros: 200_000_000,
}
const PERSONAL = {
  id: `01900000-0000-7000-8000-0000000000b2`,
  name: `Personal`,
  limitUsd: 400,
  todayMicros: 410_000_000,
}

/** NeatSoft, standing still for three hours, as the server lists it. */
const standstill = (over: Partial<Standstill> = {}): Standstill => ({
  id: over.group?.id ?? NEATSOFT.id,
  group: { id: NEATSOFT.id, name: NEATSOFT.name },
  startedAt: ago(3 * 60),
  cause: `waits for acme/shop#5 to merge`,
  ceiling: false,
  redMains: [],
  ...over,
})

/** The page's one line of a group that stands still. */
const standstillLine = () => {
  expect(all(`now-standstill`)).toHaveLength(1)
  return one(`now-standstill`)!
}

/** Presses a key on `target`, as a keyboard with `code` under it would. */
async function press(
  key: string,
  code: string,
  init: { ctrlKey?: boolean } = {},
  target?: Element,
) {
  await act(() => {
    ;(target ?? document.body).dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        code,
        bubbles: true,
        cancelable: true,
        ...init,
      }) as unknown as Event,
    )
  })
}

const highlighted = () =>
  all(`now-running-row`).concat(all(`now-needs-row`)).findIndex((row) =>
    row.getAttribute(`aria-current`) === `true`
  )

describe(`Now's first line`, () => {
  it(`says nothing needs you and how many runs are working`, async () => {
    await mount({ overview: overview({ running: [running(), running({ id: ASK_RUN })] }) })
    expect(one(`now-first-line`)?.textContent).toBe(`Nothing needs you. 2 runs working.`)
  })

  it(`says "Nothing is running." once on an empty page, in Running now with its reason`, async () => {
    await mount({ overview: overview({ running: [] }) })
    expect(one(`now-first-line`)?.textContent).toBe(`Nothing needs you.`)
    expect(pageText().split(`Nothing is running.`).length - 1).toBe(1)
    expect(one(`now-nothing-running`)?.textContent).toBe(ENGLISH.t(`Now.nothingRunning`))
    await mount({ overview: overview({ running: [], anyLeadLimit: false }) })
    expect(pageText().split(`Nothing is running.`).length - 1).toBe(1)
    expect(pageText()).toContain(ENGLISH.t(`Now.noLiveProjects`))
  })

  it(`counts the things that need you, the same number the list and the rail show`, async () => {
    const rows = [waitingRow(), waitingRow({ since: ago(60) }), waitingRow({ since: ago(30) })]
    const data = overview({ waiting: { rows, checkedAt: ago(3), failures: [] } })
    await mount({ overview: data })
    expect(one(`now-first-line`)?.textContent).toBe(`3 things need you · 1 running`)
    expect(all(`now-needs-row`).length).toBe(needsYouCount(data))
    expect(pageText()).toContain(`Needs you · 3`)
    expect(
      firstLine(overview({ running: [], waiting: { ...data.waiting, rows: [rows[0]] } }), ENGLISH),
    ).toBe(`1 thing needs you`)
  })

  it(`counts each held group in the first line and the rail, but not in Needs you's title`, async () => {
    const data = overview({
      banner: { ...overview().banner, held: [NEATSOFT, PERSONAL] },
      waiting: { rows: [waitingRow()], checkedAt: ago(3), failures: [] },
    })
    await mount({ overview: data })
    expect(needsYouCount(data)).toBe(3)
    expect(one(`now-first-line`)?.textContent).toBe(`3 things need you · 1 running`)
    expect(pageText()).toContain(`Needs you · 1`)
    expect(firstLine(overview({ banner: { ...data.banner, held: [NEATSOFT] } }), ENGLISH))
      .toBe(`1 thing needs you · 1 running`)
  })

  it(`keeps an answered row listed but counts only the unanswered ones`, async () => {
    const answer = { id: ASK_RUN, kind: `done`, option: null, note: null, at: ago(5) } as const
    const rows = [waitingRow(), waitingRow({ since: ago(60), answer })]
    await mount({ overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) })
    expect(one(`now-first-line`)?.textContent).toBe(`1 thing needs you · 1 running`)
    expect(all(`now-needs-row`).length).toBe(2)
    expect(pageText()).toContain(`Needs you · 1`)
  })
})

describe(`Now's alarms`, () => {
  it(`raises no alarm when today's spend reaches the group limits' sum`, async () => {
    await mount({
      overview: overview({
        banner: { ...overview().banner, todayMicros: 200_000_000, limitsUsd: 200 },
      }),
    })
    expect(all(`now-alarm`).length).toBe(0)
    expect(all(`now-held`).length).toBe(0)
  })

  it(`raises one alarm for a held group, with what happens and Open Limits`, async () => {
    const calls = await mount({
      overview: overview({ banner: { ...overview().banner, held: [NEATSOFT] } }),
    })
    const [alarm] = all(`now-held`)
    expect(alarm.textContent).toContain(`⁨NeatSoft⁩ reached its $200 daily limit`)
    expect(alarm.textContent).toContain(ENGLISH.t(`Now.groupHeldBody`))
    const action = alarm.querySelector(`a`)!
    expect(action.textContent).toBe(`Open Limits`)
    expect(action.getAttribute(`href`)).toBe(`/limits`)
    expect(action.className.split(` `)).toContain(`min-h-11`)
    await act(() => action.click())
    expect(calls.navigated).toEqual([`/limits`])
  })

  it(`raises one alarm per held group, in the server's order by name, first`, async () => {
    await mount({
      overview: overview({
        banner: { ...overview().banner, held: [NEATSOFT, PERSONAL] },
        signIns: [{ id: RUN_ID, account: `Work`, name: `Weekly recording kit` }],
      }),
    })
    const held = all(`now-held`)
    expect(held.map((alarm) => alarm.textContent?.includes(`Personal`))).toEqual([false, true])
    expect(held[1].compareDocumentPosition(one(`now-alarm`)!) & 4).toBe(4)
  })

  it(`says how long each group has started nothing and why, as a warning that is no task (#919)`, async () => {
    await mount({
      overview: overview({
        banner: { ...overview().banner, held: [PERSONAL], paused: `deploy` },
        standstills: [
          standstill({ startedAt: ago(69 * 60 + 50) }),
          standstill({ group: { id: PERSONAL.id, name: `Personal` }, cause: `held: CPU` }),
        ],
      }),
    })
    expect(all(`now-standstill`)).toHaveLength(2)
    const [first, second] = all(`now-standstill`)
    expect(first.textContent).toBe(
      `⁨NeatSoft⁩ has started nothing for 69\u00a0hwaits for acme/shop#5 to merge`,
    )
    expect(second.textContent).toBe(`⁨Personal⁩ has started nothing for 3\u00a0hheld: CPU`)
    expect(all(`now-standstill`).flatMap((line) => [...line.querySelectorAll(`a`)])).toEqual([])
    // After the alarms, before the banners.
    expect([...one(`now-alarms`)!.children].map((child) => child.getAttribute(`data-e2e`)))
      .toEqual([`now-held`, `now-standstill`, `now-standstill`, `now-paused`])
  })

  it(`leaves the first line and "Needs you" as they are while a group stands still`, async () => {
    const still = overview({ standstills: [standstill()] })
    expect(needsYouCount(still)).toBe(needsYouCount(overview()))
    await mount()
    const before = one(`now-first-line`)!.textContent
    await mount({ overview: still })
    expect(all(`now-standstill`)).toHaveLength(1)
    expect(one(`now-first-line`)!.textContent).toBe(before)
  })

  it(`shows no line when no group stands still or the server is older`, async () => {
    for (const standstills of [[], undefined]) {
      await mount({ overview: overview({ standstills }) })
      expect(all(`now-standstill`)).toHaveLength(0)
      expect(one(`now-alarms`)).toBeNull()
    }
  })

  it(`links the overall ceiling to Runs, where the runs that must end are`, async () => {
    const calls = await mount({
      overview: overview({
        standstills: [
          standstill({ cause: `3 of 3 lead runs are active overall`, ceiling: true }),
        ],
      }),
    })
    const [link, ...others] = standstillLine().querySelectorAll(`a`)
    expect(others).toHaveLength(0)
    expect([link.textContent, link.getAttribute(`href`)]).toEqual([`Open Runs`, `/runs`])
    expect(link.className.split(` `)).toContain(`min-h-11`)
    await act(() => link.click())
    expect(calls.navigated).toEqual([`/runs`])
  })

  it(`links failed checks to the fix or default branch commits (#2521)`, async () => {
    await mount({
      overview: overview({
        standstills: [
          standstill({
            redMains: [{ repo: `acme/shop`, issue: `acme/shop#9` }, {
              repo: `acme/site`,
              issue: null,
            }],
          }),
        ],
      }),
    })
    const line = standstillLine()
    expect(line.textContent).toContain(`Checks failed on the default branch in ⁨acme/shop⁩.`)
    expect(line.textContent).toContain(`Checks failed on the default branch in ⁨acme/site⁩.`)
    expect([...line.querySelectorAll(`a`)].map((link) => link.getAttribute(`href`)))
      .toEqual([
        `https://github.com/acme/shop/issues/9`,
        `https://github.com/acme/site/commits`,
      ])
    const [link, commits] = line.querySelectorAll(`a`)
    expect(link.textContent).toBe(`Open the fix, ⁨shop#9⁩`)
    expect(link.className).toContain(`min-h-11`)
    expect(commits.textContent).toBe(`View default branch commits`)
    expect(commits.getAttribute(`aria-label`)).toBe(`View default branch commits, ⁨acme/site⁩`)
  })

  it(`keeps unsafe repository paths as text and ignores malformed fixes`, async () => {
    const unsafe = [
      `../site`,
      `acme/.`,
      `acme/..`,
      `acme/%2e%2e`,
      `acme/site/x`,
      `acme/site?x`,
      `https://example.com`,
    ]
    const redMains = [
      ...unsafe.map((repo) => ({ repo, issue: null })),
      { repo: `acme/web.v2`, issue: `acme/..#1` },
    ]
    await mount({ overview: overview({ standstills: [standstill({ redMains })] }) }, ARABIC)
    const line = standstillLine()
    for (const repo of unsafe) expect(line.textContent).toContain(repo)
    const links = line.querySelectorAll(`a`)
    expect(links).toHaveLength(1)
    expect(links[0].getAttribute(`href`)).toBe(`https://github.com/acme/web.v2/commits`)
    expect(line.textContent).toContain(`فشلت فحوصات الفرع الافتراضي في ⁨acme/web.v2⁩.`)
    expect(links[0].textContent).toBe(`عرض التزامات الفرع الافتراضي`)
    expect(links[0].getAttribute(`aria-label`)).toBe(`عرض التزامات الفرع الافتراضي, ⁨acme/web.v2⁩`)
  })

  it(`words the length in the reader's language and keeps the English cause in its own direction`, async () => {
    await mount({ overview: overview({ standstills: [standstill()] }) }, ARABIC)
    const line = standstillLine()
    expect(line.textContent).toContain(duration(3 * 3600, `ar`).replace(/\s/g, `\u00a0`))
    expect(line.textContent).not.toContain(`3\u00a0h`)
    expect(line.querySelector(`[dir="auto"]`)!.textContent).toBe(`waits for acme/shop#5 to merge`)
  })

  it(`keeps technical failures in Runs, even when a job has no issue (#1779)`, async () => {
    const run = { id: RUN_ID, project: `shop`, costMicros: 0, status: `failed`, startedAt: ago(60) }
    await mount({
      overview: overview({
        // A device's copy saved by an older server still has the banner's runs.
        banner: {
          ...overview().banner,
          runs: [{ ...run, issue: null }, { ...run, id: ASK_RUN, issue: `acme/shop#95` }],
        } as BannerFacts,
      }),
    })
    expect(all(`now-alarm`)).toHaveLength(0)
    expect(document.body.textContent).not.toContain(`attempt`)
  })

  it(`counts a sign-in once and links to the job that needs it`, async () => {
    const base = overview()
    const current = {
      ...base,
      signIns: [{ id: RUN_ID, account: `Work`, name: `Weekly recording kit` }],
    }
    const calls = await mount({ overview: current })
    expect(needsYouCount(current)).toBe(needsYouCount(base) + 1)
    const alarm = one(`now-alarm`)!
    expect(alarm.textContent).toContain(`Sign in to the ⁨Work⁩ account`)
    expect(alarm.textContent).toContain(`Weekly recording kit`)
    await act(() => alarm.querySelector(`a`)!.click())
    expect(calls.navigated).toEqual([`/runs/${RUN_ID}`])
  })

  it(`shows the lead's pause as a warning, not a red alarm, since this page cannot resume it`, async () => {
    await mount({
      overview: overview({ banner: { ...overview().banner, paused: `moving to a new server` } }),
    })
    expect(all(`now-alarm`).length).toBe(0)
    const [alarm] = all(`now-paused`)
    expect(alarm.textContent).toContain(`The lead is paused`)
    expect(alarm.textContent).toContain(`moving to a new server`)
    expect(alarm.querySelectorAll(`a, button`).length).toBe(0)
    expect(alarm.className).toContain(`warning`)
    expect(alarm.className).not.toContain(`danger`)
    expect(alarm.textContent).toContain(ENGLISH.t(`Now.pausedBody`))
  })

  it(`shows no pause banner while the lead runs`, async () => {
    await mount()
    expect(all(`now-paused`)).toEqual([])
  })

  it(`says when a timed pause resumes: the time alone today, the date and time on another day`, async () => {
    const paused = (pausedUntil: string) =>
      mount({
        overview: overview({ banner: { ...overview().banner, paused: `night`, pausedUntil } }),
      })
    const text = (e2e: string) => (one(e2e)?.textContent ?? ``).replace(/\s+/g, ` `).trim()
    await paused(`2026-11-12T18:30:00.000Z`)
    expect(text(`now-paused-until`)).toBe(`Resumes at 18:30.`)
    expect(one(`now-paused-until`)?.querySelector(`time`)?.getAttribute(`datetime`))
      .toBe(`2026-11-12T18:30:00.000Z`)
    expect(one(`now-paused`)?.textContent).not.toContain(ENGLISH.t(`Now.pausedBody`))
    await paused(`2026-11-13T09:00:00.000Z`)
    expect(text(`now-paused-until`)).toBe(
      `Resumes at ${formats.dateTime(`2026-11-13T09:00:00.000Z`)}.`,
    )
  })

  it(`#3528 says until when GitHub's requests are used up, and nothing while they are not`, async () => {
    const line = async (githubUntil: string | null) => {
      await mount({ overview: overview({ banner: { ...overview().banner, githubUntil } }) })
      return all(`now-banner`).map((e) => (e.textContent ?? ``).replace(/\s+/g, ` `).trim())
    }
    expect(await line(null)).toEqual([])
    expect(await line(`2026-11-12T18:30:00.000Z`)).toEqual([
      `GitHub requests are used up until 18:30. No pull request merges before then.`,
    ])
  })

  it(`puts the pause after the red alarms and before the other warnings`, async () => {
    await mount({
      overview: overview({
        banner: {
          ...overview().banner,
          paused: `moving to a new server`,
        },
        signIns: [{ id: RUN_ID, account: `Work`, name: `Weekly recording kit` }],
        waiting: { ...overview().waiting, checkedAt: ago(16) },
      }),
    })
    const order = [...(one(`now-alarms`)?.children ?? [])].map((e) => e.getAttribute(`data-e2e`))
    expect(order).toEqual([`now-alarm`, `now-paused`, `now-banner`])
  })

  it(`leaves out a costly run, the headless stalls and a stale transcript import`, async () => {
    await mount({
      overview: overview({
        banner: {
          ...overview().banner,
          runs: [{
            id: RUN_ID,
            issue: `acme/seed#1`,
            project: `seed`,
            status: `done`,
            startedAt: ago(30),
            costMicros: 150_000_000,
          }],
          stalls: [ago(10)],
          lastImport: ago(3 * 24 * 60),
        } as BannerFacts,
      }),
    })
    expect(one(`now-alarms`)?.outerHTML ?? null).toBeNull()
  })
})

describe(`Now's banners`, () => {
  it(`warns once the GitHub check is older than 15 minutes, not at 15`, async () => {
    using _time = new FakeTime(NOW)
    await mount({ overview: overview({ waiting: { rows: [], checkedAt: ago(15), failures: [] } }) })
    expect(all(`now-banner`).length).toBe(0)
    await mount({ overview: overview({ waiting: { rows: [], checkedAt: ago(16), failures: [] } }) })
    expect(all(`now-banner`).map((n) => n.textContent)).toEqual([
      `Last GitHub check: 09:44. The lead may have stopped, so this list may be out of date.`,
    ])
  })

  it(`names each repository the last check could not read`, async () => {
    const failures = [`acme/shop`, `acme/seed`].map((repo) => ({
      repo,
      at: ago(3),
      error: `502`,
    }))
    await mount({ overview: overview({ waiting: { rows: [], checkedAt: ago(3), failures } }) })
    expect(all(`now-banner`).map((n) => n.textContent)).toEqual([
      `Couldn't read GitHub for acme/shop. Its items may be missing.`,
      `Couldn't read GitHub for acme/seed. Its items may be missing.`,
    ])
  })
})

describe(`Now's rows`, () => {
  it(`links a running run to its page with its updated note age, a ticking time and its cost`, async () => {
    using time = new FakeTime(NOW)
    await mount()
    const [row] = all(`now-running-row`)
    expect(row.querySelector(`a`)?.getAttribute(`href`)).toBe(`/runs/${RUN_ID}`)
    expect(row.textContent).toContain(`Updated 12 min ago: running tests`)
    expect(row.textContent).toContain(`27 min`)
    expect(row.textContent).toContain(`$4.00`)
    expect(row.textContent).not.toContain(`Running`)
    expect(pageText()).toContain(`Running now · 1`)
    await act(() => time.tick(60_000))
    expect(row.textContent).toContain(`28 min`)
    expect(row.textContent).toContain(`Updated 13 min ago: running tests`)
  })

  it(`shows "Updated just now" for a note under a minute old or slightly in the future`, async () => {
    using _time = new FakeTime(NOW)
    await mount({
      overview: overview({
        running: [running({ noteAt: new Date(Date.parse(NOW) - 20_000).toISOString() })],
      }),
    })
    expect(one(`now-running-row`)?.textContent).toContain(`Updated just now: running tests`)
    await mount({
      overview: overview({
        running: [running({ noteAt: new Date(Date.parse(NOW) + 5_000).toISOString() })],
      }),
    })
    expect(one(`now-running-row`)?.textContent).toContain(`Updated just now: running tests`)
  })

  it(`shows clock time for a note when offline, with date when from another day`, async () => {
    using _time = new FakeTime(NOW)
    await mount({
      online: false,
      connection: `closed`,
      overview: overview({ running: [running({ noteAt: ago(12) })] }),
    })
    const expectedSameDay = `Updated at ${
      dayAwareTime(formats, ago(12), new Date(NOW))
    }: running tests`
    expect(one(`now-running-row`)?.textContent).toContain(expectedSameDay)
    const yesterday = ago(24 * 60 + 12)
    await mount({
      online: false,
      connection: `closed`,
      overview: overview({ running: [running({ noteAt: yesterday })] }),
    })
    const expectedPrevDay = `Updated at ${
      dayAwareTime(formats, yesterday, new Date(NOW))
    }: running tests`
    expect(one(`now-running-row`)?.textContent).toContain(expectedPrevDay)
  })

  it(`shows no second line for a cached running row with a note but no noteAt`, async () => {
    await mount({
      overview: overview({
        running: [running({ note: `stale cached note`, noteAt: undefined })],
      }),
    })
    expect(one(`now-running-row`)?.textContent).not.toContain(`stale cached note`)
    expect(one(`now-running-row`)?.textContent).not.toContain(`Updated`)
  })

  it(`omits the Running status label in Arabic too`, async () => {
    await mount({}, ARABIC)
    const [row] = all(`now-running-row`)
    expect(row.textContent).not.toContain(ARABIC.t(`RunStatus.running`))
    expect(row.textContent).not.toContain(`Running`)
    expect(row.textContent).toContain(`running tests`)
  })

  it(`writes every run's cost with cents, above $10 as below`, async () => {
    await mount({ overview: overview({ running: [running({ costMicros: 12_000_000 })] }) })
    expect(all(`now-running-row`)[0].textContent).toContain(`$12.00`)
    await mount({ overview: overview({ running: [running({ costMicros: 420_000 })] }) })
    expect(all(`now-running-row`)[0].textContent).toContain(`$0.42`)
  })

  it(`writes Spent today as Spend does: "$42 of $200", no percentage, named aloud`, async () => {
    await mount()
    const today = one(`now-today`)!
    expect(today.textContent).toContain(`Spent today`)
    expect(today.textContent).toContain(`$42 of $200`)
    expect(today.textContent).not.toContain(`%`)
    expect(today.querySelector(`[role="progressbar"]`)?.getAttribute(`aria-label`)).toBe(
      `Spent today, $42 of $200 group limits`,
    )
  })

  it(`keeps each sum of Spent today whole in Arabic, the translator isolating it`, async () => {
    await mount({}, ARABIC)
    const today = one(`now-today`)!
    expect(today.textContent).toContain(
      ARABIC.t(`SpentToday.value`, { used: `$42`, limit: `$200` }),
    )
    expect(today.textContent).toContain(`⁨$42⁩`)
    expect(today.querySelector(`[role="progressbar"]`)?.getAttribute(`aria-label`)).toBe(
      ARABIC.t(`SpentToday.barLabel`, { used: `$42`, limit: `$200` }),
    )
  })

  it(`ends the Today strip with a link to the daily digests that opens through the router`, async () => {
    const calls = await mount()
    const link = one(`now-today`)!.querySelector<HTMLElement>(`[data-e2e="now-digests"]`)!
    expect([link.textContent, link.getAttribute(`href`)]).toEqual([`Daily digests`, `/digests`])
    expect(one(`now-today`)!.lastElementChild?.contains(link)).toBe(true)
    await act(() => link.click())
    expect(calls.navigated).toEqual([`/digests`])
  })

  it(`links the weekly messages beside the daily digests, opened through the router`, async () => {
    const calls = await mount()
    const link = one(`now-weekly`)!
    expect([link.textContent, link.getAttribute(`href`)]).toEqual([`Weekly messages`, `/weekly`])
    expect(link.previousElementSibling?.getAttribute(`data-e2e`)).toBe(`now-digests`)
    await act(() => (link as HTMLElement).click())
    expect(calls.navigated).toEqual([`/weekly`])
  })

  it(`names the figure under the bar: "Group limits $200"`, async () => {
    await mount()
    expect(one(`now-group-limits`)?.textContent).toBe(`Group limits $200`)
    expect(one(`now-group-limits`)?.closest(`[data-e2e="now-today"]`)).not.toBeNull()
  })

  it(`keeps the bar neutral past the limits' sum while no group is held, with no "over"`, async () => {
    await mount({
      overview: overview({
        banner: { ...overview().banner, todayMicros: 212_000_000, limitsUsd: 200 },
      }),
    })
    const today = one(`now-today`)!
    expect(today.textContent).toContain(`$212 of $200`)
    expect(today.textContent).not.toContain(`over`)
    expect(today.textContent).not.toContain(`left`)
    expect(barFill()).toContain(`bg-primary`)
    expect(barFill()).not.toContain(`bg-danger`)
    // The fill stops at the end of the track.
    expect(today.querySelector(`[role="progressbar"]`)?.getAttribute(`aria-valuenow`)).toBe(
      `200000000`,
    )
  })

  it(`keeps the bar neutral with no group owning an account: no sum, no alarm`, async () => {
    await mount({
      overview: overview({ banner: { ...overview().banner, todayMicros: 0, limitsUsd: 0 } }),
    })
    expect(barFill() ?? `bg-primary`).not.toContain(`bg-danger`)
    expect(all(`now-held`).length).toBe(0)
    expect(one(`now-first-line`)?.textContent).toBe(`Nothing needs you. 1 run working.`)
  })

  it(`writes only "Spent today $20" with no group limit, the amount by its label: no "of $0", no bar, no sum line`, async () => {
    await mount({
      overview: overview({
        banner: { ...overview().banner, todayMicros: 20_000_000, limitsUsd: 0 },
      }),
    })
    const today = one(`now-today`)!
    expect(today.textContent).toContain(`Spent today⁨$20⁩`)
    const row = [...today.querySelectorAll(`p`)].find((p) => p.textContent === `Spent today⁨$20⁩`)
    expect(row?.className.split(` `)).not.toContain(`justify-between`)
    expect(today.textContent).not.toContain(` of `)
    expect(today.querySelector(`[role="progressbar"]`)).toBeNull()
    expect(one(`now-group-limits`)).toBeNull()
  })

  it(`gives the digests link a column of its own, not the ratio's, with or without a ratio`, async () => {
    await mount()
    const link = () => one(`now-today`)!.querySelector(`[data-e2e="now-digests"]`)!
    expect(one(`now-merged`)?.contains(link())).toBe(false)
    expect(link().parentElement?.parentElement).toBe(one(`now-today`))
    expect(link().parentElement?.className.split(` `)).toEqual(
      expect.arrayContaining([`sm:col-start-3`, `sm:row-start-1`]),
    )
    await mount({ overview: overview({ kpis: { ...overview().kpis!, merged7: 0 } }) })
    expect(one(`now-merged`)).toBeNull()
    expect(link().parentElement?.className.split(` `)).toEqual(
      expect.arrayContaining([`sm:col-start-3`, `sm:row-start-1`]),
    )
  })

  it(`draws the first line, then Today's spend, ratio and digests link, in that order`, async () => {
    await mount()
    const blocks = [`now-first-line`, `now-group-limits`, `now-merged`, `now-digests`]
    const drawn = document.querySelectorAll(blocks.map((name) => `[data-e2e="${name}"]`).join())
    expect([...drawn].map((block) => block.getAttribute(`data-e2e`))).toEqual(blocks)
  })

  it(`turns the bar red while a group is held, below the limits' sum too`, async () => {
    await mount({ overview: overview({ banner: { ...overview().banner, held: [NEATSOFT] } }) })
    expect(barFill()).toContain(`bg-danger`)
  })

  it(`writes a run's time as "1 h 27 min"`, async () => {
    using _time = new FakeTime(NOW)
    await mount({ overview: overview({ running: [running({ startedAt: ago(87) })] }) })
    expect(all(`now-running-row`)[0].textContent).toContain(`1 h 27 min`)
  })

  it(`stops the time while offline, at the moment of the last overview`, async () => {
    using time = new FakeTime(NOW)
    await mount({ online: false, connection: `closed` })
    await act(() => time.tick(5 * 60_000))
    expect(one(`now-running-row`)?.textContent).toContain(`27 min`)
  })

  it(`leaves out the note line of a run with no note`, async () => {
    await mount({ overview: overview({ running: [running({ note: null, noteAt: null })] }) })
    expect(one(`now-running-row`)?.textContent).not.toContain(`Updated`)
    expect(one(`now-running-row`)?.textContent).not.toContain(`Now:`)
  })

  it(`shows a row's kind, project, age and when it was pushed`, async () => {
    using _time = new FakeTime(NOW)
    const rows = [
      waitingRow({ kind: `manual`, project: `ts-libs`, since: ago(11 * 24 * 60) }),
      waitingRow({ pushedAt: ago(118) }),
    ]
    await mount({ overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) })
    const [manual, decision] = all(`now-needs-row`).map((row) => row.textContent)
    expect(manual).toContain(`Manual step`)
    expect(manual).toContain(`ts-libs`)
    expect(manual).toContain(`11 d`)
    expect(manual).not.toContain(`Pushed`)
    expect(decision).toContain(`2 h · Pushed 08:02`)
    expect([age(59_000), age(61 * 60_000)]).toEqual([`1 min`, `1 h`])
  })

  it(`leads a running row with its project and issue number, then the title, with full name on hover`, async () => {
    await mount({
      overview: overview({
        running: [running({ project: `very-long-repository-name`, issue: `o/shop#42` })],
      }),
    })
    const row = one(`now-running-row`)!
    const text = row.textContent!
    expect(text).toContain(`very-long-repository-name`)
    expect(text).toContain(`#42`)
    expect(text.indexOf(`very-long-repository-name`)).toBeLessThan(text.indexOf(`#42`))
    expect(text.indexOf(`#42`)).toBeLessThan(text.indexOf(`Crypto accounts`))
    const name = [...row.querySelectorAll(`span`)].find((s) =>
      s.textContent === `very-long-repository-name`
    )!
    expect(name.closest(`[title]`)?.getAttribute(`title`)).toBe(`very-long-repository-name`)
    expect(name.closest(`.text-muted`)).toBeNull()
    expect(row.querySelectorAll(`.text-muted`).length).toBeGreaterThan(0)
    for (const muted of row.querySelectorAll(`.text-muted`)) {
      expect(muted.textContent).not.toContain(`very-long-repository-name`)
    }
  })

  it(`truncates a long project name on the text element and not on the column`, async () => {
    await mount({ overview: overview({ running: [running({ issue: `o/shop#42` })] }) })
    const name = [...one(`now-running-row`)!.querySelectorAll(`span[dir="auto"]`)]
      .find((s) => s.textContent === `shop`)!
    expect(name.classList.contains(`truncate`)).toBe(true)
    expect(name.classList.contains(`max-w-[6.5rem]`)).toBe(true)
    expect(name.classList.contains(`sm:max-w-[10rem]`)).toBe(true)
  })

  it(`leads a running row with no issue with its project alone, no number`, async () => {
    await mount({
      overview: overview({ running: [running({ issue: null, title: null, mode: 1 })] }),
    })
    const row = one(`now-running-row`)!
    expect(row.textContent).toContain(`shop`)
    expect(row.textContent).toContain(`Read run`)
    expect(row.textContent).not.toContain(`#`)
  })

  it(`leads a Needs you row with its project and issue number, and keeps the project out of its meta`, async () => {
    const rows = [waitingRow({ project: `proj`, issue: `o/proj#42`, title: `Ship v2?` })]
    await mount({ overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) })
    const row = one(`now-needs-row`)!
    const text = row.textContent!
    expect(text).toContain(`proj #42`)
    expect(text.indexOf(`proj #42`)).toBeLessThan(text.indexOf(`Ship v2?`))
    const meta = row.querySelector(`.text-muted`)!
    expect(meta.textContent).not.toContain(`proj`)
    expect(meta.textContent).toContain(`2 h`)
  })

  it(`lets a Needs you row's title, not its project, give way from sm`, async () => {
    const rows = [waitingRow({ project: `proj`, issue: `o/proj#42`, title: `Ship v2?` })]
    await mount({ overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) })
    const title = [...one(`now-needs-row`)!.querySelectorAll(`span`)]
      .find((s) => s.textContent?.trim() === `Ship v2?`)!
    expect(title.classList.contains(`sm:flex-1`)).toBe(true)
  })

  it(`caps a Needs you row's kind and project at half the row, not the project at half of them`, async () => {
    const rows = [waitingRow({ project: `proj`, issue: `o/proj#42`, title: `Ship v2?` })]
    await mount({ overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) })
    const name = [...one(`now-needs-row`)!.querySelectorAll(`span`)]
      .find((s) => s.textContent === `proj`)!
    const label = name.parentElement!
    expect(label.classList.contains(`sm:max-w-[50%]`)).toBe(false)
    expect(label.parentElement!.classList.contains(`sm:max-w-[50%]`)).toBe(true)
    expect(label.parentElement!.classList.contains(`sm:shrink-0`)).toBe(true)
  })

  it(`keeps a running row free of the Running status badge`, async () => {
    await mount({ overview: overview({ running: [running({ issue: `o/shop#42` })] }) })
    const row = one(`now-running-row`)!
    expect(row.textContent).not.toContain(`Running`)
  })

  it(`leads a Needs you row with no issue with its project alone, no number`, async () => {
    const rows = [waitingRow({ project: `proj`, issue: null })]
    await mount({ overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) })
    const row = one(`now-needs-row`)!
    expect(row.textContent).toContain(`proj`)
    expect(row.textContent).not.toContain(`#`)
  })

  it(`tells two projects' issue #42 apart by name, not only by colour`, async () => {
    const rows = [
      waitingRow({ project: `shop`, issue: `o/shop#42` }),
      waitingRow({ project: `blog`, issue: `o/blog#42` }),
    ]
    await mount({ overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) })
    const [shop, blog] = all(`now-needs-row`).map((row) => row.textContent)
    expect(shop).toContain(`shop #42`)
    expect(blog).toContain(`blog #42`)
    expect(shop).not.toBe(blog)
  })

  it(`shows the first 10 rows, and Show N more reveals the rest with focus on the first of them`, async () => {
    const rows = Array.from(
      { length: 13 },
      (_, i) => waitingRow({ title: `Item ${i + 1}`, since: ago(200 - i) }),
    )
    await mount({ overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) })
    expect(all(`now-needs-row`).length).toBe(10)
    // The heading counts every row, not the 10 shown.
    expect(one(`now-needs-you`)?.querySelector(`h2`)?.textContent).toBe(`Needs you · 13`)
    const more = one(`now-show-more`) as unknown as HTMLElement
    expect(more.textContent).toBe(`Show 3 more`)
    await act(() => more.click())
    expect(all(`now-needs-row`).length).toBe(13)
    expect(one(`now-show-more`)?.outerHTML ?? null).toBeNull()
    const focused = document.activeElement
    expect(focused?.tagName).toBe(`BUTTON`)
    expect(focused?.closest(`[data-e2e="now-needs-row"]`)).toBe(all(`now-needs-row`)[10])
  })

  it(`has no Show more at exactly 10 rows`, async () => {
    const rows = Array.from({ length: 10 }, (_, i) => waitingRow({ since: ago(100 - i) }))
    await mount({ overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) })
    expect([all(`now-needs-row`).length, one(`now-show-more`)]).toEqual([10, null])
  })
})

describe(`Now's empty states`, () => {
  it(`shows merged per $100 only when something merged for some spend`, async () => {
    await mount()
    expect(one(`now-merged`)?.textContent).toBe(`Merged per $100, 7 days3.2 · 8 issues for $250.00`)
    const kpis = overview().kpis!
    await mount({ overview: overview({ kpis: { ...kpis, merged7: 0 } }) })
    expect(one(`now-merged`)?.outerHTML ?? null).toBeNull()
    await mount({ overview: overview({ kpis: { ...kpis, cost7Micros: 0 } }) })
    expect(one(`now-merged`)?.outerHTML ?? null).toBeNull()
  })

  it(`asks for a first project when there is none`, async () => {
    await mount({ overview: overview({ projects: [], running: [] }) })
    expect(pageText()).toContain(`No projects yet`)
    expect(pageText()).toContain(`Add a project so the lead can work on its issues.`)
    const add = [...document.querySelectorAll(`a`)].find((a) => a.textContent === `Add project`)
    expect(add?.getAttribute(`href`)).toBe(`/projects/new`)
    expect(one(`now-running`)?.outerHTML ?? null).toBeNull()
  })

  it(`says the lead checks the queue when nothing runs and a project is live`, async () => {
    await mount({ overview: overview({ running: [] }) })
    expect(one(`now-nothing-running`)?.textContent).toBe(ENGLISH.t(`Now.nothingRunning`))
    expect(pageText()).not.toContain(`Open projects`)
  })

  it(`offers Open projects when no project is live`, async () => {
    await mount({ overview: overview({ running: [], anyLeadLimit: false }) })
    expect(pageText()).toContain(ENGLISH.t(`Now.noLiveProjects`))
    const open = [...document.querySelectorAll(`a`)].find((a) => a.textContent === `Open projects`)
    expect(open?.getAttribute(`href`)).toBe(`/projects`)
  })

  it(`hides Needs you when nothing needs you; the first line says so`, async () => {
    await mount()
    expect(one(`now-needs-you`)?.outerHTML ?? null).toBeNull()
    expect(one(`now-first-line`)?.textContent).toContain(ENGLISH.t(`Now.nothingNeedsYou`))
  })
})

describe(`Now while loading, failing and offline`, () => {
  it(`shows nothing for 300 ms, then skeletons shaped like Now: first line, meter, rows`, async () => {
    using time = new FakeTime()
    await mount({ overview: null })
    expect(one(`now-loading`)?.children.length).toBe(0)
    await act(() => time.tick(299))
    expect(one(`now-loading`)?.children.length).toBe(0)
    await act(() => time.tick(1))
    expect(one(`now-loading`)?.children.length).toBe(1)
    expect([one(`now-skeleton-first-line`), one(`now-skeleton-today`)].includes(null)).toBe(false)
    expect(all(`now-skeleton-row`).length).toBe(5)
    // A row's skeleton is as tall as a real row: 44 px and up on a phone.
    expect(one(`now-skeleton-row`)?.className).toContain(`min-h-14`)
  })

  it(`cancels the skeleton timer when the read finishes early`, async () => {
    using time = new FakeTime()
    using scheduled = spy(globalThis, `setTimeout`)
    using cleared = spy(globalThis, `clearTimeout`)
    await mount({ overview: null })
    const timer = scheduled.calls.find(({ args }) => args[1] === 300)?.returned
    expect(timer).toBeDefined()
    await act(() => time.tick(299))
    await mount()
    expect(one(`now-loading`)).toBeNull()
    expect(cleared.calls.map(({ args }) => args[0])).toContain(timer)
  })

  it(`cancels the timer on leaving and waits a full 300 ms on return`, async () => {
    using time = new FakeTime()
    await mount({ overview: null })
    await act(() => time.tick(299))
    await act(() => render(null, root!))
    expect(time.next()).toBe(false)
    await mount({ overview: null })
    await act(() => time.tick(299))
    expect(one(`now-loading`)?.children.length).toBe(0)
    await act(() => time.tick(1))
    expect(one(`now-loading`)?.children.length).toBe(1)
  })

  it(`gives each section its own error with Try again when the server could not be reached`, async () => {
    const calls = await mount({ overview: null, failure: `unreachable` })
    const errors = all(`now-error`)
    expect(errors.map((e) => e.querySelector(`[role="alert"]`)?.textContent)).toEqual([
      `Couldn't load today's spend. Check your connection, then try again.`,
      `Couldn't load the runs going now. Check your connection, then try again.`,
      `Couldn't load what needs you. Check your connection, then try again.`,
    ])
    // A phone's touch target: 44 px tall below sm (ui-layout rule 8).
    for (const e of errors) expect(e.querySelector(`button`)?.className).toContain(`min-h-11`)
    await act(() => (errors[1].querySelector(`button`) as unknown as HTMLElement).click())
    expect(calls.retried).toBe(1)
  })

  it(`says the server refused, once and not the connection, when the read was refused`, async () => {
    const calls = await mount({ overview: null, failure: `refused` })
    const errors = all(`now-error`)
    expect(errors.map((e) => e.querySelector(`[role="alert"]`)?.textContent)).toEqual([
      ENGLISH.t(`Now.refused`),
    ])
    expect(pageText()).not.toContain(`Check your connection`)
    await act(() => (errors[0].querySelector(`button`) as unknown as HTMLElement).click())
    expect(calls.retried).toBe(1)
  })

  it(`spans the refusal's box across the column, its text at the start edge above Try again`, async () => {
    await mount({ overview: null, failure: `refused` })
    const box = one(`now-error`)!.querySelector(`[role="alert"]`)!.className.split(` `)
    expect(box).toEqual(
      expect.arrayContaining([`mx-0`, `max-w-none`, `self-stretch`, `text-start`]),
    )
    expect(box).not.toContain(`mx-auto`)
    expect(box).not.toContain(`text-center`)
    await mount({ failure: `refused` })
    expect(one(`now-error`)!.querySelector(`[role="alert"]`)!.className).toContain(`text-start`)
  })

  it(`keeps a 12-hour time and its AM whole in the offline and stale notices`, async () => {
    using _time = new FakeTime(NOW)
    const us = createFormatters({ locale: `en-US`, timeZone: `UTC` })
    const at = `2026-11-12T01:37:00.000Z`
    await mount({ readAt: at }, ENGLISH, us)
    expect(one(`now-offline`)?.textContent).toContain(`as of 1:37${NO_BREAK_SPACE}AM.`)
    await act(() => render(null, root!))
    await mount(
      {
        overview: overview({ waiting: { rows: [], checkedAt: ago(16), failures: [] } }),
      },
      ENGLISH,
      us,
    )
    expect(one(`now-banner`)?.textContent).toContain(`: 9:44${NO_BREAK_SPACE}AM.`)
  })

  it(`keeps the last overview with one error over it when a later read failed`, async () => {
    await mount({ failure: `unreachable` })
    expect(all(`now-error`).length).toBe(1)
    expect(one(`now-error`)?.querySelector(`button`)?.className).toContain(`min-h-11`)
    expect(all(`now-running-row`).length).toBe(1)
  })

  it(`shows what was running when the device went offline`, async () => {
    using _time = new FakeTime(NOW)
    await mount({ online: false, connection: `closed`, failure: `unreachable` })
    expect(one(`now-offline`)?.textContent).toBe(
      `Not live: showing what was running as of 10:00. Live updates resume once the server answers.`,
    )
    expect(all(`now-error`).length).toBe(0)
    expect(all(`now-running-row`).length).toBe(1)
  })

  it(`says what it shows is a copy, with the time it was taken, even while online`, async () => {
    using _time = new FakeTime(NOW)
    await mount({ readAt: ago(30) })
    expect(one(`now-offline`)?.textContent).toBe(
      `Not live: showing what was running as of 09:30. Live updates resume once the server answers.`,
    )
    expect(all(`now-error`).length).toBe(0)
    await mount({ readAt: null })
    expect(one(`now-offline`)).toBeNull()
  })

  it(`stops a running run's time on a copy shown online, so it does not tick`, async () => {
    using time = new FakeTime(NOW)
    await mount({ readAt: NOW })
    await act(() => time.tick(5 * 60_000))
    expect(one(`now-running-row`)?.textContent).toContain(`27 min`)
  })

  it(`says it is offline when it has nothing to show, in a solid card`, async () => {
    await mount({ overview: null, online: false, connection: `closed`, failure: `unreachable` })
    expect(one(`now-offline-empty`)?.textContent).toContain(ENGLISH.t(`Now.offlineEmpty`))
    expect(document.body.innerHTML).not.toContain(`border-dashed`)
    expect(all(`now-error`).length).toBe(0)
  })

  it(`says live updates paused while reconnecting, then Live again for a moment`, async () => {
    using time = new FakeTime()
    await mount({ connection: `reconnecting` })
    expect(one(`now-reconnecting`)?.textContent).toBe(`Live updates paused. Reconnecting…`)
    await mount({ connection: `open` })
    expect(one(`now-reconnecting`)?.outerHTML ?? null).toBeNull()
    expect(one(`now-live-again`)?.textContent).toBe(`Live again.`)
    await act(() => time.tick(4000))
    expect(one(`now-live-again`)?.outerHTML ?? null).toBeNull()
  })

  it(`never says Live again on a first connect`, async () => {
    await mount({ connection: `connecting` })
    await mount({ connection: `open` })
    expect(one(`now-live-again`)?.outerHTML ?? null).toBeNull()
    expect(one(`now-reconnecting`)?.outerHTML ?? null).toBeNull()
  })
})

describe(`dayAwareTime`, () => {
  it(`gives the time alone for a moment of the same day`, () => {
    expect(dayAwareTime(formats, `2026-11-12T09:30:00.000Z`, new Date(NOW))).toBe(`09:30`)
  })

  it(`names the date of a moment 2 minutes ago, before midnight`, () => {
    const now = new Date(`2026-11-12T00:01:00.000Z`)
    expect(dayAwareTime(formats, `2026-11-11T23:59:00.000Z`, now)).toBe(`11 Nov 2026, 23:59`)
  })

  it(`counts the day in the person's time zone, not in UTC`, () => {
    const vietnam = createFormatters({ locale: `en-GB`, timeZone: `Asia/Ho_Chi_Minh` })
    const now = new Date(`2026-11-12T17:30:00.000Z`)
    expect(dayAwareTime(vietnam, `2026-11-12T16:30:00.000Z`, now)).toBe(`12 Nov 2026, 23:30`)
  })
})

describe(`Now's times from another day`, () => {
  /** The device's clock a day after the overview's, as over a saved copy read the next morning. */
  const NEXT_DAY = `2026-11-13T08:00:00.000Z`
  const dated = (time: string) => time.replace(/ /g, NO_BREAK_SPACE)

  it(`names the date a copy from another day was taken`, async () => {
    using _time = new FakeTime(NEXT_DAY)
    await mount({ readAt: ago(30) })
    expect(one(`now-offline`)?.textContent).toBe(
      `Not live: showing what was running as of ${
        dated(`12 Nov 2026, 09:30`)
      }. Live updates resume once the server answers.`,
    )
  })

  it(`names the date in the Arabic copy notice`, async () => {
    using _time = new FakeTime(NEXT_DAY)
    await mount({ readAt: ago(30) }, ARABIC)
    expect(one(`now-offline`)?.textContent).toBe(
      ARABIC.t(`Now.offline`, { time: dated(`12 Nov 2026, 09:30`) }),
    )
  })

  it(`names the date of a saved copy's last GitHub check`, async () => {
    using _time = new FakeTime(NEXT_DAY)
    await mount({ overview: overview({ waiting: { rows: [], checkedAt: ago(16), failures: [] } }) })
    expect(one(`now-banner`)?.textContent).toBe(
      `Last GitHub check: ${
        dated(`12 Nov 2026, 09:44`)
      }. The lead may have stopped, so this list may be out of date.`,
    )
  })

  it(`names the date a row was pushed or answered on another day`, async () => {
    using _time = new FakeTime(NEXT_DAY)
    const rows = [
      waitingRow({ pushedAt: ago(118) }),
      waitingRow({
        runId: ASK_RUN,
        answer: { id: ASK_RUN, kind: `done`, option: `Ship today`, note: null, at: ago(28) },
      }),
    ]
    await mount({ overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) })
    const [pushed, answered] = all(`now-needs-row`).map((row) => row.textContent)
    expect(pushed).toContain(`Pushed 12 Nov 2026, 08:02`)
    expect(answered).toContain(`Answered: Ship today · 12 Nov 2026, 09:32`)
  })
})

describe(`Now's keys`, () => {
  const rows = [
    waitingRow({ url: `https://github.com/acme/ringmaster/issues/191#issuecomment-1` }),
    waitingRow({ kind: `blocked`, runId: null, issue: `acme/seed#7`, since: ago(60) }),
    waitingRow({
      kind: `outside`,
      runId: null,
      issue: null,
      url: `https://evil.example/x`,
      since: ago(30),
    }),
  ]
  const data = () => overview({ waiting: { rows, checkedAt: ago(3), failures: [] } })

  it(`keeps Enter and o on the selected question when a run starts`, async () => {
    await mount({ overview: { ...data(), running: [] } })
    await press(`j`, `KeyJ`)
    const handed: WaitingRow[] = []
    const calls = await mount({ overview: data(), onOpenRow: (row) => handed.push(row) })
    await press(`Enter`, `Enter`)
    await press(`o`, `KeyO`)
    expect(highlighted()).toBe(1)
    expect(handed).toEqual([rows[0]])
    expect(calls.opened).toEqual([rows[0].url])
  })

  it(`clears Enter and o when the selected question disappears until another pick`, async () => {
    await mount({ overview: data() })
    await press(`j`, `KeyJ`)
    await press(`j`, `KeyJ`)
    const handed: WaitingRow[] = []
    const calls = await mount({
      overview: overview({ waiting: { ...data().waiting, rows: rows.slice(1) } }),
      onOpenRow: (row) => handed.push(row),
    })
    await press(`Enter`, `Enter`)
    await press(`o`, `KeyO`)
    expect(highlighted()).toBe(-1)
    expect(handed).toEqual([])
    expect(calls.opened).toEqual([])
    await press(`j`, `KeyJ`)
    await press(`Enter`, `Enter`)
    expect(calls.navigated).toEqual([`/runs/${RUN_ID}`])
  })

  it(`highlights the third row when j j j arrives as soon as the rows appear`, async () => {
    await mount({ overview: null })
    await mount({ overview: data() }, ENGLISH, formats, () => {
      expect(all(`now-needs-row`).length).toBeGreaterThan(0)
      for (const _ of [1, 2, 3]) {
        window.document.body.dispatchEvent(
          new window.KeyboardEvent(`keydown`, { key: `j`, code: `KeyJ`, bubbles: true }),
        )
      }
    })
    expect(highlighted()).toBe(2)
  })

  it(`moves with j and k over the running and Needs you rows as one list`, async () => {
    await mount({ overview: data() })
    expect(highlighted()).toBe(-1)
    await press(`j`, `KeyJ`)
    await press(`j`, `KeyJ`)
    expect(highlighted()).toBe(1)
    await press(`k`, `KeyK`)
    expect(highlighted()).toBe(0)
  })

  it(`moves the cursor to the row focus lands in, so j j j then Tab leaves one highlighted row`, async () => {
    await mount({ overview: data() })
    const control = (index: number) =>
      all(`now-running-row`).concat(all(`now-needs-row`))[index]
        .querySelector(`a, button`) as unknown as HTMLElement
    await act(() => control(2).focus())
    expect(highlighted()).toBe(2)
    await act(() => control(2).blur())
    await press(`k`, `KeyK`)
    await press(`k`, `KeyK`)
    expect(highlighted()).toBe(0)
    await press(`j`, `KeyJ`)
    await press(`j`, `KeyJ`)
    await press(`j`, `KeyJ`)
    expect(highlighted()).toBe(3)
    // Tab from the top lands on the first row: the cursor follows it there.
    await act(() => control(0).focus())
    expect(highlighted()).toBe(0)
    expect(
      all(`now-running-row`).concat(all(`now-needs-row`)).filter((row) =>
        row.getAttribute(`aria-current`) === `true`
      ).length,
    ).toBe(1)
    await press(`j`, `KeyJ`)
    expect(highlighted()).toBe(1)
  })

  it(`moves the cursor to the row a click lands in, and sends no key press to do it`, async () => {
    await mount({ overview: data() })
    const keydowns: Event[] = []
    const listen = (event: Event) => keydowns.push(event)
    document.addEventListener(`keydown`, listen, true)
    // A click focuses the control it lands on (happy-dom's `click()` does not), then clicks it.
    const control = all(`now-needs-row`)[1].querySelector(`a, button`) as unknown as HTMLElement
    await act(() => control.focus())
    await act(() => control.click())
    document.removeEventListener(`keydown`, listen, true)
    expect(highlighted()).toBe(2)
    expect(keydowns).toEqual([])
  })

  it(`leaves the cursor alone on focus while the row keys are off`, async () => {
    await mount({ overview: data(), singleKeys: false })
    await act(() =>
      (one(`now-needs-row`)?.querySelector(`button`) as unknown as HTMLElement).focus()
    )
    expect(highlighted()).toBe(-1)
  })

  it(`matches the physical key, so j works on a Cyrillic layout`, async () => {
    await mount({ overview: data() })
    await press(`о`, `KeyJ`)
    expect(highlighted()).toBe(0)
  })

  it(`opens a run's page on Enter, and an answered row's run page or else GitHub`, async () => {
    const answer = { id: ASK_RUN, kind: `done`, option: null, note: null, at: ago(5) } as const
    const answered = rows.map((row) => ({ ...row, answer }))
    const calls = await mount({
      overview: overview({ waiting: { rows: answered, checkedAt: ago(3), failures: [] } }),
    })
    await press(`j`, `KeyJ`)
    await press(`Enter`, `Enter`)
    await press(`j`, `KeyJ`)
    await press(`Enter`, `Enter`)
    await press(`j`, `KeyJ`)
    await press(`Enter`, `Enter`)
    expect(calls.navigated).toEqual([`/runs/${RUN_ID}`, `/runs/${ASK_RUN}`])
    expect(calls.opened).toEqual([`https://github.com/acme/seed/issues/7`])
  })

  it(`opens a row with no run on GitHub in a new tab on a click, as Enter does`, async () => {
    const answer = { id: ASK_RUN, kind: `done`, option: null, note: null, at: ago(5) } as const
    const answered = rows.map((row) => ({ ...row, answer }))
    await mount({
      overview: overview({ waiting: { rows: answered, checkedAt: ago(3), failures: [] } }),
    })
    const [withRun, withoutRun] = all(`now-needs-row`).map((row) => row.querySelector(`a`))
    expect(withoutRun?.getAttribute(`href`)).toBe(`https://github.com/acme/seed/issues/7`)
    expect([withoutRun?.getAttribute(`target`), withoutRun?.getAttribute(`rel`)])
      .toEqual([`_blank`, `noopener noreferrer`])
    expect([withRun?.getAttribute(`target`), withRun?.getAttribute(`rel`)]).toEqual([null, null])
  })

  it(`opens the highlighted row on GitHub with o, and never an address off github.com`, async () => {
    const calls = await mount({ overview: data() })
    await press(`o`, `KeyO`)
    for (let i = 0; i < 4; i++) {
      await press(`j`, `KeyJ`)
      await press(`o`, `KeyO`)
    }
    expect(calls.opened).toEqual([
      `https://github.com/acme/shop/issues/104`,
      `https://github.com/acme/ringmaster/issues/191#issuecomment-1`,
      `https://github.com/acme/seed/issues/7`,
    ])
  })

  it(`does nothing for a key pressed in a field or with a modifier`, async () => {
    const calls = await mount({ overview: data() })
    const field = document.createElement(`input`)
    document.body.append(field)
    await press(`j`, `KeyJ`, {}, field)
    await press(`j`, `KeyJ`, { ctrlKey: true })
    expect(highlighted()).toBe(-1)
    await press(`j`, `KeyJ`)
    await press(`o`, `KeyO`, {}, field)
    await press(`Enter`, `Enter`, {}, field)
    expect([calls.opened, calls.navigated]).toEqual([[], []])
  })

  it(`turns the row keys off with the single-key switch`, async () => {
    const calls = await mount({ overview: data(), singleKeys: false })
    await press(`j`, `KeyJ`)
    await press(`o`, `KeyO`)
    expect([highlighted(), calls.opened.length]).toEqual([-1, 0])
  })
})

describe(`Now in another language`, () => {
  /**
   * A loaded Now with every part it can show: a held group and a sign-in, a timed pause, a stale
   * check and an unread repository, a running row with its note, and more "Needs you" rows than
   * fit, one of them pushed.
   */
  const loaded = () =>
    overview({
      banner: {
        ...overview().banner,
        held: [NEATSOFT],
        paused: `night`,
        pausedUntil: `2026-11-12T18:30:00.000Z`,
      },
      signIns: [{ id: RUN_ID, account: `shop`, name: `ringmaster` }],
      waiting: {
        rows: Array.from(
          { length: 12 },
          (_, i) => waitingRow({ title: `Item ${i + 1}`, since: ago(200 - i), pushedAt: ago(30) }),
        ),
        checkedAt: ago(16),
        failures: [{ repo: `acme/shop`, at: ago(3), error: `502` }],
      },
    })
  /** Each state Now can be in, as the props that put it there, in the order they are mounted. */
  const STATES: [string, Partial<NowScreenProps>][] = [
    [`loaded`, { overview: loaded() }],
    [`a pause with no end, and a refusal over the page`, {
      overview: overview({ banner: { ...overview().banner, paused: `night` } }),
      failure: `refused`,
    }],
    [`a failed read over the page`, { failure: `unreachable` }],
    [`nothing running`, { overview: overview({ running: [] }) }],
    [`no live projects`, { overview: overview({ running: [], anyLeadLimit: false }) }],
    [`no projects`, { overview: overview({ projects: [], running: [] }) }],
    [`offline with a copy`, { online: false, connection: `closed` }],
    [`offline with nothing`, { overview: null, online: false, connection: `closed` }],
    [`loading`, { overview: null }],
    [`unreachable`, { overview: null, failure: `unreachable` }],
    [`refused`, { overview: null, failure: `refused` }],
    [`reconnecting`, { connection: `reconnecting` }],
    [`live again`, { connection: `open` }],
  ]
  /** What Now shows as it is: names, titles, the repository, durations and money. */
  const DATA = [
    `NeatSoft`,
    `night`,
    `acme/shop`,
    `#95`,
    `#104`,
    `shop`,
    `ringmaster`,
    `running tests`,
    running().title!,
    /\bItem \d+\b/g,
    // A brand name, kept in every language (i18n/TRANSLATING.md).
    /\bGitHub\b/g,
    // Durations stay English until spy4x/ringmaster#539.
    /\b\d+ (sec|min|h|d)\b/g,
  ]

  for (const [name, translator] of [[`en-XA`, PSEUDO], [`Arabic`, ARABIC]] as const) {
    it(`leaves no English word in ${name} in any state, data and durations aside`, async () => {
      using _time = new FakeTime(NOW)
      const left: Record<string, string[]> = {}
      for (const [state, props] of STATES) {
        await mount(props, translator)
        const more = one(`now-show-more`) as unknown as HTMLElement | null
        // Before Show more, so its own words are checked; the rows it reveals are the same.
        left[state] = englishLeft(document.body, DATA)
        if (more) await act(() => more.click())
      }
      expect(left).toEqual(Object.fromEntries(STATES.map(([state]) => [state, []])))
      // Every part the loaded state promises was drawn, so the check above saw it.
      await mount(STATES[0][1], translator)
      expect([
        all(`now-held`).length,
        all(`now-alarm`).length,
        all(`now-paused-until`).length,
        all(`now-banner`).length,
        all(`now-show-more`).length,
        all(`now-merged`).length,
      ]).toEqual([1, 1, 1, 2, 1, 1])
    })
  }

  const firstLines = (translator: typeof ENGLISH) =>
    [0, 1, 3].flatMap((needs) =>
      [0, 1, 3].map((runs) =>
        firstLine(
          overview({
            running: Array.from({ length: runs }, (_, i) => running({ id: `${RUN_ID}${i}` })),
            waiting: {
              rows: Array.from({ length: needs }, (_, i) => waitingRow({ since: ago(100 - i) })),
              checkedAt: ago(3),
              failures: [],
            },
          }),
          translator,
        )
      )
    )

  it(`words the first line by each count, needing you and running, in English`, () => {
    expect(firstLines(ENGLISH)).toEqual([
      `Nothing needs you.`,
      `Nothing needs you. 1 run working.`,
      `Nothing needs you. 3 runs working.`,
      `1 thing needs you`,
      `1 thing needs you · 1 running`,
      `1 thing needs you · 3 running`,
      `3 things need you`,
      `3 things need you · 1 running`,
      `3 things need you · 3 running`,
    ])
  })

  it(`words the first line by each count in Arabic, with its one and few forms`, () => {
    const needs = (count: number) => ARABIC.t(`Now.needsYou`, { count })
    expect(firstLines(ARABIC)).toEqual([
      ARABIC.t(`Now.nothingNeedsYou`),
      ARABIC.t(`Now.nothingNeedsYouRunning`, { count: 1 }),
      ARABIC.t(`Now.nothingNeedsYouRunning`, { count: 3 }),
      needs(1),
      ARABIC.t(`Now.needsYouRunning`, { needs: needs(1), count: 1 }),
      ARABIC.t(`Now.needsYouRunning`, { needs: needs(1), count: 3 }),
      needs(3),
      ARABIC.t(`Now.needsYouRunning`, { needs: needs(3), count: 1 }),
      ARABIC.t(`Now.needsYouRunning`, { needs: needs(3), count: 3 }),
    ])
    // One and few are different words in Arabic, and neither is English.
    expect(needs(1)).toBe(`أمر واحد يحتاج إليك`)
    expect(needs(3)).toContain(`أمور تحتاج إليك`)
  })

  it(`writes the section titles and Show more by their counts in Arabic`, async () => {
    const rows = Array.from({ length: 13 }, (_, i) => waitingRow({ since: ago(200 - i) }))
    await mount(
      { overview: overview({ waiting: { rows, checkedAt: ago(3), failures: [] } }) },
      ARABIC,
    )
    expect(one(`now-running`)?.querySelector(`h2`)?.textContent).toBe(
      ARABIC.t(`Now.runningTitle`, { count: 1 }),
    )
    expect(one(`now-needs-you`)?.querySelector(`h2`)?.textContent).toBe(
      ARABIC.t(`Now.needsYouTitle`, { count: 13 }),
    )
    expect(one(`now-show-more`)?.textContent).toBe(ARABIC.t(`Now.showMore`, { count: 3 }))
  })

  it(`isolates a held group's name inside the English sentence, so any script keeps its order`, async () => {
    await mount({ overview: overview({ banner: { ...overview().banner, held: [NEATSOFT] } }) })
    expect(one(`now-held`)?.textContent).toContain(`⁨NeatSoft⁩ reached its $200 daily limit`)
  })
})

describe(`Now's group scope`, () => {
  const title = () => one(`now-title`)?.textContent
  const toggle = () => document.querySelector(`[data-e2e="now-all-groups"] button`)

  it(`reads plain "Now" with no group and no toggle when the view passes neither`, async () => {
    await mount()
    expect(title()).toBe(`Now`)
    expect(toggle()).toBeNull()
  })

  it(`names the group in the title, isolated, in the page header`, async () => {
    await mount({ group: `Marketing operations` })
    expect(title()).toBe(`Now · ⁨Marketing operations⁩`)
    expect(document.querySelectorAll(`h1`)).toHaveLength(1)
  })

  it(`reads "Now · All my groups" while the toggle is pressed, whatever group is named`, async () => {
    await mount({ group: `Marketing`, allGroups: { pressed: true, onToggle: () => {} } })
    expect(title()).toBe(`Now · All my groups`)
    expect(toggle()?.getAttribute(`aria-pressed`)).toBe(`true`)
  })

  it(`shows the toggle only when passed, unpressed, and presses it by click and by keyboard`, async () => {
    let presses = 0
    await mount({ group: `Marketing`, allGroups: { pressed: false, onToggle: () => presses++ } })
    expect(toggle()?.getAttribute(`aria-pressed`)).toBe(`false`)
    expect(toggle()?.textContent).toBe(`All my groups`)
    await act(() => (toggle() as unknown as HTMLElement).click())
    expect(presses).toBe(1)
    // A native button turns Enter and Space into a click; the screen adds no key handler of its own.
    expect(toggle()?.tagName).toBe(`BUTTON`)
    expect(toggle()?.getAttribute(`type`)).toBe(`button`)
  })

  it(`flips aria-pressed when the view passes the new state`, async () => {
    await mount({ allGroups: { pressed: false, onToggle: () => {} } })
    await mount({ allGroups: { pressed: true, onToggle: () => {} } })
    expect(toggle()?.getAttribute(`aria-pressed`)).toBe(`true`)
  })

  it(`writes the title in Arabic with the group name isolated`, async () => {
    await mount({ group: `Marketing` }, ARABIC)
    expect(title()).toBe(ARABIC.t(`Now.titleGroup`, { group: `⁨Marketing⁩` }))
  })
})
