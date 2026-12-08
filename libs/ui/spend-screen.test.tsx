/**
 * Spend, `SpendScreen`, in a happy-dom page: today against the group limits' sum and the key
 * figures, the month's chart with its table of numbers, the ranked sections and time lost, a section
 * with no rows left out, the month keys, and the loading, error, empty, stale and offline states.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import type { EngineSpend } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createFormatters, type Formatters } from "@spy4x/time/format"
import { type Period, PeriodUnit } from "@spy4x/time/period"
import { NO_BREAK_SPACE } from "./engine-parts.tsx"
import { perHundredText, SPEND_TEXT, SpendScreen, type SpendScreenProps } from "./spend-screen.tsx"
import { parseBudget } from "./budget-field.tsx"
import { ARABIC, ENGLISH } from "./i18n-testing.ts"
import { SKELETON_DELAY_MS } from "./now-text.ts"

const NOW = `2026-11-12T05:00:00.000Z`
const NOVEMBER: Period = { from: `2026-11-01`, to: `2026-11-30`, unit: PeriodUnit.Month }
const OCTOBER: Period = { from: `2026-10-01`, to: `2026-10-31`, unit: PeriodUnit.Month }
const DAYS = [`2026-11-01`, `2026-11-02`, `2026-11-03`]

const SPEND: EngineSpend = {
  now: NOW,
  timeZone: `Asia/Ho_Chi_Minh`,
  range: { from: NOVEMBER.from, to: NOVEMBER.to },
  empty: false,
  todayMicros: 42_000_000,
  limitsUsd: 200,
  held: [],
  lastImport: `2026-11-12T04:58:00.000Z`,
  kpis: {
    merged7: 8,
    cost7Micros: 250_000_000,
    merged30: 0,
    cost30Micros: 0,
    runsToday: 3,
    runningNow: 1,
    failed7: 2,
  },
  daily: {
    days: DAYS,
    kinds: {
      headless: [10_000_000, 0, 5_500_000],
      interactive: [1_000_000, 2_000_000, 3_000_000],
    },
  },
  byProject: [{ project: `shop`, micros: 90_000_000, sessions: 4 }, {
    project: `seed`,
    micros: 12_000_000,
    sessions: 2,
  }],
  slowSteps: [{ tool: `Bash`, project: `shop`, run: `run #49`, sec: 120, failed: false }],
  timeLost: [
    { label: `CI wait`, note: `Waited on CI.`, minutes: 3, tokens: 5100, micros: 330_000 },
    { label: `Docs`, note: `docs detail`, minutes: 1.5, tokens: null, micros: null },
  ],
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

const english = createFormatters({ locale: `en-GB`, timeZone: `UTC` })
const arabic = createFormatters({ locale: `ar-EG`, timeZone: `UTC` })

interface Calls {
  periods: Period[]
  retried: number
}

async function mount(
  props: Partial<SpendScreenProps> = {},
  format: Formatters = english,
  translator = ENGLISH,
): Promise<Calls> {
  const calls: Calls = { periods: [], retried: 0 }
  root = document.createElement(`div`)
  document.body.append(root)
  await act(() =>
    render(
      <I18nContext.Provider value={translator}>
        <FormatContext.Provider value={format}>
          <SpendScreen
            spend={SPEND}
            error={null}
            online
            period={NOVEMBER}
            onPeriodChange={(period) => calls.periods.push(period)}
            now={new Date(NOW)}
            timeZone="Asia/Ho_Chi_Minh"
            onRetry={() => calls.retried++}
            {...props}
          />
        </FormatContext.Provider>
      </I18nContext.Provider>,
      root!,
    )
  )
  return calls
}

const one = (e2e: string) => document.querySelector(`[data-e2e="${e2e}"]`)
const text = (e2e: string) => one(e2e)?.textContent ?? null
/** The class of the Spent today bar's fill, which carries its tone. */
const fill = () => one(`spend-figures`)?.querySelector(`[role="progressbar"] > div`)?.className
const headings = () => [...document.querySelectorAll(`h2`)].map((h) => h.textContent)

async function press(key: string, code: string) {
  await act(() => {
    document.body.dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        code,
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    )
  })
}

