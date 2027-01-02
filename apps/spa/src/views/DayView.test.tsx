/**
 * Gates on `DayView` (`/days/:date`): non-operators redirect without reading, reads wait until
 * `selectionStore.known` is ready, the selected group from `nowGroup` is forwarded, and invalid
 * calendar dates short-circuit without calling the store.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, beforeEach, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { type User, UserRole } from "@domain/identity"
import { DAY_TEXT } from "@ui/day-screen.tsx"
import { SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { engineDayStore as store } from "../state/engine-days.ts"
import { selectionStore } from "../state/selection.ts"
import { sessionState } from "../state/session.ts"
import { DayView } from "./DayView.tsx"

const GROUP_A = `01900000-0000-7000-8000-0000000000a1`
const window = new Window({ url: `http://app.localhost/` })
const NAMES = [
  `window`,
  `document`,
  `location`,
  `history`,
  `fetch`,
  `navigator`,
  `HTMLElement`,
] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
const { open, refresh } = store
let root: HTMLElement | null = null

beforeAll(() => {
  const refuse = () => Promise.resolve(Response.json({ error: { code: `NO` } }, { status: 503 }))
  Object.assign(globalThis, {
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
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
  store.open = open
  store.refresh = refresh
  store.page.value = null
  store.error.value = null
  selectionStore.reset()
  sessionState.value = { ...sessionState.value, user: null }
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

async function drawDay(date: string, role: UserRole = UserRole.OPERATOR) {
  const calls: Array<{ date: string; group: string | null }> = []
  store.open = (askedDate, group = null) => {
    calls.push({ date: askedDate, group })
    return () => {}
  }
  store.refresh = () => Promise.resolve()
  sessionState.value = { ...sessionState.value, user: { id: 7, role } as User }
  root = window.document.createElement(`div`) as unknown as HTMLElement
  window.document.body.appendChild(root as never)
  const { hook, history } = memoryLocation({ path: `/days/${date}`, record: true })
  await act(() =>
    render(
      <Router hook={hook}>
        <DayView date={date} />
      </Router>,
      root!,
    )
  )
  return { calls, history, text: () => root!.textContent ?? `` }
}

describe(`DayView`, () => {
  it(`redirects non-operators to home without reading`, async () => {
    const page = await drawDay(`2026-12-16`, UserRole.VIEWER)
    expect(page.calls).toEqual([])
    expect(page.history.at(-1)).toBe(SCREEN_PATHS.home)
  })

  it(`waits for selectionStore.known before opening with the selected group`, async () => {
    selectionStore.known.value = false
    const page = await drawDay(`2026-12-16`)
    expect(page.calls).toEqual([])
    await act(() => {
      selectionStore.groupId.value = GROUP_A
      selectionStore.known.value = true
    })
    expect(page.calls).toEqual([{ date: `2026-12-16`, group: GROUP_A }])
  })

  it(`short-circuits invalid calendar dates without calling the store`, async () => {
    const page = await drawDay(`2026-02-30`)
    expect(page.calls).toEqual([])
    expect(page.text()).toContain(DAY_TEXT.invalidTitle)
    expect(page.text()).toContain(`2026-02-30`)
  })
})
