/**
 * The chat pages in a happy-dom page: a question recorded after the person moved to another chat
 * page (spy4x/issuemill#2224), and the typed draft (spy4x/issuemill#2264). The command is swapped
 * on the app's store; its reads are refused by a stubbed `fetch`.
 */
import "@preact/signals"
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import type { EngineChat } from "@domain/engine"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { type ChatSent, engineChatStore } from "../state/engine-chat.ts"
import { engineReads } from "../state/engine-reads.ts"
import { sessionState } from "../state/session.ts"
import { ChatView, NewChatView } from "./ChatView.tsx"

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
const realSend = engineChatStore.send
const realOpen = engineChatStore.open

const A = `01a1cd00-0000-7000-8000-0000000000c1`
const TURN = `01a1cd00-0000-7000-8000-0000000000d1`

beforeAll(() => {
  const answer = () =>
    Promise.resolve(Response.json({ error: { code: `NO`, message: `No` } }, { status: 503 }))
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
  engineChatStore.send = realSend
  engineChatStore.open = realOpen
  sessionState.value = signedOut
  await window.happyDOM.close()
})

let root: HTMLElement
let navigated: string[] = []

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  engineChatStore.reset()
})

const settle = () => act(() => new Promise((done) => setTimeout(done, 0)))

/** Shows the new chat page, or chat `chat`, in place of the page shown. */
async function show(chat: string | null): Promise<void> {
  if (!root?.isConnected) {
    root = window.document.createElement(`div`) as unknown as HTMLElement
    window.document.body.appendChild(root as never)
    navigated = []
  }
  const { hook } = memoryLocation({ path: chat ? `/chat/${chat}` : `/chat` })
  const tracked: typeof hook = (...args) => {
    const [path, navigate] = hook(...args)
    return [path, (to: string) => (navigated.push(to), navigate(to))]
  }
  await act(() =>
    render(
      <Router hook={tracked} searchHook={hook.searchHook}>
        {chat ? <ChatView key={chat} id={chat} /> : <NewChatView />}
      </Router>,
      root,
    )
  )
  await settle()
}

const field = () => root.querySelector<HTMLTextAreaElement>(`textarea`)!

const type = (text: string) =>
  act(() => {
    field().value = text
    field().dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
  })

const submit = () =>
  act(() =>
    void field().form!.dispatchEvent(
      new window.SubmitEvent(`submit`, { bubbles: true, cancelable: true }) as unknown as Event,
    )
  )

/** Holds the question until the test records it. */
function heldSend() {
  const held: ((sent: ChatSent) => void)[] = []
  engineChatStore.send = () => new Promise((answer) => held.push(answer))
  return held
}

const SENT = { chatId: A, turnId: TURN }

/** Chat `A` with one answered question, so its page draws the follow-up form. */
const answered = (): EngineChat => ({
  now: `2026-11-29T10:05:00.000Z`,
  id: A,
  createdAt: `2026-11-29T10:00:00.000Z`,
  context: `none`,
  about: null,
  turns: [{
    id: TURN,
    text: `Why so slow?`,
    askedAt: `2026-11-29T10:00:00.000Z`,
    image: null,
    answer: {
      runId: `01a1cd00-0000-7000-8000-0000000000a1`,
      status: `done`,
      startedAt: `2026-11-29T10:00:00.000Z`,
      endedAt: `2026-11-29T10:02:00.000Z`,
      costMicros: null,
      text: `CI.`,
      error: null,
      tools: [],
      unavailable: false,
    },
  }],
})

/** Shows chat `A`'s page holding `chat`, as its read would. */
async function showChat(chat: EngineChat = answered()): Promise<void> {
  await show(A)
  await act(() => void (engineChatStore.chat.value = chat))
}

