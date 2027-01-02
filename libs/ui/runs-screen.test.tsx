/**
 * Runs, `RunsScreen`, in a happy-dom page: the rows and their order, the search (a typo and the
 * wrong keyboard layout), the status counts, Clear filters, "Show more", the loading, error and
 * empty states, and the keys `f`, `x`, `j`, `k` and Enter. The harness answers as the server does,
 * with the domain's `runListPage` over the runs, so the screen shows what the API would send.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { useState } from "preact/hooks"
import { act } from "preact/test-utils"
import {
  NO_FILTERS,
  periodStart,
  type RunFilters,
  runListPage,
  type RunListRow,
  runTitle,
} from "@domain/engine"
import { useAppText } from "./shell/i18n.ts"
import { FormatContext } from "@spy4x/preact-ui/format"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createFormatters } from "@spy4x/time/format"
import { ARABIC, ENGLISH } from "./shell/i18n-testing.ts"
import { addSectionRows } from "./shell/table-testing.ts"
import { RUNS_TEXT, RunsScreen, type RunsScreenProps } from "./runs-screen.tsx"
import { LOADING_DELAY_MS as SKELETON_DELAY_MS } from "./notes/notes-screen.tsx"

const NOW = `2026-11-12T10:00:00.000Z`
const ago = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString()
const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, `0`)}`

const run = (n: number, over: Partial<RunListRow> = {}): RunListRow => ({
  id: id(n),
  name: `lead`,
  mode: 3,
  issue: null,
  title: null,
  project: `seed`,
  status: `done`,
  startedAt: ago(60 * n),
  endedAt: ago(60 * n - 30),
  costMicros: 1_500_000,
  ...over,
})

/** Newest first, as the API answers; the running one is the oldest, so pinning moves it. */
const RUNS: RunListRow[] = [
  run(1, { issue: `acme/shop#104`, title: `Crypto accounts`, project: `shop` }),
  run(2, { status: `failed`, issue: `spy4x/seed#7`, title: `Fix sign-in` }),
  run(3, { status: `timeout` }),
  run(4, { status: `running`, endedAt: null, title: `Still going`, issue: `spy4x/seed#9` }),
]

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
  getComputedStyle: globalThis.getComputedStyle,
  ResizeObserver: globalThis.ResizeObserver,
  innerHeight: globalThis.innerHeight,
}