describe(`Spend's figures`, () => {
  it(`reads today against the group limits' sum as "$42 of $200", with no percentage`, async () => {
    await mount()
    expect(document.querySelector(`h1`)?.textContent).toBe(SPEND_TEXT.title)
    expect(text(`spend-figures`)).toContain(`Spent today`)
    expect(text(`spend-figures`)).toContain(`$42 of $200`)
    expect(text(`spend-figures`)).not.toContain(`%`)
    // With a limit the figure keeps the far edge, above the bar's end.
    expect(one(`spend-figures`)!.querySelector(`p`)!.className).toContain(`justify-between`)
  })

  it(`keeps the bar neutral past the group limits' sum while no group is held, with no "over"`, async () => {
    await mount({ spend: { ...SPEND, todayMicros: 250_000_000 } })
    expect(text(`spend-figures`)).toContain(`$250 of $200`)
    expect(text(`spend-figures`)).not.toContain(`over`)
    expect(fill()).toContain(`bg-primary`)
  })

  it(`writes only "Spent today $20" with no group limit, the amount by its label: no "of $0", no bar, no sum line`, async () => {
    await mount({ spend: { ...SPEND, todayMicros: 20_000_000, limitsUsd: 0 } })
    expect(text(`spend-figures`)).toContain(`Spent today⁨$20⁩`)
    // The amount sits right after its label, not pushed to the column's far edge.
    const row = one(`spend-figures`)!.querySelector(`p`)!
    expect(row.textContent).toBe(`Spent today⁨$20⁩`)
    expect(row.className.split(` `)).not.toContain(`justify-between`)
    expect(row.className.split(` `)).toEqual(
      expect.arrayContaining([`flex-wrap`, `items-baseline`, `gap-x-2`]),
    )
    expect(text(`spend-figures`)).not.toContain(` of `)
    expect(one(`spend-figures`)?.querySelector(`[role="progressbar"]`)).toBeNull()
    expect(one(`spend-group-limits`)).toBeNull()
  })

  it(`turns the bar red while a group is held`, async () => {
    const held = { id: `01900000-0000-7000-8000-0000000000b1`, name: `NeatSoft` }
    await mount({ spend: { ...SPEND, held: [{ ...held, limitUsd: 100, todayMicros: 1e8 }] } })
    expect(fill()).toContain(`bg-danger`)
  })

  it(`links All limits under the group limits' sum to Limits, in a finger-sized target`, async () => {
    const navigated: string[] = []
    await mount({ navigate: (href) => navigated.push(href) })
    const link = one(`spend-limits-link`) as HTMLAnchorElement | null
    const limits = one(`spend-group-limits`)
    expect(link?.closest(`[data-e2e="spend-figures"]`)).not.toBeNull()
    // Under the sum: the sum comes first in the page's order.
    expect(limits!.compareDocumentPosition(link!) & 4).toBe(4) // DOCUMENT_POSITION_FOLLOWING
    expect(link?.textContent).toBe(`All limits`)
    expect(link?.getAttribute(`href`)).toBe(`/limits`)
    expect(link?.className.split(` `)).toEqual(
      expect.arrayContaining([`min-h-11`, `sm:min-h-9`, `inline-flex`, `items-center`, `text-sm`]),
    )
    await act(() => (link as unknown as HTMLElement).click())
    expect(navigated).toEqual([`/limits`])
  })

  it(`lays the three figure cards out as two and one wide on a phone, three in a row from sm`, async () => {
    await mount()
    const grid = one(`spend-kpis`)!
    expect(grid.className.split(` `)).toEqual(
      expect.arrayContaining([`grid-cols-2`, `sm:grid-cols-3`]),
    )
    expect(grid.getAttribute(`style`)).toBeNull()
    const cards = [...grid.children]
    expect(cards.length).toBe(3)
    expect(cards[2].className.split(` `)).toEqual(
      expect.arrayContaining([`col-span-2`, `sm:col-span-1`]),
    )
  })

  it(`gives merged per $100 over 7 days as "3.2" with "8 issues for $250", and a dash for $0`, async () => {
    await mount()
    const figures = text(`spend-figures`)!
    expect(figures).toContain(`3.2`)
    expect(figures).toContain(`8 issues for $250`)
    expect(figures).toContain(`Merged per $100, last 30 days–${SPEND_TEXT.noMerged}`)
    expect(figures).toContain(`Failed runs, last 7 days2`)
  })

  it(`never divides by zero, and words one issue in the singular`, () => {
    expect(perHundredText(0, 0, english)).toEqual({ value: `–`, sub: SPEND_TEXT.noMerged })
    expect(perHundredText(3, 0, english)).toEqual({ value: `–`, sub: SPEND_TEXT.noMerged })
    expect(perHundredText(0, 50_000_000, english)).toEqual({ value: `–`, sub: SPEND_TEXT.noMerged })
    expect(perHundredText(1, 50_000_000, english)).toEqual({ value: `2.0`, sub: `1 issue for $50` })
    expect(perHundredText(2, 50_000_000, english)).toEqual({
      value: `4.0`,
      sub: `2 issues for $50`,
    })
  })

  it(`decides the word on the count, not its text, under an Arabic formatter`, async () => {
    // Egyptian Arabic writes Arabic-Indic digits ("١"), so a count's text is never "1".
    expect(arabic.number(1)).toBe(`١`)
    const one = perHundredText(1, 50_000_000, arabic)
    expect(one.value).toBe(new Intl.NumberFormat(`ar-EG`, { minimumFractionDigits: 1 }).format(2))
    expect(one.sub).toBe(`${new Intl.NumberFormat(`ar-EG`).format(1)} issue for $50`)
    expect(perHundredText(2, 50_000_000, arabic).sub).toBe(
      `${new Intl.NumberFormat(`ar-EG`).format(2)} issues for $50`,
    )
    await mount({}, arabic)
    expect(text(`spend-figures`)).toContain(
      `${new Intl.NumberFormat(`ar-EG`).format(8)} issues for`,
    )
  })
})

