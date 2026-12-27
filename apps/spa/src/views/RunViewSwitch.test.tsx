/**
 * Results that arrive after the person moved to another run (spy4x/issuemill#2224), on the run page
 * in a happy-dom page. Each request is answered after the switch; reads come from a stubbed `fetch`.
 */
import "@preact/signals"
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import type { EngineRunPage } from "@domain/engine"
import app from "@i18n/app/en.ts"
import appAr from "@i18n/app/ar.ts"
import { createTranslator } from "@spy4x/platform/universal/i18n"
import { ENGLISH, I18nContext } from "@spy4x/preact-ui/i18n"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { engineAnswers } from "../state/engine-answers.ts"
import { engineReads } from "../state/engine-reads.ts"
import { engineRunStore } from "../state/engine-run.ts"
import { MessageFailure, type MessageOutcome } from "../state/run-message.ts"
import type { StopOutcome } from "../state/run-stop.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"
import { messageCalls, runPageActions, RunView, stopCalls } from "./RunView.tsx"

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
const realMessage = messageCalls.request
const realStop = stopCalls.request

const A = `01a1cd00-0000-7000-8000-00000000000a`
const B = `01a1cd00-0000-7000-8000-00000000000b`
/** A run with no issue, so with no title of its own. */
const C = `01a1cd00-0000-7000-8000-00000000000c`
const ARABIC = createTranslator({
  language: `ar`,
  catalogs: [{ source: app, translation: appAr }],
})
const NOW = `2026-11-11T22:00:00.000Z`
const running = (id: string): EngineRunPage => ({
  now: NOW,
  id,
  name: `tick`,
  mode: 3,
  model: `opus`,
  issue: id === C ? null : `spy4x/seed#2`,
  title: id === C ? null : id === A ? `Run A` : `Run B`,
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
  needsYou: id === C
    ? [{
      project: `seed`,
      kind: `question`,
      title: `Which database?`,
      url: null,
      issue: null,
      runId: C,
      reason: ``,
      options: [],
      context: ``,
      since: NOW,
      ask: true,
      pushedAt: null,
      askId: `01a1cd00-0000-7000-8000-00000000000d`,
      answer: null,
    }]
    : [],
  previousId: null,
  nextId: null,
  messages: [],
})

