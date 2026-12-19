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
import { dockSetting } from "../state/decision-dock.ts"
import { engineAnswers } from "../state/engine-answers.ts"
import { engineOverviewStore, needsYouStore } from "../state/engine-overview.ts"
import { sessionState } from "../state/session.ts"
import { DecisionDockView } from "./DecisionDockView.tsx"
import { nowPageActions, NowView } from "./NowView.tsx"

const window = new Window({ url: `http://app.localhost/` })
const NAMES = [`window`, `document`, `location`, `history`, `fetch`, `ResizeObserver`] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
const ownNavigator = Object.getOwnPropertyDescriptor(globalThis, `navigator`)
const ownUndo = engineAnswers.undo
const ownOpen = engineOverviewStore.open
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
  engineOverviewStore.overview.value = null
  engineOverviewStore.open = ownOpen
  engineAnswers.offer.value = null
  engineAnswers.undo = ownUndo
  sessionState.value = { ...sessionState.value, user: null }
})

afterAll(async () => {
  Object.assign(globalThis, own)
  if (ownNavigator) Object.defineProperty(globalThis, `navigator`, ownNavigator)
  await window.happyDOM.close()
})

/** Draws Now and the dock over the same two decisions, the dock `open` or collapsed. */
async function mount(open: boolean): Promise<void> {
  const overview: EngineOverview = {
    now: NOW,
    project: null,
    repo: null,
    projects: [`seed`],
    empty: false,
    banner: {
      now: NOW,
      paused: null,
      todayMicros: 0,
      limitsUsd: 200,
      held: [],
      runs: [],
      stalls: [],
      lastImport: NOW,
    },
    todayMicros: 0,
    kpis: {
      merged7: 0,
      cost7Micros: 0,
      merged30: 0,
      cost30Micros: 0,
      runsToday: 0,
      runningNow: 0,
      failed7: 0,
    },
    daily: { days: [], kinds: {} },
    runs: [],
    running: [],
    anyLeadLimit: true,
    leadLimit: null,
    spend7Micros: null,
    account: null,
    review: null,
    waiting: { rows: [NEWER, OLDER], checkedAt: NOW, failures: [] },
    queue: { counts: {}, open: [] },
    acrossProjects: null,
  }
  engineOverviewStore.open = () => () => {}
  engineOverviewStore.overview.value = overview
  needsYouStore.overview.value = overview
  sessionState.value = { ...sessionState.value, user: { id: 7, role: UserRole.OPERATOR } as User }
  dockSetting.open.value = open
  root = window.document.createElement(`div`) as unknown as HTMLElement
  window.document.body.appendChild(root as never)
  const { hook } = memoryLocation({ path: `/` })
  await act(() =>
    render(
      <Router hook={hook}>
        <NowView />
        <DecisionDockView />
      </Router>,
      root!,
    )
  )
}

const one = (e2e: string) => document.querySelector<HTMLElement>(`[data-e2e=${e2e}]`)
const question = () => window.document.querySelector(`[data-e2e=dock-body] h2`)

describe(`Now with the dock`, () => {
  it(`opens a collapsed dock on its newest question with Answer next`, async () => {
    await mount(false)
    await act(() => one(`now-answer-next`)!.click())
    expect(dockSetting.open.value).toBe(true)
    expect(question()?.textContent).toBe(`Newer?`)
    expect(window.document.activeElement).toBe(question())
  })

  it(`opens the dock on the row that was clicked`, async () => {
    await mount(true)
    const rows = [...document.querySelectorAll<HTMLElement>(`[data-e2e=now-needs-row] button`)]
    await act(() => rows.find((button) => button.textContent?.includes(`Older?`))!.click())
    expect(question()?.textContent).toBe(`Older?`)
    expect(window.document.activeElement).toBe(question())
  })

  it(`opens the dock on the palette's row, which Now hands over by its key`, async () => {
    await mount(false)
    await act(() => nowPageActions.value!.openAsk(waitingKey(OLDER)))
    expect(dockSetting.open.value).toBe(true)
    expect(question()?.textContent).toBe(`Older?`)
  })

  it(`undoes once on Ctrl+Z, though Now and the dock are both mounted`, async () => {
    let undone = 0
    engineAnswers.undo = () => {
      undone++
      engineAnswers.offer.value = null
      return Promise.resolve({ kind: `none` })
    }
    await mount(true)
    await act(() => {
      engineAnswers.offer.value = {
        id: `01900000-0000-7000-8000-0000000000c1`,
        key: `x`,
        done: false,
      }
    })
    await act(() => {
      window.document.body.dispatchEvent(
        new window.KeyboardEvent(`keydown`, {
          key: `z`,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(undone).toBe(1)
  })
})