describe(`Spend's month`, () => {
  it(`names the month in the app's locale, in the stepper and in the chart's name`, async () => {
    const november = new Intl.DateTimeFormat(`ar-EG`, { month: `long`, year: `numeric` })
      .format(new Date(`2026-11-15T00:00:00Z`))
    await mount({}, arabic)
    const shown = document.querySelector(`[role="group"] [aria-live="polite"]`)
    expect(shown?.textContent).toBe(november)
    expect(one(`spend-daily`)!.querySelector(`[aria-label]`)?.getAttribute(`aria-label`))
      .toContain(`Spend per day in ${november}`)
  })

  it(`names the session kinds in Arabic in the daily section`, async () => {
    await mount({}, arabic, ARABIC)
    const daily = text(`spend-daily`)
    expect(daily).toContain(ARABIC.t(`SessionKind.headless`))
    expect(daily).toContain(ARABIC.t(`SessionKind.interactive`))
    expect(daily).not.toContain(`Headless`)
    expect(daily).not.toContain(`Interactive`)
  })

  it(`names the chart for the month and keeps its numbers in a closed table`, async () => {
    await mount()
    const chart = one(`spend-daily`)!.querySelector(`[aria-label]`)
    expect(chart?.getAttribute(`aria-label`)).toMatch(
      /^Spend per day in November 2026, by kind of session\b/,
    )
    expect(text(`spend-daily`)).toContain(`Group limits $200`)
    const details = one(`spend-daily-numbers`) as unknown as HTMLDetailsElement
    expect(details.open).toBe(false)
    // A flex summary loses its marker, so a chevron shows that it opens.
    expect(details.querySelector(`summary svg[aria-hidden="true"]`)).not.toBeNull()
    const table = details.querySelector(`table`)!
    expect([...table.querySelectorAll(`thead th`)].map((th) => th.textContent)).toEqual([
      `Day`,
      `Interactive`,
      `Headless`,
    ])
    expect([...table.querySelectorAll(`tbody tr`)].map((tr) => tr.textContent)).toEqual([
      `1 Nov$1.00$10`,
      `2 Nov$2.00$0`,
      `3 Nov$3.00$5.50`,
    ])
  })

  it(`draws the group limits' sum as a line on the daily chart`, async () => {
    await mount()
    expect(one(`spend-daily`)!.querySelector(`[data-chart-reference]`)).not.toBeNull()
    expect(text(`spend-daily`)).toContain(`Group limits $200`)
  })

  it(`draws no group limits line on the daily chart with no group limit`, async () => {
    await mount({ spend: { ...SPEND, limitsUsd: 0 } })
    expect(one(`spend-daily`)!.querySelector(`[data-chart-reference]`)).toBeNull()
    expect(text(`spend-daily`)).not.toContain(`Group limits`)
  })

  it(`plots each day's micros as dollars on the group limits' scale`, async () => {
    await mount()
    // Interactive's $1, $2 and $3, on the 0–$240 scale a $200 sum of limits sets.
    expect(one(`spend-daily`)!.querySelector(`svg path`)?.getAttribute(`d`))
      .toBe(`M0.0,995.8 L500.0,991.7 L1000.0,987.5`)
  })

  it(`ranks spend by project and the slowest steps, keeps time lost closed, its phone line only for tokens or cost`, async () => {
    await mount()
    expect(headings()).toEqual([`Spend per day`, `Spend by project`, `Slowest steps`, `Time lost`])
    expect(text(`spend-by-project`)).toContain(`shop`)
    // Each cost whole: $90 then 4 sessions, $12 then 2.
    expect(text(`spend-by-project`)).toMatch(/shopSessions 4\$904seedSessions 2\$122$/)
    expect(text(`spend-slow-steps`)).toContain(`shop · run #49`)
    const lost = one(`spend-time-lost`) as unknown as HTMLDetailsElement
    expect(lost.open).toBe(false)
    expect(lost.querySelector(`summary svg[aria-hidden="true"]`)).not.toBeNull()
    expect([...lost.querySelectorAll(`tbody tr`)].map((tr) => tr.textContent)).toEqual([
      `CI waitWaited on CI.Tokens 5,100 · Cost $0.333 min5,100$0.33`,
      `Docsdocs detail2 min––`,
    ])
    // A row with neither tokens nor cost has no phone line for them.
    expect(lost.querySelectorAll(`[data-e2e="spend-time-lost-meta"]`)).toHaveLength(1)
  })

  it(`leaves out a section with no rows`, async () => {
    await mount({ spend: { ...SPEND, byProject: [], timeLost: [] } })
    expect(headings()).toEqual([`Spend per day`, `Slowest steps`])
    expect(one(`spend-by-project`)).toBeNull()
    expect(one(`spend-time-lost`)).toBeNull()
  })

  /** A month of {@link SPEND} with no rows at all. */
  const nothing = (over: Partial<EngineSpend> = {}): EngineSpend => ({
    ...SPEND,
    daily: { days: DAYS, kinds: {} },
    byProject: [],
    slowSteps: [],
    timeLost: [],
    ...over,
  })

  it(`says once that this month's spend waits for the import when the lead's runs already cost something today`, async () => {
    await mount({ spend: nothing() })
    expect(text(`spend-nothing`)).toBe(
      `Spend for November 2026 shows once its sessions are imported.`,
    )
    expect(headings()).toEqual([])
    expect(text(`spend-figures`)).toContain(`$42 of $200`)
  })

  it(`says nothing was spent this month when the lead's runs cost nothing today either`, async () => {
    await mount({ spend: nothing({ todayMicros: 0 }) })
    expect(text(`spend-nothing`)).toBe(`Nothing was spent in November 2026.`)
  })

  it(`says nothing was spent in a past month, whatever today cost`, async () => {
    await mount({ period: OCTOBER, spend: nothing({ range: OCTOBER }) })
    expect(text(`spend-nothing`)).toBe(`Nothing was spent in October 2026.`)
  })

  it(`counts today in the engine's time zone, where November ends before it does in UTC`, async () => {
    // 18:00 UTC on 30 November is already 1 December in Asia/Ho_Chi_Minh.
    await mount({ spend: nothing({ now: `2026-11-30T18:00:00.000Z` }) })
    expect(text(`spend-nothing`)).toBe(`Nothing was spent in November 2026.`)
  })

  it(`counts today in the zone the engine names, so a UTC engine still holds 30 November`, async () => {
    await mount({ spend: nothing({ now: `2026-11-30T18:00:00.000Z`, timeZone: `UTC` }) })
    expect(text(`spend-nothing`)).toBe(
      `Spend for November 2026 shows once its sessions are imported.`,
    )
  })

  it(`steps months with [ and ], comes back with t, and binds nothing with single keys off`, async () => {
    const calls = await mount({ period: OCTOBER, spend: { ...SPEND, range: OCTOBER } })
    await press(`[`, `BracketLeft`)
    await press(`]`, `BracketRight`)
    await press(`t`, `KeyT`)
    expect(calls.periods.map((period) => period.from)).toEqual([
      `2026-09-01`,
      `2026-11-01`,
      `2026-11-01`,
    ])
    await act(() => render(null, root!))
    const off = await mount({ singleKeys: false })
    await press(`[`, `BracketLeft`)
    expect(off.periods).toEqual([])
  })

  it(`keeps the figures while another month loads, and shows its skeleton after 300 ms`, async () => {
    using time = new FakeTime()
    await mount({ period: OCTOBER })
    expect(text(`spend-figures`)).toContain(`$42 of $200`)
    expect(one(`spend-daily`)).toBeNull()
    expect(one(`spend-loading`)?.children.length).toBe(0)
    await act(() => time.tick(SKELETON_DELAY_MS))
    expect(one(`spend-loading`)?.children.length).toBeGreaterThan(0)
  })
})

