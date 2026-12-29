/**
 * "Stop all runs" answered after the person moved to another project (spy4x/issuemill#2224), on the
 * project page in a happy-dom page. Reads come from a stubbed `fetch`.
 */
import "@preact/signals"
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import type { EngineOverview } from "@domain/engine"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { engineReads } from "../state/engine-reads.ts"
import type { StopAllResult } from "@ui/project-text.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"
import { projectPageActions, ProjectView, stopAllCalls } from "./ProjectView.tsx"

const window = new Window({ url: `http://app.localhost/` })
const NAMES = [
  `document`,
  `location`,
  `history`,
  `getComputedStyle`,
  `requestAnimationFrame`,
  `cancelAnimationFrame`,
  `HTMLElement`,
  `Element`,
  `fetch`,
  `CSS`,
  `FormData`,
] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
const signedOut = sessionState.value
const realStopAll = stopAllCalls.request

const NOW = `2026-11-11T22:00:00.000Z`
const overview = (project: string): EngineOverview => ({
  now: NOW,
  project,
  repo: null,
  projects: [`alpha`, `beta`],
  kpis: {
    merged7: 0,
    cost7Micros: 0,
    merged30: 0,
    cost30Micros: 0,
    runsToday: 1,
    runningNow: 1,
    failed7: 0,
  },
  runs: [],
  running: [{
    id: `01a1cd00-0000-7000-8000-00000000000a`,
    name: `lead`,
    project,
    mode: 3,
    title: `Fix the sync`,
    parent: null,
    parentIssue: null,
    issue: null,
    status: `running`,
    startedAt: NOW,
    endedAt: null,
    costMicros: 0,
    reviewRounds: null,
    ciWaitSec: null,
    note: ``,
  }],
  anyLeadLimit: true,
  leadLimit: 1,
  spend7Micros: null,
  account: null,
  review: null,
  waiting: { rows: [], checkedAt: NOW, failures: [] },
  queue: null,
  banner: null,
})

beforeAll(() => {
  const answer = (input: unknown) => {
    const name = [`alpha`, `beta`].find((name) => String(input).endsWith(`/projects/${name}`))
    return Promise.resolve(
      name
        ? Response.json(overview(name))
        : Response.json({ error: { code: `NO`, message: `No` } }, { status: 503 }),
    )
  }
  Object.assign(
    globalThis,
    Object.fromEntries(NAMES.map((name) => {
      if (name === `fetch`) return [name, answer]
      const value = (window as unknown as Record<string, unknown>)[name]
      return [
        name,
        typeof value === `function` && !/^[A-Z]/.test(name) ? value.bind(window) : value,
      ]
    })),
  )
  sessionState.value = {
    ...signedOut,
    isReady: true,
    user: {
      id: 1,
      firstName: `Ada`,
      lastName: `Lovelace`,
      mfa: UserMFAStatus.NOT_CONFIGURED,
      role: UserRole.ADMIN,
      createdAt: new Date(`2026-10-01T00:00:00Z`),
      updatedAt: new Date(`2026-10-01T00:00:00Z`),
      deletedAt: null,
      lastLoginAt: new Date(`2026-10-01T00:00:00Z`),
    },
  }
})

afterAll(async () => {
  Object.assign(globalThis, own)
  stopAllCalls.request = realStopAll
  sessionState.value = signedOut
  await window.happyDOM.close()
})

let root: HTMLElement

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  engineReads.reset()
  for (const toast of [...toasts.list.value]) toasts.remove(toast.id)
})

const settle = () => act(() => new Promise((done) => setTimeout(done, 0)))

/** Shows `name`'s page in place of the page shown, as the router's keyed route does. */
async function show(name: string): Promise<void> {
  if (!root?.isConnected) {
    root = window.document.createElement(`div`) as unknown as HTMLElement
    window.document.body.appendChild(root as never)
  }
  const { hook } = memoryLocation({ path: `/projects/${name}` })
  await act(() =>
    render(
      <Router hook={hook}>
        <ProjectView key={name} name={name} />
      </Router>,
      root,
    )
  )
  await settle()
}

const confirmButton = () =>
  root.querySelector<HTMLButtonElement>(`[data-e2e="project-stop-confirm"]`)
const openStopAll = () => act(() => projectPageActions.value!.openStopAll())
const confirm = () => act(() => confirmButton()!.click())

/** Holds each project's stop until the test answers it. */
function heldStops() {
  const held: { project: string; answer: (result: StopAllResult) => void }[] = []
  stopAllCalls.request = (project) => new Promise((answer) => held.push({ project, answer }))
  return held
}

const ASKED: StopAllResult = { asked: 1, ended: 0, failed: [] }

for (const role of [UserRole.OPERATOR, UserRole.SUPERVISOR]) {
  it(`drops project commands and the open confirmation on downgrade to ${UserRole[role]}`, async () => {
    const admin = sessionState.value
    try {
      await show(`alpha`)
      expect(projectPageActions.value?.stopAll).toBe(true)
      await openStopAll()
      expect(confirmButton()).not.toBeNull()
      await act(() => {
        sessionState.value = { ...admin, user: { ...admin.user!, role } }
      })
      expect(projectPageActions.value).toBeNull()
      expect(confirmButton()).toBeNull()
      expect(root.querySelector(`[role="spinbutton"]`)).toBeNull()
      await show(`beta`)
      expect(root.querySelector(`[data-e2e="project-title"]`)?.textContent).toBe(`beta`)
      expect(projectPageActions.value).toBeNull()
    } finally {
      await act(() => {
        sessionState.value = admin
      })
    }
    expect(root.querySelector(`[role="spinbutton"]`)).not.toBeNull()
    expect(confirmButton()).toBeNull()
  })
}

describe(`"Stop all runs" answered after the person moved on`, () => {
  const RESULTS: { name: string; result: StopAllResult }[] = [
    { name: `landed`, result: ASKED },
    { name: `found the runs ended`, result: { asked: 0, ended: 1, failed: [] } },
    { name: `failed`, result: { asked: 0, ended: 0, failed: [`Nope`] } },
  ]
  for (const { name, result } of RESULTS) {
    it(`leaves the other project's dialog alone when the stop ${name}, and names it`, async () => {
      const held = heldStops()
      await show(`alpha`)
      await openStopAll()
      await confirm()
      await show(`beta`)
      expect(!!confirmButton()).toBe(false)
      await openStopAll()
      const busy = confirmButton()!.getAttribute(`aria-busy`)
      await act(() => held[0].answer(result))
      await settle()
      expect(!!confirmButton()).toBe(true)
      expect(busy).not.toBe(`true`)
      expect(toasts.list.value.map((toast) => toast.title)).toEqual([`alpha`])
    })
  }

  it(`sends each project's stop once while both are on their way`, async () => {
    const held = heldStops()
    await show(`alpha`)
    await openStopAll()
    await confirm()
    await confirm()
    await show(`beta`)
    await openStopAll()
    await confirm()
    await show(`alpha`)
    expect(!!confirmButton()).toBe(false)
    await openStopAll()
    expect(confirmButton()!.getAttribute(`aria-busy`)).toBe(`true`)
    await confirm()
    expect(held.map((stop) => stop.project)).toEqual([`alpha`, `beta`])
    await act(() => held[1].answer(ASKED))
    await settle()
    expect(confirmButton()!.getAttribute(`aria-busy`)).toBe(`true`)
    await act(() => held[0].answer(ASKED))
    await settle()
    expect(!!confirmButton()).toBe(false)
  })
})