beforeAll(() => {
  const answer = (input: unknown) => {
    const id = [A, B, C].find((id) => String(input).endsWith(`/api/engine/runs/${id}`))
    return Promise.resolve(
      id
        ? Response.json(running(id))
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
  messageCalls.request = realMessage
  stopCalls.request = realStop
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

/** Lets the page's reads and a request's answer settle. */
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)))

const find = (hook: string) => root.querySelector<HTMLElement>(`[data-e2e="${hook}"]`)

/** Shows run `id`'s page in place of the page shown, as the router's keyed route does. */
async function show(id: string | null, arabic = false): Promise<void> {
  if (!root?.isConnected) {
    root = window.document.createElement(`div`) as unknown as HTMLElement
    window.document.body.appendChild(root as never)
  }
  const { hook } = memoryLocation({ path: id ? `/runs/${id}` : `/` })
  await act(() =>
    render(
      <I18nContext.Provider value={arabic ? ARABIC : ENGLISH}>
        <Router hook={hook}>{id ? <RunView key={id} id={id} /> : <p>Now</p>}</Router>
      </I18nContext.Provider>,
      root,
    )
  )
  await settle()
}

const click = (hook: string) => act(() => (find(hook) as HTMLButtonElement).click())
const field = () => root.querySelector<HTMLTextAreaElement>(`textarea`)

/** Types `text` in the open message form. */
const type = (text: string) =>
  act(() => {
    const area = field()!
    area.value = text
    area.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
  })

/** Opens the page's message form, writes `text` and sends it. */
async function send(text: string): Promise<void> {
  await click(`engine-run-message`)
  await type(text)
  await act(() =>
    void find(`engine-run-message-form`)!.dispatchEvent(
      new window.SubmitEvent(`submit`, { bubbles: true, cancelable: true }) as unknown as Event,
    )
  )
}

/** Holds each message until the test answers it. */
function heldMessages() {
  const held: ((outcome: MessageOutcome) => void)[] = []
  messageCalls.request = () => new Promise((answer) => held.push(answer))
  return held
}

/** Holds each stop until the test answers it. */
function heldStops() {
  const held: ((outcome: StopOutcome) => void)[] = []
  stopCalls.request = () => new Promise((answer) => held.push(answer))
  return held
}

const openStop = () => act(() => runPageActions.value!.openStop())

/** The toasts' titles, without the marks that isolate a run's own words. */
const toastTitles = () =>
  toasts.list.value.map((toast) => toast.title?.replace(/[\u2068\u2069]/g, ``))

const FAILED: MessageOutcome = { kind: `failed`, failure: MessageFailure.Failed }

it(`restores a run question's note on return until sign-out`, async () => {
  await show(C)
  await type(`Use Postgres`)
  await show(null)
  await show(C)
  expect(field()?.value).toBe(`Use Postgres`)
  await show(null)
  engineReads.reset()
  await show(C)
  expect(field()?.value).toBe(``)
})

const saved = { id: A, kind: `answer` as const, at: NOW, note: `SQLite`, option: null }

it(`leaves the run note blank after another tab answers and undoes`, async () => {
  await show(C)
  await type(`Use Postgres`)
  const key = running(C).needsYou[0].askId!
  await act(() => engineRunStore.applyAnswer(key, saved))
  await act(() => engineRunStore.applyAnswer(key, null))
  expect(field()?.value).toBe(``)
})

it(`keeps a new draft when the previous run snapshot predates Undo`, async () => {
  await show(C)
  const key = running(C).needsYou[0].askId!
  await act(() => engineRunStore.applyAnswer(key, saved))
  await show(null)
  engineAnswers.notes.set(key, `After Undo`)
  await show(C)
  expect(field()?.value).toBe(`After Undo`)
})

describe(`a message answered after the person moved on`, () => {
  it(`leaves a failed message's error on its own run, nothing on the run shown`, async () => {
    const held = heldMessages()
    await show(A)
    await send(`For A`)
    await show(B)
    await click(`engine-run-message`)
    await act(() => held[0](FAILED))
    await settle()
    expect(!!find(`engine-run-message-error`)).toBe(false)
    expect(field()!.value).toBe(``)
    await show(A)
    expect(field()?.value).toBe(`For A`)
    expect(!!find(`engine-run-message-error`)).toBe(true)
  })

  it(`shows the failure on a run the person went back to before it arrived`, async () => {
    const held = heldMessages()
    await show(A)
    await send(`For A`)
    await show(B)
    await show(A)
    await act(() => held[0](FAILED))
    await settle()
    expect(field()?.value).toBe(`For A`)
    expect(!!find(`engine-run-message-error`)).toBe(true)
  })

  it(`keeps the other run's draft when a message is sent`, async () => {
    const held = heldMessages()
    await show(A)
    await send(`For A`)
    await show(B)
    await click(`engine-run-message`)
    await type(`Half written for B`)
    await act(() => held[0]({ kind: `sent` }))
    await settle()
    expect(field()!.value).toBe(`Half written for B`)
  })

  it(`shows a run closed again once its form has nothing left in it`, async () => {
    const held = heldMessages()
    await show(A)
    await click(`engine-run-message`)
    await type(` `)
    await show(B)
    await send(`For B`)
    await show(A)
    expect(!!field()).toBe(false)
    await act(() => held[0]({ kind: `sent` }))
    await settle()
    await show(B)
    expect(!!field()).toBe(false)
  })

  it(`forgets a failure whose text the person deleted before leaving`, async () => {
    const held = heldMessages()
    await show(A)
    await send(`For A`)
    await act(() => held[0](FAILED))
    await settle()
    expect(!!find(`engine-run-message-error`)).toBe(true)
    await type(``)
    await show(B)
    await show(A)
    await click(`engine-run-message`)
    expect(!!find(`engine-run-message-error`)).toBe(false)
  })

  it(`drops every run's draft on sign-out`, async () => {
    await show(A)
    await click(`engine-run-message`)
    await type(`Mine`)
    await show(null)
    engineReads.reset()
    await show(A)
    expect(!!field()).toBe(false)
    await click(`engine-run-message`)
    expect(field()!.value).toBe(``)
  })
})

const STOPS: { name: string; outcome: StopOutcome }[] = [
  {
    name: `landed`,
    outcome: { kind: `asked`, stop: { askedAt: NOW, deadline: null, now: false } },
  },
  { name: `found the run ended`, outcome: { kind: `ended`, message: null } },
  { name: `failed`, outcome: { kind: `failed`, message: `Nope` } },
]

describe(`a stop answered after the person moved on`, () => {
  for (const button of [`wrap`, `now`]) {
    for (const { name, outcome } of STOPS) {
      it(`leaves the other run's dialog alone when A's ${button} stop ${name}`, async () => {
        const held = heldStops()
        await show(A)
        await openStop()
        await click(`engine-run-stop-dialog-${button}`)
        await show(B)
        await openStop()
        const busy = find(`engine-run-stop-dialog-${button}`)?.getAttribute(`aria-busy`)
        await act(() => held[0](outcome))
        await settle()
        expect(!!find(`engine-run-stop-dialog-${button}`)).toBe(true)
        expect(!!find(`engine-run-stop-error`)).toBe(false)
        expect(busy).not.toBe(`true`)
        expect(toastTitles()).toEqual([`#2 Run A`])
      })
    }
  }

  it(`says a failure in a toast once its dialog's page was left for another page`, async () => {
    const held = heldStops()
    await show(A)
    await openStop()
    await click(`engine-run-stop-dialog-wrap`)
    await show(null)
    await act(() => held[0]({ kind: `failed`, message: `Nope` }))
    await settle()
    expect(toasts.list.value.map((toast) => toast.body)).toEqual([`Nope`])
  })

  // Marks around marks hide every letter from the browser, which then lays Arabic out left to right.
  it(`isolates a toast's title once, whether its words are the run's or the app's`, async () => {
    const held = heldStops()
    for (const id of [A, C]) {
      await show(id, true)
      await openStop()
      await click(`engine-run-stop-dialog-wrap`)
    }
    for (const answer of held) await act(() => answer({ kind: `ended`, message: null }))
    await settle()
    const titles = toasts.list.value.map((toast) => toast.title!)
    expect(titles).toContain(`\u2068#2 Run A\u2069`)
    expect(titles.find((title) => title.includes(appAr[`RunName.lead`]))).toMatch(
      /^\u2068[^\u2068\u2069]+\u2069، \u2068[^\u2068\u2069]+\u2069$/,
    )
  })

  it(`keeps one run's toast when another run's stop answers`, async () => {
    const held = heldStops()
    for (const id of [A, B]) {
      await show(id)
      await openStop()
      await click(`engine-run-stop-dialog-wrap`)
    }
    await show(null)
    expect(held).toHaveLength(2)
    await act(() => held[0]({ kind: `failed`, message: `Nope` }))
    await act(() => held[1]({ kind: `failed`, message: `Nope` }))
    await settle()
    expect(toastTitles().sort()).toEqual([`#2 Run A`, `#2 Run B`])
  })

  it(`asks once while a run's stop is on its way, also after leaving and coming back`, async () => {
    const held = heldStops()
    await show(A)
    await openStop()
    await click(`engine-run-stop-dialog-wrap`)
    await click(`engine-run-stop-dialog-wrap`)
    await show(B)
    await show(A)
    await openStop()
    expect(find(`engine-run-stop-dialog-wrap`)?.getAttribute(`aria-busy`)).toBe(`true`)
    await click(`engine-run-stop-dialog-wrap`)
    expect(held).toHaveLength(1)
    await act(() => held[0]({ kind: `failed`, message: `Nope` }))
    await settle()
    expect(find(`engine-run-stop-error`)?.textContent).toContain(`Nope`)
  })
})
