/**
 * The decision dock's wiring (`DecisionDockView`), drawn in a happy-dom page: on a run's page it
 * leaves out that run's rows, which the page answers in place, and while Undo is offered Ctrl+Z
 * takes the answer back (spy4x/issuemill#1023).
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import type { EngineOverview, WaitingRow } from "@domain/engine"
import { dockSetting } from "../state/decision-dock.ts"
import { engineAnswers } from "../state/engine-answers.ts"
import { needsYouStore } from "../state/engine-overview.ts"
import { DecisionDockView } from "./DecisionDockView.tsx"

const window = new Window({ url: `http://app.localhost/` })
const NAMES = [`window`, `document`, `location`, `history`, `fetch`, `ResizeObserver`] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
const ownNavigator = Object.getOwnPropertyDescriptor(globalThis, `navigator`)
const ownUndo = engineAnswers.undo
const RUN = `01900000-0000-7000-8000-0000000000a1`
const OTHER_RUN = `01900000-0000-7000-8000-0000000000a2`

/** A decision that waits on run `runId`, titled `title`. */
const row = (runId: string, title: string, askId: string): WaitingRow => ({
  project: `seed`,
  kind: `decision`,
  title,
  url: null,
  issue: `spy4x/seed#12`,
  runId,
  reason: ``,
  options: [{ label: `Ship today`, detail: `` }],
  context: ``,
  since: `2026-11-12T08:00:00.000Z`,
  ask: true,
  pushedAt: null,
  askId,
  answer: null,
})

let root: HTMLElement | null = null

beforeAll(() => {
  // Any read the view starts is refused, so none reaches a server.
  const refuse = () => Promise.resolve(Response.json({ error: { code: `NO` } }, { status: 503 }))
  Object.assign(globalThis, {
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    fetch: refuse,
    ResizeObserver: window.ResizeObserver,
  })
  // A PC, so `mod` is Control on every machine that runs the tests.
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
  engineAnswers.offer.value = null
  engineAnswers.undo = ownUndo
})

afterAll(async () => {
  Object.assign(globalThis, own)
  if (ownNavigator) Object.defineProperty(globalThis, `navigator`, ownNavigator)
  await window.happyDOM.close()
})

/** Draws the expanded dock at `path` over two runs' decisions. */
async function mount(path: string): Promise<void> {
  needsYouStore.overview.value = {
    waiting: {
      rows: [
        row(RUN, `Ship v2?`, `01900000-0000-7000-8000-0000000000b1`),
        row(OTHER_RUN, `Rename the API?`, `01900000-0000-7000-8000-0000000000b2`),
      ],
    },
  } as unknown as EngineOverview
  dockSetting.open.value = true
  root = window.document.createElement(`div`) as unknown as HTMLElement
  window.document.body.appendChild(root as never)
  const { hook } = memoryLocation({ path })
  await act(() =>
    render(
      <Router hook={hook}>
        <DecisionDockView />
      </Router>,
      root!,
    )
  )
}

const dockText = () => window.document.querySelector(`[data-e2e=decision-dock]`)?.textContent ?? ``

/** Presses Ctrl+Z on the page, the way a person does. */
async function pressUndo(): Promise<void> {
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
}

describe(`DecisionDockView`, () => {
  it(`leaves out the rows of the run whose page is open`, async () => {
    await mount(`/runs/${RUN}`)
    expect(dockText()).toContain(`Rename the API?`)
    expect(dockText()).not.toContain(`Ship v2?`)
    expect(window.document.querySelector(`[data-e2e=decision-dock-position]`)).toBeNull()
  })

  it(`holds every run's rows on a page that is no run's`, async () => {
    await mount(`/projects`)
    expect(dockText()).toContain(`Ship v2?`)
    // The position ("1 of 2") is drawn only while the dock holds more than one row.
    expect(window.document.querySelector(`[data-e2e=decision-dock-position]`)).not.toBeNull()
  })

  it(`takes the answer back with Ctrl+Z only while Undo is offered`, async () => {
    let undone = 0
    engineAnswers.undo = () => {
      undone++
      engineAnswers.offer.value = null
      return Promise.resolve({ kind: `none` })
    }
    await mount(`/projects`)
    await pressUndo()
    expect(undone).toBe(0)
    await act(() => {
      engineAnswers.offer.value = {
        id: `01900000-0000-7000-8000-0000000000c1`,
        key: `seed:x`,
        done: false,
      }
    })
    await pressUndo()
    expect(undone).toBe(1)
    await pressUndo()
    expect(undone).toBe(1)
  })
})
