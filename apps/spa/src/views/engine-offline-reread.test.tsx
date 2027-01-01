/**
 * All groups, Projects and Now read again when the browser goes offline, so the device's copy
 * answers and the page says what it shows is one (spy4x/ringmaster#791). Each view is drawn in a
 * happy-dom page with its store's reads stubbed, then the window says it went offline.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { type ComponentType, render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { type User, UserRole } from "@domain/identity"
import { allGroupsStore, engineProjectsStore } from "../state/engine-projects.ts"
import { needsYouStore } from "../state/engine-overview.ts"
import { sessionState } from "../state/session.ts"
import { AllGroupsView } from "./AllGroupsView.tsx"
import { NowView } from "./NowView.tsx"
import { ProjectsView } from "./ProjectsView.tsx"

/** A store whose open and refresh a test replaces. */
interface ReadingStore {
  open: (...args: never[]) => () => void
  refresh: () => Promise<void>
}

const window = new Window({ url: `http://app.localhost/` })
const NAMES = [`window`, `document`, `location`, `history`, `fetch`] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
let root: HTMLElement | null = null

beforeAll(() => {
  // Any read the views start besides the stubbed ones is refused, so none reaches a server.
  const refuse = () => Promise.resolve(Response.json({ error: { code: `NO` } }, { status: 503 }))
  Object.assign(globalThis, {
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    fetch: refuse,
  })
})

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  root?.remove()
  root = null
  sessionState.value = { ...sessionState.value, user: null }
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

/**
 * Draws `View` at `path` for an operator over `store`, whose open does nothing and whose refresh
 * is counted; dispatches `offline` on the window, then `online` again; answers the refreshes
 * counted before the offline event and after it.
 */
async function readsOnOffline(
  View: ComponentType,
  path: string,
  store: ReadingStore,
): Promise<{ before: number; after: number }> {
  const { open, refresh } = store
  let refreshes = 0
  store.open = () => () => {}
  store.refresh = () => {
    refreshes++
    return Promise.resolve()
  }
  try {
    sessionState.value = {
      ...sessionState.value,
      user: { id: 7, role: UserRole.OPERATOR } as User,
    }
    root = window.document.createElement(`div`) as unknown as HTMLElement
    window.document.body.appendChild(root as never)
    const { hook } = memoryLocation({ path })
    await act(() =>
      render(
        <Router hook={hook}>
          <View />
        </Router>,
        root!,
      )
    )
    const before = refreshes
    await act(() => void window.dispatchEvent(new window.Event(`offline`)))
    const after = refreshes
    await act(() => void window.dispatchEvent(new window.Event(`online`)))
    return { before, after }
  } finally {
    store.open = open
    store.refresh = refresh
  }
}

describe(`An engine page going offline`, () => {
  it(`clears the All groups pause when the store expires it with no accounts`, async () => {
    const { projects, engine } = allGroupsStore
    const previous = { projects: projects.value, engine: engine.value }
    try {
      projects.value = []
      engine.value = { pause: `Maintenance`, pauseUntil: `2030-01-01T14:30:00Z`, ceiling: 0 }
      await readsOnOffline(AllGroupsView, `/limits/groups`, allGroupsStore)
      const verdict = () =>
        root!.querySelector(`[data-e2e="all-groups-verdict"]`)?.textContent ?? null
      expect(verdict()).toContain(`Maintenance`)
      await act(() => {
        engine.value = { pause: null, pauseUntil: null, ceiling: 0 }
      })
      expect(verdict()).toBeNull()
    } finally {
      projects.value = previous.projects
      engine.value = previous.engine
    }
  })

  it(`reads All groups again, so its copy shows with the time it was taken`, async () => {
    const reads = await readsOnOffline(AllGroupsView, `/limits/groups`, allGroupsStore)
    expect(reads).toEqual({ before: 0, after: 1 })
  })

  it(`reads Projects again, so its copy shows with the time it was taken`, async () => {
    const reads = await readsOnOffline(ProjectsView, `/projects`, engineProjectsStore)
    expect(reads).toEqual({ before: 0, after: 1 })
  })

  it(`reads Now again, so its copy shows with the time it was taken`, async () => {
    const reads = await readsOnOffline(NowView, `/`, needsYouStore)
    expect(reads).toEqual({ before: 0, after: 1 })
  })
})
