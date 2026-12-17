/**
 * Chat's screens in a happy-dom page: a question is typed and asked through the callback, an empty
 * one focuses the field with its error, a refusal takes focus, the answer just asked takes focus,
 * and each answer shows its cost, its run and its tool calls collapsed.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { type ComponentChildren, render } from "preact"
import { useState } from "preact/hooks"
import { act } from "preact/test-utils"
import type { ChatAnswer, ChatListRow, EngineChat } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createTranslator } from "@spy4x/platform/universal/i18n"
import { createFormatters } from "@spy4x/time/format"
import app from "@i18n/app/en.ts"
import appAr from "@i18n/app/ar.ts"
import {
  type ChatAskProps,
  ChatScreen,
  type ChatScreenProps,
  NewChatScreen,
  type NewChatScreenProps,
} from "./chat-screen.tsx"

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  FormData: globalThis.FormData,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
  ResizeObserver: globalThis.ResizeObserver,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  // EnhancedForm reads a form with `new FormData(form)`, which only the DOM's own FormData can do.
  Object.assign(globalThis, {
    document: window.document,
    FormData: window.FormData,
    location: window.location,
    HTMLElement: window.HTMLElement,
    ResizeObserver: window.ResizeObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
  })
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

let root: HTMLElement | null = null

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  document.body.innerHTML = ``
  root = null
})

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` })
const CHAT = `01a1cd00-0000-7000-8000-0000000000c1`
const TURN = `01a1cd00-0000-7000-8000-0000000000d1`
const RUN = `01a1cd00-0000-7000-8000-0000000000a1`

const answer = (over: Partial<ChatAnswer> = {}): ChatAnswer => ({
  runId: RUN,
  status: `done`,
  startedAt: `2026-11-29T10:00:00.000Z`,
  endedAt: `2026-11-29T10:02:00.000Z`,
  costMicros: 420_000,
  text: `It waited on CI for 40 minutes.`,
  error: null,
  tools: [{ at: `2026-11-29T10:00:30.000Z`, detail: `Read runs table` }],
  ...over,
})

const chat = (answers: (ChatAnswer | null)[]): EngineChat => ({
  now: `2026-11-29T10:05:00.000Z`,
  id: CHAT,
  createdAt: `2026-11-29T10:00:00.000Z`,
  context: `run`,
  about: { id: RUN, name: `lead-1`, issue: `acme/ringmaster#9`, title: `Fix CI`, status: `done` },
  turns: answers.map((a, n) => ({
    id: n === answers.length - 1 ? TURN : `01a1cd00-0000-7000-8000-00000000000${n}`,
    text: `Why so slow ${n}?`,
    askedAt: `2026-11-29T10:00:00.000Z`,
    answer: a,
  })),
})

/** A screen with its draft held as the view holds it, and every question it asked. */
function Harness(
  { children, asked }: {
    children: (props: ChatAskProps) => ComponentChildren
    asked: string[]
  },
) {
  const [draft, setDraft] = useState(``)
  return (
    <FormatContext.Provider value={formats}>
      {children({
        canAsk: true,
        draft,
        onDraft: setDraft,
        onAsk: (text) => asked.push(text),
        pending: false,
        sendError: null,
      })}
    </FormatContext.Provider>
  )
}

async function mount(screen: (ask: ChatAskProps) => ComponentChildren): Promise<string[]> {
  const asked: string[] = []
  if (!root) {
    root = document.createElement(`div`)
    document.body.append(root)
  }
  await act(() => render(<Harness asked={asked}>{screen}</Harness>, root!))
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
  return asked
}

const newChat = (over: Partial<NewChatScreenProps> = {}) => (ask: ChatAskProps) => (
  <NewChatScreen
    about={null}
    chats={[]}
    error={null}
    onRetry={() => {}}
    chatHref={(id) => `/chat/${id}`}
    {...ask}
    {...over}
  />
)

const oneChat = (over: Partial<ChatScreenProps> = {}) => (ask: ChatAskProps) => (
  <ChatScreen
    chat={chat([answer()])}
    error={null}
    missing={null}
    onRetry={() => {}}
    chatsHref="/chat"
    runHref={(id) => `/runs/${id}`}
    asked={null}
    {...ask}
    {...over}
  />
)

const one = (e2e: string) => document.querySelector<HTMLElement>(`[data-e2e="${e2e}"]`)
const input = () => one(`chat-input`) as unknown as HTMLTextAreaElement

