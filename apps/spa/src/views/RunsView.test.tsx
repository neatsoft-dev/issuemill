/**
 * Which reads the Runs page sends when it opens (spy4x/issuemill#1924): the address's search and
 * filters are in the first one. The view is drawn in a happy-dom page over the app's own store,
 * with `fetch` recording each address.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, beforeEach, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { type RunListRow, RunMode } from "@domain/engine"
import { type User, UserRole } from "@domain/identity"
import { addSectionRows } from "@ui/shell/table-testing.ts"
import { engineRunsStore as store } from "../state/engine-runs.ts"
import { selectionStore } from "../state/selection.ts"
import { sessionState } from "../state/session.ts"
import { RunsView } from "./RunsView.tsx"

const NOW = new Date(`2026-11-30T18:00:00Z`)
const TITLE = `Lead run of the last visit`

const window = new Window({ url: `http://app.localhost/` })
const NAMES = [
  `window`,
  `document`,
  `location`,
  `history`,
  `fetch`,
  `navigator`,
  `HTMLElement`,
  `HTMLInputElement`,
  `HTMLTextAreaElement`,
  `IntersectionObserver`,
  `getComputedStyle`,
  `ResizeObserver`,
  `innerHeight`,
] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
let root: HTMLElement | null = null
let time: FakeTime | null = null
/** The `GET /api/engine/runs` addresses sent, as their parameters. */
let reads: URLSearchParams[] = []

const RUN: RunListRow = {
  id: `01a1cd00-0000-7000-8000-000000000001`,
  name: `lead`,
  mode: RunMode.Lead,
  status: `done`,
  project: `seed`,
  issue: `acme/seed#1`,
  title: TITLE,
  startedAt: NOW.toISOString(),
  endedAt: NOW.toISOString(),
  costMicros: 0,
}

beforeEach(() => {
  selectionStore.known.value = true
})

beforeAll(() => {
  addSectionRows(window)
  Object.assign(globalThis, {
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    navigator: window.navigator,
    // The address hook asks whether a key press came from a field.
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    // "Show more" watches for coming into view.
    IntersectionObserver: window.IntersectionObserver,
    // The table asks whether it scrolls sideways.
    getComputedStyle: window.getComputedStyle.bind(window),
    // The table keeps only the rows near the viewport.
    ResizeObserver: window.ResizeObserver,
    innerHeight: 768,
    fetch: (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input, `http://app.localhost/`)
      if (url.pathname !== `/api/engine/runs`) return Promise.resolve(Response.json({}))
      reads.push(url.searchParams)
      return Promise.resolve(Response.json({
        runs: [RUN],
        next: null,
        total: 1,
        counts: { status: {}, project: {}, kind: {} },
        choices: { status: [], project: [], kind: [] },
      }))
    },
  })
})

async function leave() {
  if (root) await act(() => render(null, root!))
  root?.remove()
  root = null
}

afterEach(async () => {
  await leave()
  time?.restore()
  time = null
  store.reset()
  selectionStore.reset()
  reads = []
  sessionState.value = { ...sessionState.value, user: null }
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

/** An operator's Runs page at `path`, not yet drawn. */
function runsPage(path: string) {
  sessionState.value = { ...sessionState.value, user: { id: 7, role: UserRole.OPERATOR } as User }
  root = window.document.createElement(`div`) as unknown as HTMLElement
  window.document.body.appendChild(root as never)
  // The memory hook carries its own search hook, which the router takes from it.
  const { hook } = memoryLocation({ path })
  return (
    <Router hook={hook}>
      <RunsView />
    </Router>
  )
}

/** Draws Runs at `path` and lets every pause and answer pass. */
async function open(path: string) {
  time ??= new FakeTime(NOW)
  const view = runsPage(path)
  await act(() => render(view, root!))
  await act(() => time!.tickAsync(1000))
}

describe(`Runs' first read`, () => {
  it(`waits for the saved group and sends the address's search with it`, async () => {
    selectionStore.known.value = false
    await open(`/runs?q=word`)
    await store.refresh()
    expect(reads).toEqual([])
    await act(() => {
      selectionStore.groupId.value = RUN.id
      selectionStore.known.value = true
    })
    expect(reads.map((read) => [read.get(`group`), read.get(`q`)])).toEqual([[RUN.id, `word`]])
  })

  const filters = [
    [`q=word`, `q`, `word`],
    [`status=failed,done`, `status`, `failed,done`],
    [`project=seed`, `project`, `seed`],
    [`kind=lead`, `kind`, `lead`],
    [`period=7d`, `since`, new Date(NOW.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()],
  ]
  for (const [address, param, value] of filters) {
    it(`is the only one, and carries the address's ${address}`, async () => {
      await open(`/runs?${address}`)
      expect(reads.map((read) => read.get(param))).toEqual([value])
    })
  }

  for (const path of [`/runs`, `/runs?period=nonsense`]) {
    it(`is the only one, with no filter, at ${path}`, async () => {
      await open(path)
      expect(reads.length).toBe(1)
      expect([`q`, `status`, `project`, `kind`, `since`].filter((name) => reads[0].has(name)))
        .toEqual([])
    })
  }

  it(`never draws the last visit's unfiltered runs on the way to a search link`, async () => {
    await open(`/runs`)
    expect(root!.textContent).toContain(TITLE)
    await leave()
    // Without `act`, which would run every effect before looking: what is left after the
    // microtasks is what the browser paints.
    render(runsPage(`/runs?q=word`), root!)
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(root!.textContent).not.toContain(TITLE)
    await act(() => time!.tickAsync(1000))
  })

  it(`waits 250 ms after typing in the search, then reads once`, async () => {
    await open(`/runs`)
    const search = root!.querySelector<HTMLInputElement>(`input[type="search"]`)!
    for (const text of [`wo`, `word`]) {
      await act(() => {
        search.value = text
        search.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
      })
      await act(() => time!.tickAsync(100))
    }
    expect(reads.length).toBe(1)
    await act(() => time!.tickAsync(250))
    expect(reads.map((read) => read.get(`q`))).toEqual([null, `word`])
  })
})
