/**
 * The Limits page draws its Pushes group, and reads the push state, for an administrator only: the
 * API refuses an operator, since the topic is enough to subscribe on a public ntfy server
 * (spy4x/issuemill#905). The view is drawn in a happy-dom page with its stores' opens stubbed.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { type User, UserRole } from "@domain/identity"
import { engineProjectsStore } from "../state/engine-projects.ts"
import { enginePushesStore } from "../state/engine-pushes.ts"
import { sessionState } from "../state/session.ts"
import { LimitsView } from "./LimitsView.tsx"

const window = new Window({ url: `http://app.localhost/` })
const NAMES = [`window`, `document`, `location`, `history`, `fetch`] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
let root: HTMLElement | null = null

beforeAll(() => {
  // Any read the view starts besides the stubbed ones is refused, so none reaches a server.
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
  engineProjectsStore.reset()
  enginePushesStore.reset()
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

/** Draws Limits for a person of `role`; answers how often the push state was opened for reading. */
async function limitsAs(role: UserRole): Promise<number> {
  const projectsOpen = engineProjectsStore.open
  const pushesOpen = enginePushesStore.open
  let pushReads = 0
  engineProjectsStore.open = () => () => {}
  enginePushesStore.open = () => {
    pushReads++
    return () => {}
  }
  try {
    sessionState.value = { ...sessionState.value, user: { id: 7, role } as User }
    engineProjectsStore.projects.value = []
    engineProjectsStore.engine.value = {
      pause: null,
      pauseUntil: null,
      ceiling: 4,
      loadLimits: undefined,
      priorities: undefined,
      plans: undefined,
    } as never
    enginePushesStore.status.value = { state: null, test: null }
    root = window.document.createElement(`div`) as unknown as HTMLElement
    window.document.body.appendChild(root as never)
    const { hook } = memoryLocation({ path: `/limits` })
    await act(() =>
      render(
        <Router hook={hook}>
          <LimitsView />
        </Router>,
        root!,
      )
    )
    return pushReads
  } finally {
    engineProjectsStore.open = projectsOpen
    enginePushesStore.open = pushesOpen
  }
}

const pushesGroup = () => window.document.querySelector(`[data-e2e="limits-pushes"]`)

describe(`The Limits page's Pushes group`, () => {
  it(`is drawn and read for an administrator`, async () => {
    expect(await limitsAs(UserRole.ADMIN)).toBe(1)
    expect(pushesGroup()).not.toBeNull()
  })

  it(`is neither drawn nor read for an operator`, async () => {
    expect(await limitsAs(UserRole.OPERATOR)).toBe(0)
    expect(window.document.querySelector(`[data-e2e="limits-engine"]`)).not.toBeNull()
    expect(pushesGroup()).toBeNull()
  })
})