beforeAll(() => {
  addSectionRows(window)
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
    // The filter bar's chips row measures its overflow to fade its edge.
    getComputedStyle: window.getComputedStyle.bind(window),
    // The table windows its rows by the viewport. With no layout here, row positions come from the
    // estimated height.
    ResizeObserver: window.ResizeObserver,
    innerHeight: 768,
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
  retried: number
  cleared: number
  more: number
}

type Props = Partial<RunsScreenProps> & {
  initial?: Partial<RunFilters>
  /** Every run the "server" holds. */
  all?: RunListRow[]
  /** How many runs one page holds. */
  pageSize?: number
}

/**
 * Holds the filters the way the SPA's view does, and answers as the API would: one page of the runs
 * they keep, and one more on each "Show more". `runs` and `meta` given in the props win.
 */
function Harness(
  { calls, initial, all = RUNS, pageSize = 50, ...props }: Props & { calls: Calls },
) {
  const [filters, setFilters] = useState<RunFilters>({ ...NO_FILTERS, ...initial })
  const [limit, setLimit] = useState(pageSize)
  const when = (at: string) => `${formats.dayMonth(at)} ${formats.time(at)}`
  const now = Date.parse(NOW)
  const t = useAppText()
  const { runs, nextKey, ...rest } = runListPage(
    all,
    {
      filters,
      since: periodStart(filters.period, now, new Date(now).setUTCHours(0, 0, 0, 0)),
      limit,
      after: null,
    },
    (one) => runTitle(one, when(one.startedAt), t),
    t,
  )
  return (
    <RunsScreen
      runs={runs}
      answered={filters}
      meta={{ ...rest, next: nextKey === null ? null : `next` }}
      failure={null}
      onRetry={() => calls.retried++}
      filters={filters}
      onFilters={(next) => {
        setFilters(next)
        setLimit(pageSize)
      }}
      onClear={() => {
        calls.cleared++
        setFilters(NO_FILTERS)
      }}
      more={`idle`}
      onMore={() => {
        calls.more++
        setLimit(limit + pageSize)
      }}
      runHref={(run) => `/runs/${run}`}
      navigate={(href) => calls.navigated.push(href)}
      {...props}
    />
  )
}

/** Mounts the page in English, or in the language of `translator`, as the SPA's provider gives. */
async function mount(props: Props = {}, translator = ENGLISH): Promise<Calls> {
  const calls: Calls = { navigated: [], retried: 0, cleared: 0, more: 0 }
  root = document.createElement(`div`)
  document.body.append(root)
  await act(() =>
    render(
      <I18nContext.Provider value={translator}>
        <FormatContext.Provider value={formats}>
          <Harness calls={calls} {...props} />
        </FormatContext.Provider>
      </I18nContext.Provider>,
      root!,
    )
  )
  return calls
}

const one = (e2e: string) => document.querySelector(`[data-e2e="${e2e}"]`)
const rows = () => [...document.querySelectorAll(`[data-e2e="runs-row"]`)]
const titles = () =>
  rows().map((row) => row.querySelector(`[data-e2e="runs-row-link"]`)?.textContent)
const search = () => one(`filter-search`) as unknown as HTMLInputElement
// Strings and counts, never nodes: a failed match on a happy-dom node prints the whole page.
const focused = () => document.activeElement?.getAttribute(`data-e2e`) ?? null
const pagers = () => document.querySelectorAll(`nav[aria-label]`).length

async function type(text: string) {
  await act(() => {
    search().value = text
    search().dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
  })
}

/** Presses a key as a keyboard with `code` under it would. */
async function press(key: string, code: string, target?: Element) {
  await act(() => {
    ;(target ?? document.body).dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        code,
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    )
  })
}

describe(`Runs' rows`, () => {
  it(`pins the running run first, then the newest, each titled by its issue or as a lead run`, async () => {
    await mount()
    expect(document.querySelector(`[data-e2e="page-title"]`)?.textContent).toBe(`Runs`)
    expect(document.body.textContent).toContain(RUNS_TEXT.subtitle)
    expect(titles()).toEqual([
      `#9 Still going`,
      `#104 Crypto accounts`,
      `#7 Fix sign-in`,
      `Lead run, 12 Nov 07:00`,
    ])
    expect(rows()[1].querySelector(`a`)?.getAttribute(`href`)).toBe(`/runs/${id(1)}`)
  })

  it(`shows each status with its meaning as a tooltip, and the cost in dollars`, async () => {
    await mount()
    const timeout = rows()[3]
    expect(timeout.querySelector(`[title]`)?.getAttribute(`title`)).toBe(
      `Ran past its time limit and was stopped. No retry scheduled.`,
    )
    expect(timeout.textContent).toContain(`$1.50`)
  })

  it(`shows the job name and safe failure in the list without issue attempts`, async () => {
    await mount({ all: [run(1, { status: `failed`, name: `weekly-content-2026-W52` })] })
    expect(titles()[0]).toContain(`weekly-content-2026-W52`)
    expect(rows()[0].textContent).toContain(`No cause was recorded. No retry scheduled.`)
    expect(rows()[0].outerHTML).not.toMatch(/attempt|finish the issue/i)
  })

  it(`wraps titles, project names and durations in bdi, so a right-to-left page keeps their order`, async () => {
    await mount()
    const bdis = [...rows()[1].querySelectorAll(`bdi`)]
    const texts = bdis.map((bdi) => bdi.textContent)
    expect(texts).toContain(`#104 Crypto accounts`)
    expect(texts).toContain(`shop`)
    expect(bdis.some((bdi) => bdi.querySelector(`time`) !== null)).toBe(true)
  })

  it(`keeps a long project's full name in the project cell's tooltip`, async () => {
    const project = `a-project-with-a-long-name-0123abcd`
    await mount({ all: [run(1, { project })] })
    const cell = rows()[0].children[1]
    expect(cell.querySelector(`[title]`)?.getAttribute(`title`)).toBe(project)
  })

  it(`draws no numbered pager, and counts every run kept, not only those shown`, async () => {
    await mount({ pageSize: 2 })
    expect(pagers()).toBe(0)
    expect(loaded()).toBe(2)
    expect(one(`runs-count`)?.textContent).toBe(`4 runs`)
  })

  it(`mounts only the rows near the viewport of a long list`, async () => {
    await mount({ all: many(1000), pageSize: 1000 })
    expect(loaded()).toBe(1000)
    expect(rows().length).toBeLessThan(30)
  })
})

