/**
 * A question recorded after the person moved to another chat page (spy4x/issuemill#2224), on the
 * chat pages in a happy-dom page. The command is swapped on the app's store; its reads are refused
 * by a stubbed `fetch`.
 */
import "@preact/signals"
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { type ChatSent, engineChatStore } from "../state/engine-chat.ts"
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
      <Router hook={tracked}>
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
