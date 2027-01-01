/**
 * Which reads Spend asks for (spy4x/issuemill#979). With no month in the address it asks the
 * engine for its current month, once, whatever zone the answer then names; a named month asks for
 * its days. The view is drawn in a happy-dom page with the store's `open` recorded and its answer
 * set by hand.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, beforeEach, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import type { DateRange } from "@spy4x/time/date"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import type { EngineSpend } from "@domain/engine"
import { type User, UserRole } from "@domain/identity"
import { engineSpendStore as store } from "../state/engine-spend.ts"
import { preferencesState } from "../state/preferences.ts"
import { selectionStore } from "../state/selection.ts"
import { sessionState } from "../state/session.ts"
import { SpendView } from "./SpendView.tsx"

/** 01:00 on 2026-12-01 in Asia/Ho_Chi_Minh, still 2026-11-30 in UTC. */
const FIRST_HOUR = new Date(`2026-11-30T18:00:00Z`)
const OCTOBER = { from: `2026-10-01`, to: `2026-10-31` }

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
] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
const { open, refresh } = store
const device = preferencesState.device.value
let root: HTMLElement | null = null
let time: FakeTime | null = null

beforeAll(() => {
  // Any read besides the recorded ones is refused, so none reaches a server.
  const refuse = () => Promise.resolve(Response.json({ error: { code: `NO` } }, { status: 503 }))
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
    fetch: refuse,
  })
})

beforeEach(() => {
  selectionStore.known.value = true
})

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  root?.remove()
  root = null
  time?.restore()
  time = null
  store.open = open
  store.refresh = refresh
  store.spend.value = null
  selectionStore.reset()
  preferencesState.device.value = device
  sessionState.value = { ...sessionState.value, user: null }
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

/** What the engine answers for December 2026, in `timeZone`. */
const decemberIn = (timeZone: string) =>
  ({
    now: FIRST_HOUR.toISOString(),
    timeZone,
    range: { from: `2026-12-01`, to: `2026-12-31` },
    empty: true,
  }) as unknown as EngineSpend

/**
 * Draws Spend at `path` for an operator who sees times in `viewerZone`, at {@link FIRST_HOUR},
 * with every ask the page opens and every refresh recorded instead of read.
 */
async function drawSpend(path: string, viewerZone: string) {
  time = new FakeTime(FIRST_HOUR)
  const asks: (DateRange | null)[] = []
  const groups: (string | null)[] = []
  let refreshes = 0
  store.open = (asked, group = null) => {
    asks.push(asked)
    groups.push(group)
    return () => {}
  }
  store.refresh = () => {
    refreshes++
    return Promise.resolve()
  }
  preferencesState.device.value = { ...device, timeZone: viewerZone }
  sessionState.value = { ...sessionState.value, user: { id: 7, role: UserRole.OPERATOR } as User }
  root = window.document.createElement(`div`) as unknown as HTMLElement
  window.document.body.appendChild(root as never)
  // The memory hook carries its own search hook, which the router takes from it.
  const { hook } = memoryLocation({ path })
  await act(() =>
    render(
      <Router hook={hook}>
        <SpendView />
      </Router>,
      root!,
    )
  )
  return {
    asks,
    groups,
    refreshes: () => refreshes,
    text: () => root!.textContent ?? ``,
    answer: (spend: EngineSpend) => act(() => void (store.spend.value = spend)),
    click: (name: string) => {
      const button = [...root!.querySelectorAll(`button`)].find((each) =>
        each.getAttribute(`aria-label`) === name || each.textContent?.trim().startsWith(name)
      )
      if (!button) throw new Error(`No button named ${name}`)
      return act(() => void button.click())
    },
  }
}

describe(`Spend's reads`, () => {
  it(`waits for the selection before reading the picked group once`, async () => {
    selectionStore.known.value = false
    const page = await drawSpend(`/spend`, `UTC`)
    expect(page.groups).toEqual([])
    const group = `01900000-0000-7000-8000-0000000000a1`
    await act(() => {
      selectionStore.groupId.value = group
      selectionStore.known.value = true
    })
    expect(page.groups).toEqual([group])
  })

  it(`opens on the engine's current month with one read that names no day, at 01:00 on the 1st east of UTC`, async () => {
    const page = await drawSpend(`/spend`, `Asia/Ho_Chi_Minh`)
    await page.answer(decemberIn(`Asia/Ho_Chi_Minh`))
    expect(page.asks).toEqual([null])
    expect(page.groups).toEqual([null])
    expect(page.text()).toContain(`December 2026`)
  })

  it(`reads no second time when the answer names a zone other than the viewer's`, async () => {
    const page = await drawSpend(`/spend`, `UTC`)
    expect(page.text()).toContain(`November 2026`)
    await page.answer(decemberIn(`Asia/Ho_Chi_Minh`))
    expect(page.asks).toEqual([null])
    expect(page.text()).toContain(`December 2026`)
  })

  it(`reads the days of the month the address names`, async () => {
    const page = await drawSpend(`/spend?month=2026-10`, `Asia/Ho_Chi_Minh`)
    expect(page.asks).toEqual([OCTOBER])
  })

  it(`reads the current month with no day after coming back from a named month`, async () => {
    const page = await drawSpend(`/spend?month=2026-10`, `Asia/Ho_Chi_Minh`)
    await page.click(`This month`)
    expect(page.asks).toEqual([OCTOBER, null])
  })

  it(`reads the previous month's days after stepping back from the current month`, async () => {
    const page = await drawSpend(`/spend`, `Asia/Ho_Chi_Minh`)
    await page.answer(decemberIn(`Asia/Ho_Chi_Minh`))
    await page.click(`Previous month`)
    expect(page.asks).toEqual([null, { from: `2026-11-01`, to: `2026-11-30` }])
  })

  it(`asks the store to read again on Try again, which keeps the current month's ask`, async () => {
    const page = await drawSpend(`/spend`, `Asia/Ho_Chi_Minh`)
    await act(() => void (store.error.value = `Server error`))
    await page.click(`Try again`)
    expect(page.refreshes()).toBe(1)
    expect(page.asks).toEqual([null])
    await act(() => void (store.error.value = null))
  })
})