/** Rows the table holds, mounted or not: `aria-rowcount` less the header's row. */
function loaded(): number {
  return Number(document.querySelector(`table`)?.getAttribute(`aria-rowcount`)) - 1
}

/** `count` finished runs, newest first. */
function many(count: number): RunListRow[] {
  return Array.from({ length: count }, (_, i) => run(i + 1))
}

/** Where the focused link leads, or `null` when a link is not what has the focus. */
const focusedHref = () => document.activeElement?.getAttribute(`href`) ?? null

describe(`Runs' Show more`, () => {
  const button = () => one(`runs-more`) as unknown as HTMLButtonElement | null

  it(`shows Show more while a next page exists, appends it, and hides once the last arrives`, async () => {
    const calls = await mount({ pageSize: 3 })
    expect(button()?.textContent).toBe(RUNS_TEXT.more)
    expect(button()?.className).toContain(`min-h-11`)
    await act(() => button()!.click())
    expect(calls.more).toBe(1)
    expect(rows().length).toBe(4)
    expect(button()).toBeNull()
  })

  it(`moves the focus to the first new row once the next page arrives, not to the top`, async () => {
    await mount({ pageSize: 2 })
    button()!.focus()
    await act(() => button()!.click())
    expect(document.activeElement?.textContent).toBe(`#7 Fix sign-in`)
    expect(focused()).toBe(`runs-row-link`)
  })

  it(`keeps the button and its focus while the next page loads, with its busy words`, async () => {
    await mount({ pageSize: 2, more: `loading` })
    button()!.focus()
    expect(button()?.getAttribute(`aria-busy`)).toBe(`true`)
    expect(button()?.textContent).toContain(RUNS_TEXT.loadingMore)
    expect(focused()).toBe(`runs-more`)
  })

  it(`says the next page failed, keeps the rows, and tries again from the button`, async () => {
    const calls = await mount({ pageSize: 2, more: `failed` })
    expect(one(`runs-more-error`)?.textContent).toBe(RUNS_TEXT.moreError)
    expect(rows().length).toBe(2)
    expect(button()?.textContent).toBe(RUNS_TEXT.retry)
    await act(() => button()!.click())
    expect(calls.more).toBe(1)
  })

  it(`focuses the first new row of each of two presses in a row`, async () => {
    await mount({ all: many(100), pageSize: 30 })
    await act(() => button()!.click())
    expect(focusedHref()).toBe(`/runs/${id(31)}`)
    await act(() => button()!.click())
    expect(focusedHref()).toBe(`/runs/${id(61)}`)
  })

  it(`focuses the same first new row again after a search started the list over`, async () => {
    await mount({ all: many(100), pageSize: 30 })
    await act(() => button()!.click())
    expect(focusedHref()).toBe(`/runs/${id(31)}`)
    await type(`zzzzzzzz`)
    search().focus()
    await type(``)
    expect(focused()).toBe(`filter-search`)
    button()!.focus()
    await act(() => button()!.click())
    expect(focusedHref()).toBe(`/runs/${id(31)}`)
  })

  describe(`with rows arriving while nobody pressed`, () => {
    /** Shows the screen with these rows, keeping what is mounted; the props stay the store's. */
    async function show(
      runs: RunListRow[],
      more: `idle` | `loading` | `failed` = `idle`,
      filters = NO_FILTERS,
    ) {
      if (!root) {
        root = document.createElement(`div`)
        document.body.append(root)
      }
      await act(() =>
        render(
          <FormatContext.Provider value={formats}>
            <RunsScreen
              runs={runs}
              answered={filters}
              meta={{
                next: `next`,
                total: 100,
                counts: { status: {}, project: {}, kind: {} },
                choices: { status: [], project: [], kind: [] },
              }}
              failure={null}
              onRetry={() => {}}
              filters={filters}
              onFilters={() => {}}
              onClear={() => {}}
              more={more}
              onMore={() => {}}
              runHref={(run) => `/runs/${run}`}
            />
          </FormatContext.Provider>,
          root!,
        )
      )
    }

    it(`leaves focus in the search box when more rows load on their own`, async () => {
      await show(many(30))
      search().focus()
      await show(many(60))
      expect(focused()).toBe(`filter-search`)
    })

    it(`drops a press whose read failed, so a later load moves no focus`, async () => {
      await show(many(30))
      button()!.focus()
      await act(() => button()!.click())
      await show(many(30), `failed`)
      await show(many(30))
      await show(many(60))
      expect(focused()).toBe(`runs-more`)
    })

    it(`drops a press once the search changes, so the new list's next page moves no focus`, async () => {
      await show(many(30))
      await act(() => button()!.click())
      await show(many(30), `loading`)
      search().focus()
      const shop = { ...NO_FILTERS, q: `shop` }
      await show(many(30), `idle`, shop)
      await show(many(60), `idle`, shop)
      expect(focused()).toBe(`filter-search`)
    })

    it(`keeps a press through a refresh of the same list`, async () => {
      await show(many(30))
      await act(() => button()!.click())
      await show([...many(30)], `loading`, { ...NO_FILTERS })
      await show(many(60))
      expect(focusedHref()).toBe(`/runs/${id(31)}`)
    })

    it(`leaves focus alone when a refresh replaces the rows after a press was answered`, async () => {
      await show(many(30))
      await act(() => button()!.click())
      await show(many(60))
      expect(focusedHref()).toBe(`/runs/${id(31)}`)
      search().focus()
      // Two newer runs: every row moves down, and the run once focused sits at another index.
      await show([run(101), run(102), ...many(58)])
      expect(focused()).toBe(`filter-search`)
      await show(many(90))
      expect(focused()).toBe(`filter-search`)
    })
  })

  describe(`as the end of the list comes into view`, () => {
    const seen: ((entries: { isIntersecting: boolean }[]) => void)[] = []
    let observed = 0
    let disconnected = 0
    beforeAll(() => {
      Object.assign(globalThis, {
        IntersectionObserver: class {
          constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
            seen.push(callback)
          }
          observe() {
            observed++
          }
          disconnect() {
            disconnected++
          }
        },
      })
    })
    afterAll(() => {
      delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver
    })

    it(`reads the next page, and stops watching once it is gone`, async () => {
      const calls = await mount({ pageSize: 3 })
      expect(observed).toBe(1)
      await act(() => seen.at(-1)!([{ isIntersecting: false }]))
      expect(calls.more).toBe(0)
      await act(() => seen.at(-1)!([{ isIntersecting: true }]))
      expect(calls.more).toBe(1)
      expect(button()).toBeNull()
      expect(disconnected).toBe(observed)
    })

    it(`leaves focus alone when it reads the next page on its own`, async () => {
      const calls = await mount({ pageSize: 3 })
      search().focus()
      await act(() => seen.at(-1)!([{ isIntersecting: true }]))
      expect(calls.more).toBe(1)
      expect(focused()).toBe(`filter-search`)
    })

    it(`does not read again on its own after a failure`, async () => {
      seen.length = 0
      const calls = await mount({ pageSize: 2, more: `failed` })
      expect(seen).toHaveLength(0)
      expect(calls.more).toBe(0)
    })
  })
})