for (const page of [`new chat`, `existing chat`]) {
  it(`shows the history limit only for a truncated list on the ${page} page`, async () => {
    if (page === `new chat`) await show(null)
    else await showChat()
    await act(() => root.querySelector<HTMLButtonElement>(`[data-e2e=chat-history-open]`)!.click())
    const { now, createdAt } = answered()
    const chats = Array.from({ length: 50 }, (_, i) => ({
      id: `${A.slice(0, -2)}${String(i).padStart(2, `0`)}`,
      runId: null,
      context: `none` as const,
      createdAt,
      firstQuestion: `Question ${i}`,
      lastAskedAt: createdAt,
      turns: 1,
      costMicros: null,
    }))
    for (const hasMore of [true, false]) {
      await act(() => void (engineChatStore.list.value = { now, chats, hasMore }))
      const list = document.querySelector(`[data-e2e=chat-list]`)!
      expect(list.children.length).toBe(50)
      expect(list.nextElementSibling?.textContent).toBe(
        hasMore ? `Only the 50 most recent chats are shown.` : undefined,
      )
    }
  })
}

describe(`the question draft`, () => {
  it(`keeps focus on the newly selected context after ArrowRight`, async () => {
    await show(null)
    const [first, next] = root.querySelectorAll<HTMLElement>(`[data-e2e=chat-context] [role=radio]`)
    first.focus()
    await act(() => {
      first.dispatchEvent(
        new window.KeyboardEvent(`keydown`, {
          key: `ArrowRight`,
          bubbles: true,
        }) as unknown as Event,
      )
    })
    await settle()
    expect(document.activeElement === next).toBe(true)
    expect(next.getAttribute(`aria-checked`)).toBe(`true`)
  })

  it(`keeps the question when this browser has no microphone`, async () => {
    await show(null)
    await type(`Already typed`)
    const mic = root.querySelector<HTMLButtonElement>(`[data-e2e=chat-mic]`)
    expect(mic).not.toBeNull()
    await act(() => mic!.click())
    await settle()
    expect(root.querySelector(`[role=alert]`)?.textContent).toContain(`microphone`)
    expect(field().value).toBe(`Already typed`)
  })

  it(`is gone after sign-out and a new sign-in on the same tab`, async () => {
    await show(null)
    await type(`What did I spend?`)
    await act(() => render(null, root))
    engineReads.reset()
    await show(null)
    expect(field().value).toBe(``)
  })

  it(`moves with the person between a new chat's form and an open chat's`, async () => {
    await show(null)
    await type(`Half a question`)
    await showChat()
    expect(field().value).toBe(`Half a question`)
    await type(`Half a question, and more`)
    await show(null)
    expect(field().value).toBe(`Half a question, and more`)
  })

  it(`does not draw the turns again while a follow-up is typed`, async () => {
    const chat = answered()
    let reads = 0
    Object.defineProperty(chat.turns[0], `text`, { get: () => (reads++, `Why so slow?`) })
    await showChat(chat)
    const drawn = reads
    expect(drawn).toBeGreaterThan(0)
    await type(`And then?`)
    expect(reads).toBe(drawn)
    expect(field().value).toBe(`And then?`)
  })
})

describe(`a question recorded after the person moved on`, () => {
  it(`opens the new chat while its new chat page is still open, and clears the draft`, async () => {
    const held = heldSend()
    await show(null)
    await type(`  What ran?  `)
    await submit()
    await act(() => held[0](SENT))
    await settle()
    expect(navigated).toEqual([`/chat/${A}`])
    expect(field().value).toBe(``)
  })

  it(`does not pull the person back once they left the new chat page`, async () => {
    const held = heldSend()
    await show(null)
    await type(`What ran?`)
    await submit()
    await show(TURN)
    await act(() => held[0](SENT))
    await settle()
    expect(navigated).toEqual([])
  })

  it(`keeps a draft that is no longer the question sent`, async () => {
    const held = heldSend()
    await show(null)
    await type(`What ran?`)
    await submit()
    await show(TURN)
    await show(null)
    await type(`The next question`)
    await act(() => held[0](SENT))
    await settle()
    expect(field().value).toBe(`The next question`)
  })
})
