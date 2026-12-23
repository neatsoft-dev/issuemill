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
import type { ChatAnswer, ChatContextName, ChatListRow, EngineChat } from "@domain/engine"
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
import { newChatPath } from "./progressive.tsx"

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
  picked.length = 0
})

/** Every context the owner picked on the screen under test. */
const picked: ChatContextName[] = []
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
  unavailable: false,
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
    image: null,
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
        onContext: (context) => picked.push(context),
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
    context="none"
    offerRun={false}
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
    chats={[]}
    chatHref={(id) => `/chat/${id}`}
    error={null}
    missing={null}
    onRetry={() => {}}
    chatsHref="/chat"
    runHref={(id) => `/runs/${id}`}
    asked={null}
    onRetryTurn={() => {}}
    retrying={false}
    retryError={null}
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

const opener = () => one(`chat-history-open`) as unknown as HTMLButtonElement

/** Opens the history from its button in the page header. */
async function openHistory() {
  await act(() => opener().click())
}

/** The segments of the context choice, with whether each is chosen. */
const segments = () =>
  [...document.querySelectorAll<HTMLElement>(`[data-e2e=chat-context] [role=radio]`)].map((s) =>
    `${s.textContent}${s.getAttribute(`aria-checked`) === `true` ? ` (chosen)` : ``}`
  )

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
    expect(document.querySelector(`p.sr-only[aria-live="polite"]`)?.textContent).toBe(``)
    await type(`a`.repeat(4_000))
    expect(document.querySelector(`p.sr-only[aria-live="polite"]`)?.textContent).toBe(
      `Limit reached.`,
    )
  })

  it(`asks with Ctrl+Enter from inside the field`, async () => {
    const asked = await mount(newChat())
    await type(`What ran today?`)
    // happy-dom hands `requestSubmit()` the form itself as the submitter, which the form's
    // `new FormData(form, submitter)` refuses; a browser passes none. Name the real button.
    const form = input().form!
    const request = form.requestSubmit.bind(form)
    form.requestSubmit = () => request(form.querySelector(`[type=submit]`) as HTMLButtonElement)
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
    expect(one(`chat-list`)).toBeNull()
    await openHistory()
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

  it(`says where chats about this run, or the person's chats, appear when there are none`, async () => {
    await mount(newChat({ about: { href: `/runs/${RUN}`, title: `Fix CI` }, chats: [] }))
    await openHistory()
    expect(one(`chat-list-empty`)?.textContent).toContain(`Chats about this run appear here.`)
    await act(() => render(null, root!))
    await mount(newChat({ chats: [] }))
    await openHistory()
    expect(one(`chat-list-empty`)?.textContent).toContain(`Your chats appear here.`)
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

describe(`retry a turn`, () => {
  const failed = answer({ status: `failed`, text: null, error: `No sign-in token` })
  const unavailable = answer({
    status: `failed`,
    text: null,
    error: `No Claude account`,
    unavailable: true,
  })
  const retryButton = () => one(`chat-retry`) as unknown as HTMLButtonElement | null

  it(`offers Retry on the last turn only when its run ended without an answer`, async () => {
    const rows: [string, EngineChat, boolean][] = [
      [`no run yet`, chat([null]), false],
      [`running`, chat([answer({ status: `running`, endedAt: null, text: null })]), false],
      [`done`, chat([answer()]), false],
      [`failed after it started`, chat([failed]), true],
      [`unavailable`, chat([unavailable]), true],
      [`stopped`, chat([answer({ status: `stopped`, text: null })]), true],
      [`an earlier failed turn`, chat([failed, answer()]), false],
    ]
    const offered: string[] = []
    for (const [name, shown] of rows) {
      await mount(oneChat({ chat: shown }))
      if (retryButton() !== null) offered.push(name)
      await act(() => render(null, root!))
    }
    expect(offered).toEqual(rows.filter(([, , shows]) => shows).map(([name]) => name))
  })

  it(`offers no Retry to a person who may not ask`, async () => {
    await mount(oneChat({ chat: chat([failed]), canAsk: false }))
    expect(retryButton()).toBeNull()
  })

  it(`asks the app to retry the last turn`, async () => {
    const turns: string[] = []
    await mount(oneChat({ chat: chat([answer(), failed]), onRetryTurn: (id) => turns.push(id) }))
    await act(() => retryButton()!.click())
    expect(turns).toEqual([TURN])
  })

  it(`disables Retry and says so while a retry is on its way`, async () => {
    await mount(oneChat({ chat: chat([failed]), retrying: true }))
    expect(retryButton()!.disabled).toBe(true)
    expect(retryButton()!.textContent).toBe(`Retrying…`)
  })

  it(`sends one request for a double-clicked Retry`, async () => {
    const turns: string[] = []
    // As the view does: the store's `retrying` turns true once the first click is taken.
    function Retrying() {
      const [retrying, setRetrying] = useState(false)
      return oneChat({
        chat: chat([failed]),
        retrying,
        onRetryTurn: (id) => {
          turns.push(id)
          setRetrying(true)
        },
      })({
        canAsk: true,
        draft: ``,
        onDraft: () => {},
        onAsk: () => {},
        pending: false,
        sendError: null,
        onContext: () => {},
      })
    }
    await mount(() => <Retrying />)
    // Two clicks, each its own event: the second finds the button disabled.
    await act(() => retryButton()!.click())
    await act(() => retryButton()!.click())
    expect(turns).toEqual([TURN])
  })

  it(`shows the API's words, or its own, when a retry is refused`, async () => {
    await mount(oneChat({ chat: chat([failed]), retryError: { message: `Wait for the run.` } }))
    expect(one(`chat-retry-error`)?.getAttribute(`role`)).toBe(`alert`)
    expect(one(`chat-retry-error`)?.textContent).toBe(`Wait for the run.`)
    await act(() => render(null, root!))
    await mount(oneChat({ chat: chat([failed]), retryError: { message: null } }))
    expect(one(`chat-retry-error`)?.textContent).toBe(`Couldn't retry the question.`)
  })

  it(`moves focus to the retried turn's answer once its Retry button is gone`, async () => {
    function Retried() {
      const [again, setAgain] = useState(false)
      return oneChat({
        chat: chat(again ? [null] : [failed]),
        asked: TURN,
        onRetryTurn: () => setAgain(true),
      })({
        canAsk: true,
        draft: ``,
        onDraft: () => {},
        onAsk: () => {},
        pending: false,
        sendError: null,
        onContext: () => {},
      })
    }
    await mount(() => <Retried />)
    await act(() => retryButton()!.click())
    expect(retryButton()).toBeNull()
    expect(document.activeElement).toBe(
      document.querySelector(`[data-turn="${TURN}"] [data-answer]`),
    )
  })

  it(`says no provider is available with its reason, instead of the failed text`, async () => {
    await mount(oneChat({ chat: chat([unavailable]) }))
    expect(one(`chat-answer-unavailable`)?.textContent).toBe(
      `No provider available: No Claude account`,
    )
    expect(one(`chat-answer-failed`)).toBeNull()
    await act(() => render(null, root!))
    await mount(oneChat({ chat: chat([{ ...unavailable, error: null }]) }))
    expect(one(`chat-answer-unavailable`)?.textContent).toBe(`No provider available.`)
  })

  it(`keeps the failed text for a run that started, with Retry`, async () => {
    await mount(oneChat({ chat: chat([failed]) }))
    expect(one(`chat-answer-failed`)?.textContent).toBe(`The run couldn't answer: No sign-in token`)
    expect(one(`chat-answer-unavailable`)).toBeNull()
  })

  it(`keeps the question's text in every state`, async () => {
    const states: [string, EngineChat][] = [
      [`pending`, chat([null])],
      [`unavailable`, chat([unavailable])],
      [`failed`, chat([failed])],
      [`waiting after a retry`, chat([null])],
    ]
    const shown: string[] = []
    for (const [name, state] of states) {
      await mount(oneChat({ chat: state, retrying: name === `waiting after a retry` }))
      if (one(`chat-question`)?.textContent?.includes(`Why so slow 0?`)) shown.push(name)
      await act(() => render(null, root!))
    }
    expect(shown).toEqual(states.map(([name]) => name))
  })
})

describe(`context choice`, () => {
  const pick = (name: string) =>
    act(() =>
      [...document.querySelectorAll<HTMLElement>(`[data-e2e=chat-context] [role=radio]`)]
        .find((segment) => segment.textContent === name)!.click()
    )

  it(`starts a new chat with None chosen, and offers no run without one`, async () => {
    await mount(newChat())
    expect(segments()).toEqual([`None (chosen)`, `Recent runs`])
    expect(document.querySelector(`[data-e2e=chat-context]`)?.textContent).toContain(
      `What the answer can read`,
    )
  })

  it(`chooses This run on a page that names a run, and asks for Recent runs through its callback`, async () => {
    await mount(newChat({ context: `run`, offerRun: true }))
    expect(segments()).toEqual([`None`, `Recent runs`, `This run (chosen)`])
    await pick(`Recent runs`)
    expect(picked).toEqual([`recent`])
    await pick(`This run`)
    expect(picked).toEqual([`recent`])
  })

  it(`disables the choice while a question is sending`, async () => {
    await mount((ask) => newChat()({ ...ask, pending: true }))
    expect((one(`chat-context`) as unknown as HTMLFieldSetElement).disabled).toBe(true)
    await act(() => render(null, root!))
    await mount(newChat())
    expect((one(`chat-context`) as unknown as HTMLFieldSetElement).disabled).toBe(false)
  })

  it(`draws no choice for a person who may not ask`, async () => {
    await mount((ask) => newChat()({ ...ask, canAsk: false }))
    expect(one(`chat-context`)).toBeNull()
  })

  it(`shows an open chat's own context, offers This run only when the chat is about a run`, async () => {
    await mount(oneChat())
    expect(segments()).toEqual([`None`, `Recent runs`, `This run (chosen)`])
    await act(() => render(null, root!))
    await mount(oneChat({ chat: { ...chat([answer()]), context: `recent`, about: null } }))
    expect(segments()).toEqual([`None`, `Recent runs (chosen)`])
  })

  it(`asks for a new chat when another context is picked on a chat with turns, and edits nothing`, async () => {
    const asked = await mount(oneChat())
    await pick(`None`)
    expect(picked).toEqual([`none`])
    expect(asked).toEqual([])
  })

  it(`warns on a chat with turns, tied to the choice, that another choice starts a new chat`, async () => {
    await mount(newChat())
    expect(document.body.textContent).not.toContain(`starts a new chat`)
    expect(one(`chat-context`)?.getAttribute(`aria-describedby`)).toBeNull()
    await act(() => render(null, root!))
    await mount(oneChat())
    const note = document.getElementById(one(`chat-context`)!.getAttribute(`aria-describedby`)!)
    expect(note?.textContent).toBe(`Another choice starts a new chat.`)
  })

  it(`says the answer is read-only and claims no run data under None`, async () => {
    await mount(newChat())
    expect(document.body.textContent).toContain(`The answer is read-only. It changes nothing.`)
    expect(document.body.textContent).not.toContain(`run database`)
  })

  it(`names a recent-context chat's subtitle truthfully, and gives a None chat none`, async () => {
    await mount(oneChat({ chat: { ...chat([answer()]), context: `recent`, about: null } }))
    expect(one(`chat-about`)?.textContent).toBe(`About recent runs`)
    await act(() => render(null, root!))
    await mount(oneChat({ chat: { ...chat([answer()]), context: `none`, about: null } }))
    expect(one(`chat-about`)).toBeNull()
  })

  it(`keeps the choice while the last question waits for its run`, async () => {
    await mount(oneChat({ chat: chat([answer(), null]) }))
    expect(one(`chat-busy`)).not.toBeNull()
    expect(segments()).toHaveLength(3)
  })
})

describe(`history`, () => {
  const rows = (): ChatListRow[] => [{
    id: CHAT,
    runId: null,
    context: `none`,
    createdAt: `2026-11-29T10:00:00.000Z`,
    firstQuestion: `Why so slow?`,
    lastAskedAt: `2026-11-29T10:00:00.000Z`,
    turns: 1,
    costMicros: null,
  }]

  it(`lists no chat until it opens, then tells the app so, on a new chat's page and on a chat's`, async () => {
    let opened = 0
    await mount(newChat({ chats: rows(), onHistory: () => opened++ }))
    expect(one(`chat-list`)).toBeNull()
    await openHistory()
    expect(opened).toBe(1)
    expect(one(`chat-row`)?.textContent).toContain(`Why so slow?`)
    await act(() => render(null, root!))
    await mount(oneChat({ chats: rows(), onHistory: () => opened++ }))
    expect(one(`chat-list`)).toBeNull()
    await openHistory()
    expect(opened).toBe(2)
    expect(one(`chat-row`)?.querySelector(`a`)?.getAttribute(`href`)).toBe(`/chat/${CHAT}`)
  })

  it(`closes with its Close button and gives focus back to its opener`, async () => {
    await mount(oneChat({ chats: rows() }))
    opener().focus()
    await openHistory()
    expect(one(`chat-history`)).not.toBeNull()
    const close = [...document.querySelectorAll<HTMLElement>(`[data-e2e=chat-history] button`)]
      .find((button) =>
        button.textContent === `Close` || button.getAttribute(`aria-label`) === `Close`
      )!
    await act(() => close.click())
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(one(`chat-list`)).toBeNull()
    expect(document.activeElement).toBe(opener())
  })

  it(`closes when a chat's link is followed through the router`, async () => {
    const followed: string[] = []
    await mount(oneChat({ chats: rows(), navigate: (href) => followed.push(href) }))
    await openHistory()
    await act(() => one(`chat-row`)!.querySelector(`a`)!.click())
    expect(followed).toEqual([`/chat/${CHAT}`])
    expect(one(`chat-list`)).toBeNull()
  })
})

describe(`new chat address`, () => {
  it(`leaves out the context a page has by default and keeps the run named`, () => {
    expect(newChatPath(`none`, null)).toBe(`/chat`)
    expect(newChatPath(`run`, RUN)).toBe(`/chat?run=${RUN}`)
    expect(newChatPath(`recent`, null)).toBe(`/chat?context=recent`)
    expect(newChatPath(`none`, RUN)).toBe(`/chat?run=${RUN}&context=none`)
    expect(newChatPath(`recent`, RUN)).toBe(`/chat?run=${RUN}&context=recent`)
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
    await openHistory()
    await expectLinedUp(`chat-list-error`)
    await act(() => (one(`chat-list-error`)!.nextElementSibling as HTMLElement).click())
    expect(retried).toBe(1)
  })

  it(`retries the history's list on a chat's page, not the chat`, async () => {
    let chatRetried = 0
    let historyRead = 0
    await mount(oneChat({
      chats: null,
      error: `down`,
      onRetry: () => chatRetried++,
      onHistory: () => historyRead++,
    }))
    await openHistory()
    expect(historyRead).toBe(1)
    await act(() => (one(`chat-list-error`)!.nextElementSibling as HTMLElement).click())
    expect(historyRead).toBe(2)
    expect(chatRetried).toBe(0)
  })

  it(`lines up a chat's failure with its Try again, which retries`, async () => {
    let retried = 0
    await mount(oneChat({ chat: null, error: `down`, onRetry: () => retried++ }))
    await expectLinedUp(`chat-error`)
    await act(() => (one(`chat-error`)!.nextElementSibling as HTMLElement).click())
    expect(retried).toBe(1)
  })
})