describe(`Runs' search and filters`, () => {
  it(`finds a project through a typo`, async () => {
    await mount()
    await type(`shpo`)
    expect(titles()).toEqual([`#104 Crypto accounts`])
    expect(one(`runs-count`)?.textContent).toBe(`1 run`)
  })

  it(`finds a project typed on the Russian layout`, async () => {
    await mount()
    await type(`ырщз`)
    expect(titles()).toEqual([`#104 Crypto accounts`])
  })

  it(`counts each status among the runs the other filters leave, whatever statuses are ticked`, async () => {
    await mount({ initial: { project: `seed`, status: [`failed`] } })
    expect(titles()).toEqual([`#7 Fix sign-in`])
    await act(() => (one(`filter-status`) as unknown as HTMLElement).click())
    const items = [...document.querySelectorAll(`[role="menuitemcheckbox"]`)]
      .map((item) =>
        [...item.querySelectorAll(`span`)].map((span) => span.textContent).join(` `).trim()
      )
    // Done is a seed-less status here: it stays offered, at 0, since another project has it.
    expect(items).toEqual([`Running 1`, `Done 0`, `Failed 1`, `Out of time 1`])
  })

  it(`shows the status column, its meaning and the status and kind filters in Arabic`, async () => {
    await mount({}, ARABIC)
    const timeout = rows()[3]
    expect(timeout.textContent).toContain(ARABIC.t(`RunStatus.timeout`))
    expect(timeout.textContent).not.toContain(`Out of time`)
    expect(timeout.querySelector(`[title]`)?.getAttribute(`title`)).toBe(
      ARABIC.t(`Job.outcome`, { cause: ARABIC.t(`Now.failedTimeout`) }),
    )
    const options = async (menu: string) => {
      await act(() => (one(menu) as unknown as HTMLElement).click())
      return [...document.querySelectorAll(`[role^="menuitem"]`)].map((item) => item.textContent)
    }
    const statuses = await options(`filter-status`)
    expect(statuses.some((item) => item?.includes(ARABIC.t(`RunStatus.running`)))).toBe(true)
    expect(statuses.some((item) => item?.includes(`Running`))).toBe(false)
    await press(`Escape`, `Escape`)
    const kinds = await options(`filter-kind`)
    expect(kinds.some((item) => item?.includes(ARABIC.t(`RunName.lead`)))).toBe(true)
    expect(kinds.some((item) => item?.includes(`Lead run`))).toBe(false)
  })

  it(`names a run with no issue in Arabic and finds it by the Arabic status word`, async () => {
    await mount({}, ARABIC)
    expect(titles()[3]).toContain(ARABIC.t(`RunName.lead`))
    expect(titles()[3]).not.toContain(`Lead run`)
    await type(ARABIC.t(`RunStatus.timeout`))
    expect(titles()).toHaveLength(1)
    expect(titles()[0]).toContain(ARABIC.t(`RunName.lead`))
  })

  it(`says no run matches and clears every filter with one button`, async () => {
    const calls = await mount()
    await type(`zzzzzzzz`)
    expect(titles()).toEqual([])
    const empty = one(`runs-no-match`)!
    expect(empty.textContent).toContain(RUNS_TEXT.noMatch)
    await act(() => (empty.querySelector(`button`) as unknown as HTMLElement).click())
    expect(calls.cleared).toBe(1)
    expect(rows().length).toBe(4)
  })
})

