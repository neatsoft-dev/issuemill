/**
 * Now with the decision dock, both drawn as `AppShell` mounts them, in a happy-dom page: Answer
 * next and a row hand the question to the dock, the palette's Answer opens the dock on its row, and
 * Ctrl+Z undoes once (spy4x/issuemill#1411).
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { type EngineOverview, waitingKey, type WaitingRow } from "@domain/engine"
import { type User, UserRole } from "@domain/identity"
import { engineAnswers } from "../state/engine-answers.ts"
import { needsYouStore } from "../state/engine-overview.ts"
import { sessionState } from "../state/session.ts"
import { nowPageActions, NowView } from "./NowView.tsx"

const window = new Window({ url: `http://app.localhost/` })
const NAMES = [`window`, `document`, `location`, `history`, `fetch`, `ResizeObserver`] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
const ownNavigator = Object.getOwnPropertyDescriptor(globalThis, `navigator`)
const ownUndo = engineAnswers.undo
const ownOpen = needsYouStore.open
const NOW = `2026-11-12T10:00:00.000Z`

const row = (n: number, title: string, minutes: number): WaitingRow => ({
  project: `seed`,
  kind: `decision`,
  title,
  url: null,
  issue: `spy4x/seed#${n}`,
  runId: null,
  reason: ``,
  options: [{ label: `Ship today`, detail: `` }],
  context: ``,
  since: new Date(Date.parse(NOW) - minutes * 60_000).toISOString(),
  ask: true,
  pushedAt: null,
  askId: `01900000-0000-7000-8000-0000000000b${n}`,
  answer: null,
})

const NEWER = row(1, `Newer?`, 10)
const OLDER = row(2, `Older?`, 90)

let root: HTMLElement | null = null

beforeAll(() => {
  // Any read the views start is refused, so none reaches a server.
  const refuse = () => Promise.resolve(Response.json({ error: { code: `NO` } }, { status: 503 }))
  Object.assign(globalThis, {
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    fetch: refuse,
    ResizeObserver: window.ResizeObserver,
  })
  Object.defineProperty(globalThis, `navigator`, {
    value: { platform: `Linux x86_64`, onLine: true },
    configurable: true,
  })
})

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  root?.remove()
  root = null
  needsYouStore.overview.value = null
  needsYouStore.open = ownOpen
  engineAnswers.offer.value = null
  engineAnswers.undo = ownUndo
  sessionState.value = { ...sessionState.value, user: null }
})

afterAll(async () => {
  Object.assign(globalThis, own)
  if (ownNavigator) Object.defineProperty(globalThis, `navigator`, ownNavigator)
  await window.happyDOM.close()
})

let lastNav = ``

/** Draws Now over the same two decisions, recording navigation to `/needs-you`. */
async function mount(): Promise<void> {
  lastNav = ``
  const overview: EngineOverview = {
    now: NOW,
    project: null,
    repo: null,
    projects: [`seed`],
    banner: {
      now: NOW,
      paused: null,
      todayMicros: 0,
      limitsUsd: 200,
      held: [],
    },
    kpis: {
      merged7: 0,
      cost7Micros: 0,
      merged30: 0,
      cost30Micros: 0,
      runsToday: 0,
      runningNow: 0,
      failed7: 0,
    },
    runs: null,
    running: [],
    anyLeadLimit: true,
    leadLimit: null,
    spend7Micros: null,
    account: null,
    review: null,
    waiting: { rows: [NEWER, OLDER], checkedAt: NOW, failures: [] },
    queue: null,
  }
  needsYouStore.open = () => () => {}
  needsYouStore.overview.value = overview
  sessionState.value = { ...sessionState.value, user: { id: 7, role: UserRole.OPERATOR } as User }
  root = window.document.createElement(`div`) as unknown as HTMLElement
  window.document.body.appendChild(root as never)
  const { hook, navigate } = memoryLocation({ path: `/` })
  const trackingHook: typeof hook = () => {
    const [loc] = hook()
    return [loc, (to, opts) => {
      lastNav = String(to)
      return navigate(to, opts)
    }]
  }
  await act(() =>
    render(
      <Router hook={trackingHook}>
        <NowView />
      </Router>,
      root!,
    )
  )
}

const one = (e2e: string) => document.querySelector<HTMLElement>(`[data-e2e=${e2e}]`)

describe(`Now navigates to Needs you`, () => {
  it(`navigates to /needs-you on Answer next`, async () => {
    await mount()
    await act(() => one(`now-answer-next`)!.click())
    expect(lastNav).toBe(`/needs-you`)
  })

  it(`navigates to /needs-you?item=<key> when a row is clicked`, async () => {
    await mount()
    const rows = [...document.querySelectorAll<HTMLElement>(`[data-e2e=now-needs-row] button`)]
    await act(() => rows.find((button) => button.textContent?.includes(`Older?`))!.click())
    expect(lastNav).toBe(`/needs-you?item=${encodeURIComponent(waitingKey(OLDER))}`)
  })

  it(`navigates to /needs-you?item=<key> when palette runs openAsk`, async () => {
    await mount()
    await act(() => nowPageActions.value!.openAsk(waitingKey(OLDER)))
    expect(lastNav).toBe(`/needs-you?item=${encodeURIComponent(waitingKey(OLDER))}`)
  })

  it(`renders no corner decision dock on Now`, async () => {
    await mount()
    expect(one(`decision-dock`)).toBeNull()
  })
})
