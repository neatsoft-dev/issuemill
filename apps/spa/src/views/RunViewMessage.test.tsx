/**
 * The run page wired to the run store, in a browser DOM (happy-dom): a message the API refuses
 * because the run ended. The store's reads answer from a stubbed `fetch`; the send goes through
 * `messageCalls.request`, swapped here, since the real one needs the app's socket.
 */
import "@preact/signals"
import { expect } from "@std/expect"
import { afterAll, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import type { EngineRunPage } from "@domain/engine"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { engineRunStore } from "../state/engine-run.ts"
import { runForm } from "../state/run-forms.ts"
import { MessageFailure } from "../state/run-message.ts"
import { sessionState } from "../state/session.ts"
import { messageCalls, RunView } from "./RunView.tsx"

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
const realRequest = messageCalls.request

const ID = `01a1cd00-0000-7000-8000-000000000001`
const NOW = `2026-11-11T22:00:00.000Z`
const RUNNING: EngineRunPage = {
  now: NOW,
  id: ID,
  name: `tick`,
  mode: 3,
  model: `opus`,
  issue: `spy4x/seed#2`,
  title: `Fix the sync`,
  project: `seed`,
  repo: `spy4x/seed`,
  status: `running`,
  activity: `Claiming #2.`,
  startedAt: `2026-11-11T21:00:00.000Z`,
  endedAt: null,
  costMicros: 1_250_000,
  turns: 12,
  report: null,
  parent: null,
  reviewRounds: null,
  ciWaitSec: null,
  events: [],
  lessons: [],
  links: [],
  stop: null,
  stoppable: true,
  needsYou: [],
  previousId: null,
  nextId: null,
  messages: [],
}
const ENDED: EngineRunPage = { ...RUNNING, status: `done`, stoppable: false, endedAt: NOW }

/** What the stubbed API answers: the run, ended once `ended` is set, after `gate` lets it. */
const api = { ended: false, reads: 0, gate: Promise.resolve() }

beforeAll(() => {
  const answer = async (input: unknown) => {
    if (!String(input).endsWith(`/api/engine/runs/${ID}`)) {
      return Response.json({ error: { code: `NO`, message: `No` } }, { status: 503 })
    }
    api.reads++
    if (api.ended) await api.gate
    return Response.json(api.ended ? ENDED : RUNNING)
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
  messageCalls.request = realRequest
  sessionState.value = signedOut
  engineRunStore.reset()
  await window.happyDOM.close()
})

/** Lets the page's reads and the send settle. */
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)))

const find = (root: Element, hook: string) => root.querySelector(`[data-e2e="${hook}"]`)

describe(`RunView`, () => {
  it(`keeps the draft and the ended error with Copy instructions, then shows the run ended`, async () => {
    const sent: string[] = []
    messageCalls.request = (_id, text) => {
      sent.push(text)
      api.ended = true
      return Promise.resolve({ kind: `failed`, failure: MessageFailure.Ended })
    }
    let letRead = () => {}
    api.gate = new Promise<void>((done) => letRead = done)
    const { hook } = memoryLocation({ path: `/runs/${ID}` })
    const root = window.document.createElement(`div`) as unknown as HTMLElement
    window.document.body.appendChild(root as never)
    try {
      await act(() =>
        render(
          <Router hook={hook}>
            <RunView id={ID} />
          </Router>,
          root,
        )
      )
      await settle()
      expect(engineRunStore.run.value?.status).toBe(`running`)
      await act(() => (find(root, `engine-run-message`) as HTMLButtonElement).click())
      const { messageDraft, messageError } = runForm(ID)
      await act(() => void (messageDraft.value = `Hold on`))
      const readsBefore = api.reads
      const form = find(root, `engine-run-message-form`) as HTMLFormElement
      await act(() =>
        void form.dispatchEvent(
          new window.SubmitEvent(`submit`, { bubbles: true, cancelable: true }) as unknown as Event,
        )
      )
      await settle()
      // Refused: the draft stays, the ended error shows with Copy instructions, and the run reads again.
      expect(sent).toEqual([`Hold on`])
      expect(api.reads).toBe(readsBefore + 1)
      expect([messageDraft.value, messageError.value]).toEqual([`Hold on`, MessageFailure.Ended])
      expect(find(root, `engine-run-message-error`)?.textContent).toContain(`The run ended`)
      expect(find(root, `engine-run-message-error-copy`)?.textContent).toBe(`Copy instructions`)
      // The read answers: the page shows the run ended, the draft in a notice with Copy instructions.
      await act(() => letRead())
      await settle()
      expect(engineRunStore.run.value?.status).toBe(`done`)
      expect(find(root, `engine-run-message-form`)).toBe(null)
      expect(find(root, `engine-run-message-ended`)?.textContent).toContain(`Hold on`)
      expect(find(root, `engine-run-message-copy`)?.textContent).toBe(`Copy instructions`)
    } finally {
      await act(() => render(null, root))
      root.remove()
    }
  })
})