describe(`Runs' keys`, () => {
  it(`f focuses the search, even on a Cyrillic layout`, async () => {
    await mount()
    await press(`а`, `KeyF`)
    expect(focused()).toBe(`filter-search`)
  })

  it(`x clears the filters, and does nothing while none is set`, async () => {
    const calls = await mount({ initial: { status: [`failed`] } })
    expect(rows().length).toBe(1)
    await press(`x`, `KeyX`)
    expect(calls.cleared).toBe(1)
    expect(rows().length).toBe(4)
    await press(`x`, `KeyX`)
    expect(calls.cleared).toBe(1)
  })

  it(`j and k move the highlight and Enter opens that run`, async () => {
    const calls = await mount()
    const current = () => rows().findIndex((row) => row.getAttribute(`aria-current`) === `true`)
    await press(`j`, `KeyJ`)
    await press(`j`, `KeyJ`)
    await press(`k`, `KeyK`)
    await press(`j`, `KeyJ`)
    expect(current()).toBe(1)
    await press(`Enter`, `Enter`)
    expect(calls.navigated).toEqual([`/runs/${id(1)}`])
  })

  it(`j and k move past the mounted rows' edges and Enter opens the highlighted run`, async () => {
    const calls = await mount({ all: many(100), pageSize: 100 })
    const current = () =>
      document.querySelector(`[aria-current="true"]`)?.querySelector(`a`)?.getAttribute(`href`)
    const mounted = (n: number) =>
      document.querySelector(`a[href="/runs/${id(n)}"]`) === null ? `absent` : `mounted`
    expect(mounted(31)).toBe(`absent`)
    for (let i = 0; i < 31; i++) await press(`j`, `KeyJ`)
    expect(current()).toBe(`/runs/${id(31)}`)
    await press(`Enter`, `Enter`)
    // Scroll the viewport down to the highlighted row, then walk back up out of it.
    const body = document.querySelector(`tbody`) as unknown as HTMLElement
    body.getBoundingClientRect = () => ({ top: -30 * 76 }) as DOMRect
    await act(() => {
      globalThis.dispatchEvent(new Event(`scroll`))
    })
    expect(mounted(20)).toBe(`absent`)
    for (let i = 0; i < 11; i++) await press(`k`, `KeyK`)
    expect(current()).toBe(`/runs/${id(20)}`)
    await press(`Enter`, `Enter`)
    expect(calls.navigated).toEqual([`/runs/${id(31)}`, `/runs/${id(20)}`])
  })

  it(`leaves every single key alone while single keys are off`, async () => {
    const calls = await mount({ singleKeys: false, initial: { status: [`failed`] } })
    await press(`f`, `KeyF`)
    await press(`x`, `KeyX`)
    await press(`j`, `KeyJ`)
    expect(focused()).not.toBe(`filter-search`)
    expect(calls.cleared).toBe(0)
    expect(rows().every((row) => row.getAttribute(`aria-current`) !== `true`)).toBe(true)
  })
})

