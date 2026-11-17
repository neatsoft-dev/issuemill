/**
 * Runs, `RunsScreen`, in a happy-dom page: the rows and their order, the search (a typo and the
 * wrong keyboard layout), the status counts, Clear filters, the loading, error and empty states, and
 * the keys `f`, `x`, `j`, `k` and Enter.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { useState } from "preact/hooks"
import { act } from "preact/test-utils"
import type { RunListRow } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import { NO_FILTERS, type RunFilters } from "./runs-filter.ts"
import { RUNS_PAGE_SIZE, RUNS_TEXT, RunsScreen, type RunsScreenProps } from "./runs-screen.tsx"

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
  run(1, { issue: `spy4x/financy#104`, title: `Crypto accounts`, project: `financy` }),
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
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
    // The filter bar's chips row measures its overflow to fade its edge.
    getComputedStyle: window.getComputedStyle.bind(window),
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
}

type Props = Partial<RunsScreenProps> & { initial?: Partial<RunFilters> }

/** Holds the filters and the page the way the SPA's view does, in its own state. */
function Harness({ calls, initial, ...props }: Props & { calls: Calls }) {
  const [filters, setFilters] = useState<RunFilters>({ ...NO_FILTERS, ...initial })
  const [page, setPage] = useState(1)
  return (
    <RunsScreen
      runs={RUNS}
      error={null}
      onRetry={() => calls.retried++}
      filters={filters}
      onFilters={(next) => {
        setFilters(next)
        setPage(1)
      }}
      onClear={() => {
        calls.cleared++
        setFilters(NO_FILTERS)
      }}
      page={page}
      onPage={setPage}
      now={Date.parse(NOW)}
      runHref={(run) => `/runs/${run}`}
      navigate={(href) => calls.navigated.push(href)}
      {...props}
    />
  )
}

async function mount(props: Props = {}): Promise<Calls> {
  const calls: Calls = { navigated: [], retried: 0, cleared: 0 }
  root = document.createElement(`div`)
  document.body.append(root)
  await act(() =>
    render(
      <FormatContext.Provider value={formats}>
        <Harness calls={calls} {...props} />
      </FormatContext.Provider>,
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
      `Ran past its time limit and was stopped. Counts as a failed attempt.`,
    )
    expect(timeout.textContent).toContain(`$1.50`)
  })

  it(`wraps titles, project names and durations in bdi, so a right-to-left page keeps their order`, async () => {
    await mount()
    const bdis = [...rows()[1].querySelectorAll(`bdi`)]
    const texts = bdis.map((bdi) => bdi.textContent)
    expect(texts).toContain(`#104 Crypto accounts`)
    expect(texts).toContain(`financy`)
    expect(bdis.some((bdi) => bdi.querySelector(`time`) !== null)).toBe(true)
  })

  it(`shows the pager only when the runs fill more than one page`, async () => {
    await mount()
    expect(pagers()).toBe(0)
    await act(() => render(null, root!))
    const many = Array.from({ length: RUNS_PAGE_SIZE + 1 }, (_, n) => run(n + 10))
    await mount({ runs: many })
    expect(rows().length).toBe(RUNS_PAGE_SIZE)
    expect(pagers()).toBe(1)
  })
})

describe(`Runs' search and filters`, () => {
  it(`finds a project through a typo`, async () => {
    await mount()
    await type(`finacy`)
    expect(titles()).toEqual([`#104 Crypto accounts`])
    expect(one(`runs-count`)?.textContent).toBe(`1 run`)
  })

  it(`finds a project typed on the Russian layout`, async () => {
    await mount()
    await type(`аштфтсн`)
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
  it(`shows nothing for 300 ms while loading, then a skeleton`, async () => {
    using time = new FakeTime()
    await mount({ runs: null })
    expect(one(`runs-loading`)?.children.length).toBe(0)
    await act(() => time.tick(299))
    expect(one(`runs-loading`)?.children.length).toBe(0)
    await act(() => time.tick(1))
    expect(one(`runs-loading`)?.children.length).toBeGreaterThan(0)
  })

  it(`says the read failed and tries again`, async () => {
    const calls = await mount({ runs: null, error: `offline` })
    expect(one(`runs-error`)?.textContent).toContain(RUNS_TEXT.error)
    await act(() => (one(`runs-error`)!.querySelector(`button`) as unknown as HTMLElement).click())
    expect(calls.retried).toBe(1)
  })

  it(`says no run exists yet, with no filter bar`, async () => {
    await mount({ runs: [] })
    expect(one(`runs-empty`)?.textContent).toContain(RUNS_TEXT.emptyTitle)
    expect(one(`runs-empty`)?.textContent).toContain(RUNS_TEXT.emptyBody)
    expect(one(`runs-filters`)).toBeNull()
  })
})