async function type(value: string) {
  input().value = value
  await act(() => {
    input().dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
  })
}

async function submit() {
  const form = input().closest(`form`)!
  await act(async () => {
    form.dispatchEvent(
      new window.SubmitEvent(`submit`, { bubbles: true, cancelable: true }) as unknown as Event,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe(`new chat`, () => {
  it(`asks the typed question, trimmed, through its callback`, async () => {
    const asked = await mount(newChat())
    await type(`  Why did run 12 fail?  `)
    await submit()
    expect(asked).toEqual([`Why did run 12 fail?`])
  })

  it(`asks nothing for an empty question and focuses the field with its error`, async () => {
    const asked = await mount(newChat())
    await type(`   `)
    await submit()
    expect(asked).toEqual([])
    expect(document.activeElement).toBe(input())
    const error = document.getElementById(input().getAttribute(`aria-describedby`)!.split(` `)[0])
    expect(document.body.textContent).toContain(`Write a question first.`)
    expect(error).not.toBeNull()
  })

  it(`shows the count only near the limit, tied to the field, and says when it is reached`, async () => {
    await mount(newChat())
    await type(`a`.repeat(3_599))
    expect(document.getElementById(`chat-question-count`)).toBeNull()
    await type(`a`.repeat(3_600))
    const count = document.getElementById(`chat-question-count`)
    expect(count?.textContent).toBe(`3,600 / 4,000`)
    expect(input().getAttribute(`aria-describedby`)?.split(` `)).toContain(count?.id)
    expect(document.querySelector(`[aria-live="polite"]`)?.textContent).toBe(``)
    await type(`a`.repeat(4_000))
    expect(document.querySelector(`[aria-live="polite"]`)?.textContent).toBe(`Limit reached.`)
  })

  it(`asks with Ctrl+Enter from inside the field`, async () => {
    const asked = await mount(newChat())
    await type(`What ran today?`)
    await act(() => {
      input().dispatchEvent(
        new window.KeyboardEvent(`keydown`, {
          key: `Enter`,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(asked).toEqual([`What ran today?`])
  })

  it(`moves focus to the API's refusal under the form`, async () => {
    await mount(newChat({ sendError: { message: `Wait for the answer first.` } }))
    expect(document.activeElement).toBe(one(`chat-send-error`))
    expect(one(`chat-send-error`)?.textContent).toContain(`Wait for the answer first.`)
  })

  it(`says what it asks about and lists the chats with their questions and cost`, async () => {
    const row: ChatListRow = {
      id: CHAT,
      runId: RUN,
      context: `run`,
      createdAt: `2026-11-29T10:00:00.000Z`,
      firstQuestion: `Why so slow?`,
      lastAskedAt: `2026-11-29T10:00:00.000Z`,
      turns: 2,
      costMicros: 420_000,
    }
    await mount(newChat({ about: { href: `/runs/${RUN}`, title: `Fix CI` }, chats: [row] }))
    expect(one(`chat-about`)?.textContent).toBe(`About Fix CI`)
    expect(one(`chat-about`)?.querySelector(`a`)?.getAttribute(`href`)).toBe(`/runs/${RUN}`)
    expect(one(`chat-row`)?.querySelector(`a`)?.getAttribute(`href`)).toBe(`/chat/${CHAT}`)
    expect(one(`chat-row`)?.textContent).toContain(`2 questions`)
    expect(one(`chat-row`)?.textContent).toContain(`$0.42`)
  })

  it(`draws no form for a person who may not ask`, async () => {
    await mount((ask) => newChat()({ ...ask, canAsk: false }))
    expect(one(`chat-form`)).toBeNull()
    expect(one(`chat-read-only`)).not.toBeNull()
  })

  it(`tells how to start a chat about this run when it has none`, async () => {
    await mount(newChat({ about: { href: `/runs/${RUN}`, title: `Fix CI` }, chats: [] }))
    expect(one(`chat-list-empty`)?.textContent).toContain(`Ask a question about this run above`)
    await act(() => render(null, root!))
    await mount(newChat({ chats: [] }))
    expect(one(`chat-list-empty`)?.textContent).toContain(`Ask about a run or about all runs`)
  })
})

describe(`one chat`, () => {
  it(`draws no follow-up form for a person who may not ask, and says why`, async () => {
    await mount((ask) => oneChat()({ ...ask, canAsk: false }))
    expect(one(`chat-form`)).toBeNull()
    expect(one(`chat-read-only`)?.textContent).toBe(`Only an administrator can ask questions here.`)
  })

  it(`shows markup and a javascript: address in an answer as plain text, with no link`, async () => {
    const text =
      `<a href="javascript:alert(1)">click</a> <img src=x onerror=alert(1)> javascript:alert(2)`
    await mount(oneChat({ chat: chat([answer({ text })]) }))
    const shown = one(`chat-answer-text`)!
    expect(shown.textContent).toBe(text)
    expect(shown.querySelector(`a, img`)).toBeNull()
  })

  it(`shows each answer with its cost, a link to its run and its tool calls collapsed`, async () => {
    await mount(oneChat())
    expect(one(`chat-answer-text`)?.textContent).toBe(`It waited on CI for 40 minutes.`)
    expect(one(`chat-answer-cost`)?.textContent).toBe(`$0.42`)
    expect(one(`chat-answer-run`)?.getAttribute(`href`)).toBe(`/runs/${RUN}`)
    const tools = one(`chat-tools`) as unknown as HTMLDetailsElement
    expect(tools.open).toBe(false)
    expect(tools.querySelector(`summary`)?.textContent).toBe(`1 tool call`)
  })

  it(`writes how long an answer took in the interface language`, async () => {
    await mount(oneChat())
    expect(one(`chat-answer-duration`)?.textContent).toBe(`2 min`)
    const ar = createTranslator({ language: `ar`, catalogs: [{ source: app, translation: appAr }] })
    await mount((ask) => <I18nContext.Provider value={ar}>{oneChat()(ask)}</I18nContext.Provider>)
    expect(one(`chat-answer-duration`)?.textContent).toBe(`2 د`)
  })

  it(`asks a follow-up through its callback once the last answer is in`, async () => {
    const asked = await mount(oneChat())
    await type(`And the one before?`)
    await submit()
    expect(asked).toEqual([`And the one before?`])
  })

  it(`offers no follow-up while the last question waits for its run`, async () => {
    await mount(oneChat({ chat: chat([answer(), null]) }))
    expect(one(`chat-form`)).toBeNull()
    expect(one(`chat-busy`)).not.toBeNull()
    await act(() => render(null, root!))
    await mount(oneChat({ chat: chat([answer({ status: `running`, endedAt: null, text: null })]) }))
    expect(one(`chat-form`)).toBeNull()
  })

  it(`moves focus to the answer of the question just asked`, async () => {
    await mount(oneChat({ chat: chat([answer(), null]), asked: TURN }))
    const last = document.querySelector(`[data-turn="${TURN}"] [data-answer]`)
    expect(document.activeElement).toBe(last)
  })

  it(`says why a run could not answer`, async () => {
    await mount(oneChat({
      chat: chat([answer({ status: `failed`, text: null, error: `No sign-in token` })]),
    }))
    expect(one(`chat-answer-failed`)?.textContent).toBe(`The run couldn't answer: No sign-in token`)
  })
})

describe(`read failures`, () => {
  /** The box spans the column with its text at the start edge, and Try again sits right under it. */
  async function expectLinedUp(box: string) {
    const alert = one(box)!
    expect(alert.className).toContain(`self-stretch`)
    expect(alert.className).toContain(`text-start`)
    expect(alert.className).not.toContain(`mx-auto`)
    const retry = alert.nextElementSibling as HTMLElement
    expect(retry.tagName).toBe(`BUTTON`)
    expect(retry.textContent).toBe(`Try again`)
    expect(retry.className).toContain(`min-h-11`)
  }

  it(`lines up the chats list's failure with its Try again, which retries`, async () => {
    let retried = 0
    await mount(newChat({ chats: null, error: `down`, onRetry: () => retried++ }))
    await expectLinedUp(`chat-list-error`)
    await act(() => (one(`chat-list-error`)!.nextElementSibling as HTMLElement).click())
    expect(retried).toBe(1)
  })

  it(`lines up a chat's failure with its Try again, which retries`, async () => {
    let retried = 0
    await mount(oneChat({ chat: null, error: `down`, onRetry: () => retried++ }))
    await expectLinedUp(`chat-error`)
    await act(() => (one(`chat-error`)!.nextElementSibling as HTMLElement).click())
    expect(retried).toBe(1)
  })
})