describe(`Runs' states`, () => {
  it(`says the runs shown are a copy, with the time it was taken, even while online`, async () => {
    using _time = new FakeTime(NOW)
    await mount({ readAt: NOW, failure: `unreachable` })
    expect(one(`runs-offline`)?.textContent).toBe(
      `Not live: showing runs as of 10:00. Live updates resume once the server answers.`,
    )
    expect(rows().length).toBe(RUNS.length)
    expect(one(`runs-error`)).toBeNull()
    await act(() => render(null, root!))
    await mount({ readAt: null })
    expect(one(`runs-offline`)).toBeNull()
  })

  it(`names the date of a copy taken on another day`, async () => {
    using _time = new FakeTime(Date.parse(NOW) + 24 * 3_600_000)
    await mount({ readAt: NOW, failure: `unreachable` })
    expect(one(`runs-offline`)?.textContent?.replace(/\s/g, ` `)).toBe(
      `Not live: showing runs as of 12 Nov 2026, 10:00. Live updates resume once the server answers.`,
    )
  })

  it(`says the runs shown are a copy in Arabic, with the time in the sentence`, async () => {
    using _time = new FakeTime(NOW)
    await mount({ readAt: NOW, failure: `unreachable` }, ARABIC)
    const notice = one(`runs-offline`)?.textContent
    expect(notice).toBe(ARABIC.t(`OfflineCopy.runs`, { time: `10:00` }))
    expect(notice).not.toContain(`Not live`)
  })

  it(`stops a running run's duration at the copy's time, so it does not tick`, async () => {
    // Two hours after the copy was taken: live, the run that started at 06:00 would show 6 h.
    using time = new FakeTime(Date.parse(NOW) + 2 * 3_600_000)
    const going = () =>
      rows().find((row) => row.textContent?.includes(`Still going`))?.textContent ?? ``
    await mount({ readAt: NOW })
    expect(going()).toContain(`4 h`)
    await act(() => time.tick(120_000))
    expect(going()).toContain(`4 h`)
    expect(going()).not.toContain(`6 h`)
  })

  it(`shows nothing for 300 ms while loading, then a skeleton`, async () => {
    using time = new FakeTime()
    await mount({ runs: null })
    expect(one(`runs-loading`)?.children.length).toBe(0)
    await act(() => time.tick(SKELETON_DELAY_MS - 1))
    expect(one(`runs-loading`)?.children.length).toBe(0)
    await act(() => time.tick(1))
    expect(one(`runs-loading`)?.children.length).toBeGreaterThan(0)
  })

  it(`says the server could not be reached and tries again`, async () => {
    const calls = await mount({ runs: null, failure: `unreachable` })
    expect(one(`runs-error`)?.textContent).toContain(RUNS_TEXT.error)
    expect(one(`runs-error`)?.textContent).not.toContain(RUNS_TEXT.refused)
    await act(() => (one(`runs-error`)!.querySelector(`button`) as unknown as HTMLElement).click())
    expect(calls.retried).toBe(1)
  })

  it(`says the server refused, not the connection, when the read was refused`, async () => {
    await mount({ runs: null, failure: `refused` })
    expect(one(`runs-error`)?.textContent).toContain(RUNS_TEXT.refused)
    expect(one(`runs-error`)?.textContent).not.toContain(`Check your connection`)
    // The box spans the column, its text at the start edge, so Try again lines up under it.
    expect(one(`runs-error`)?.querySelector(`[role="alert"]`)?.className.split(` `)).toEqual(
      expect.arrayContaining([`mx-0`, `max-w-none`, `self-stretch`, `text-start`]),
    )
  })

  it(`says no run exists yet, with no filter bar`, async () => {
    await mount({ all: [] })
    expect(one(`runs-empty`)?.textContent).toContain(RUNS_TEXT.emptyTitle)
    expect(one(`runs-empty`)?.textContent).toContain(RUNS_TEXT.emptyBody)
    expect(one(`runs-filters`)).toBeNull()
  })

  it(`keeps the filter bar and the search's focus while clearing a no-match search is read`, async () => {
    // The shown answer is still the no-match one: the next read has not arrived.
    const stale = { ...NO_FILTERS, q: `zz` }
    await mount({ initial: stale, runs: [], answered: stale })
    search().focus()
    await type(``)
    expect(one(`runs-empty`) === null).toBe(true)
    expect(one(`runs-no-match`) === null).toBe(false)
    expect(search().value).toBe(``)
    expect(focused()).toBe(`filter-search`)
  })

  it(`says no run matches, with the filter bar kept, when the filters keep none`, async () => {
    await mount({ initial: { status: [`blocked`] } })
    expect(one(`runs-empty`)).toBeNull()
    expect(one(`runs-no-match`)?.textContent).toContain(RUNS_TEXT.noMatch)
    expect(one(`runs-filters`)).not.toBeNull()
  })
})