describe(`Spend's states`, () => {
  it(`shows nothing for 300 ms while loading, then a skeleton`, async () => {
    using time = new FakeTime()
    await mount({ spend: null })
    expect(one(`spend-loading`)?.children.length).toBe(0)
    await act(() => time.tick(SKELETON_DELAY_MS - 1))
    expect(one(`spend-loading`)?.children.length).toBe(0)
    await act(() => time.tick(1))
    expect(one(`spend-loading`)?.children.length).toBeGreaterThan(0)
  })

  it(`says the read failed, Try again reads again, and data already shown stays`, async () => {
    const calls = await mount({ spend: null, error: `offline` })
    expect(text(`spend-error`)).toContain(SPEND_TEXT.error)
    await act(() => (one(`spend-error`)!.querySelector(`button`) as unknown as HTMLElement).click())
    expect(calls.retried).toBe(1)
    await act(() => render(null, root!))
    await mount({ error: `offline` })
    expect(one(`spend-error`)).not.toBeNull()
    expect(text(`spend-figures`)).toContain(`$42 of $200`)
  })

  it(`says no spend exists yet before the first run, with no figures`, async () => {
    await mount({ spend: { ...SPEND, empty: true } })
    expect(text(`spend-empty`)).toContain(SPEND_TEXT.empty)
    expect(one(`spend-figures`)).toBeNull()
  })

  it(`warns when the last import is over 15 minutes old, and not at 15`, async () => {
    await mount({ spend: { ...SPEND, lastImport: `2026-11-12T04:44:59.000Z` } })
    expect(text(`spend-stale`)).toBe(
      `Nothing imported since 12 Nov 04:44. Spend from later sessions is missing.`,
    )
    await act(() => render(null, root!))
    await mount({ spend: { ...SPEND, lastImport: `2026-11-12T04:45:00.000Z` } })
    expect(one(`spend-stale`)).toBeNull()
  })

  it(`shows the spend it has while offline, and says so when it has none`, async () => {
    await mount({ online: false })
    expect(text(`spend-offline`)).toContain(`showing spend as of 05:00`)
    expect(text(`spend-figures`)).toContain(`$42 of $200`)
    await act(() => render(null, root!))
    await mount({ online: false, spend: null, error: `offline` })
    expect(document.body.textContent).toContain(SPEND_TEXT.offlineEmpty)
    expect(one(`spend-error`)).toBeNull()
  })

  it(`says offline in Arabic that the spend shown is a copy, with the time in the sentence`, async () => {
    await mount({ online: false }, english, ARABIC)
    const notice = text(`spend-offline`)
    expect(notice).toBe(ARABIC.t(`OfflineCopy.spend`, { time: `05:00` }))
    expect(notice).not.toContain(`Not live`)
  })

  it(`keeps a 12-hour time and its AM whole in the offline and stale notices`, async () => {
    const us = createFormatters({ locale: `en-US`, timeZone: `UTC` })
    await mount({ online: false }, us)
    expect(text(`spend-offline`)).toContain(`as of 5:00${NO_BREAK_SPACE}AM.`)
    await act(() => render(null, root!))
    await mount({ spend: { ...SPEND, lastImport: `2026-11-12T04:44:59.000Z` } }, us)
    expect(text(`spend-stale`)).toContain(`4:44${NO_BREAK_SPACE}AM.`)
    await act(() => render(null, root!))
    // Arabic's time keeps its digits and its "ص" together, in the sentence's order.
    await mount({ online: false }, arabic, ARABIC)
    expect(text(`spend-offline`)).toBe(
      ARABIC.t(`OfflineCopy.spend`, { time: `٥:٠٠${NO_BREAK_SPACE}ص` }),
    )
  })
})

describe(`Spend's group limits`, () => {
  it(`shows the group limits' sum as text, with nothing to edit here`, async () => {
    await mount()
    expect(text(`spend-group-limits`)).toBe(`Group limits $200`)
    expect(one(`spend-figures`)?.querySelector(`input, button`)).toBeNull()
  })

  it(`reads whole dollars as the page writes them, and nothing else`, () => {
    expect(parseBudget(` 150 `)).toBe(150)
    expect(parseBudget(`$1,000`)).toBe(1000)
    expect(parseBudget(`$ 5.00`)).toBe(5)
    expect(parseBudget(`0`)).toBe(0)
    expect(parseBudget(`1000`)).toBe(1000)
    expect(parseBudget(`1001`)).toBeNull()
    expect(parseBudget(`5.5`)).toBeNull()
    expect(parseBudget(`-5`)).toBeNull()
    expect(parseBudget(`1e3`)).toBeNull()
    expect(parseBudget(``)).toBeNull()
  })
})
