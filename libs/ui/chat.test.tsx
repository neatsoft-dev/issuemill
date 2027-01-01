/**
 * Chat's screens in a happy-dom page: a question is typed and asked through the callback, an empty
 * one focuses the field with its error, a refusal takes focus, the answer just asked takes focus,
 * and each answer shows its cost, its run and its tool calls collapsed.
 */
import { useSignal } from "@preact/signals"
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
import { newChatPath } from "./shell/progressive.tsx"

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
  attached.length = 0
})

const IMAGE = `01a1cd00-0000-7000-8000-0000000000f1`

/** Every file the screen under test handed to `onImage`. */
const attached: File[] = []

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

const noMic: Pick<ChatAskProps, `record` | `transcribe`> = {
  record: () => Promise.resolve({ ok: false, error: `unsupported` }),
  transcribe: () => Promise.resolve(`failed`),
}

/** A screen with its draft held as the view holds it, and every question it asked. */
function Harness(
  { children, asked }: {
    children: (props: ChatAskProps) => ComponentChildren
    asked: string[]
  },
) {
  const draft = useSignal(``)
  const [image, setImage] = useState<ChatAskProps[`image`]>(null)
  return (
    <FormatContext.Provider value={formats}>
      {children({
        canAsk: true,
        ...noMic,
        draft,
        onDraft: (text) => draft.value = text,
        onAsk: (text) => asked.push(text),
        pending: false,
        sendError: null,
        image,
        imageError: null,
        imageSrc: (id) => `/images/${id}`,
        onImage: (file) => {
          attached.push(file)
          setImage({ id: IMAGE, uploading: false })
        },
        onRemoveImage: () => setImage(null),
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
    run={null}
    chats={[]}
    listReadAt={null}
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
    chatReadAt={null}
    listReadAt={null}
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

describe(`dictating a question`, () => {
  const mic = () => one(`chat-mic`)!
  const click = async (name: string) => {
    await act(() => one(name)!.click())
    await act(() => Promise.resolve())
  }
  const clip = new Blob([`hello`])
  function recording() {
    const audio = Promise.withResolvers<{ ok: true; value: Blob }>()
    let stops = 0
    let uploads = 0
    let options: { maxMs: number; signal?: AbortSignal }
    const record: ChatAskProps[`record`] = (start) => {
      options = start
      return Promise.resolve({
        ok: true,
        value: {
          stop: () => {
            stops++
            audio.resolve({ ok: true, value: clip })
          },
          done: audio.promise,
        },
      })
    }
    const result = Promise.withResolvers<Awaited<ReturnType<ChatAskProps[`transcribe`]>>>()
    const transcribe: ChatAskProps[`transcribe`] = () => {
      uploads++
      return result.promise
    }
    return {
      record,
      transcribe,
      result,
      options: () => options,
      finish: () => audio.resolve({ ok: true, value: clip }),
      counts: () => [stops, uploads],
    }
  }

  it(`returns focus to the microphone when permission is denied`, async () => {
    const grant = Promise.withResolvers<Awaited<ReturnType<ChatAskProps[`record`]>>>()
    await mount(newChat({ record: () => grant.promise }))
    await click(`chat-mic`)
    expect(document.activeElement === one(`chat-cancel-recording`)).toBe(true)
    await act(async () => grant.resolve({ ok: false, error: `denied` }))
    expect(one(`chat-dictation-error`)).not.toBeNull()
    expect(document.activeElement === mic()).toBe(true)
  })

  for (const [form, screen] of [[`new question`, newChat], [`follow-up`, oneChat]] as const) {
    it(`offers typing and keeps the ${form} draft when dictation is off`, async () => {
      const take = recording()
      await mount(screen(take))
      await type(`First`)
      await click(`chat-mic`)
      one(`chat-stop`)!.focus()
      await click(`chat-stop`)
      await act(async () => take.result.resolve(`off`))
      expect(one(`chat-dictation-error`)?.textContent).toBe(
        `Dictation is off. Type your message instead.`,
      )
      expect(input().value).toBe(`First`)
      expect(document.activeElement === mic()).toBe(true)
      expect(one(`chat-ask`)!.hasAttribute(`disabled`)).toBe(false)
    })
  }

  it(`returns focus to the microphone after Stop exhausts the budget`, async () => {
    const take = recording()
    await mount(newChat(take))
    await click(`chat-mic`)
    one(`chat-stop`)!.focus()
    await click(`chat-stop`)
    await act(async () => take.result.resolve(`budget`))
    expect(one(`chat-dictation-error`)?.textContent).toContain(`Try again later`)
    expect(document.activeElement === mic()).toBe(true)
  })

  it(`aborts recording without uploading when the context changes`, async () => {
    const take = recording()
    await mount(newChat(take))
    await click(`chat-mic`)
    await mount(newChat({ ...take, context: `recent` }))
    expect(take.options().signal?.aborted).toBe(true)
    await act(async () => take.finish())
    expect(take.counts()).toEqual([0, 0])
    expect(mic().hasAttribute(`disabled`)).toBe(false)
  })

  it(`aborts a pending transcript when the run changes`, async () => {
    const take = recording()
    const screen = (run: string) =>
      newChat({ ...take, context: `run`, run, about: { href: `/runs/${run}`, title: null } })
    await mount(screen(RUN))
    await type(`Keep this`)
    await click(`chat-mic`)
    await click(`chat-stop`)
    await mount(screen(TURN))
    expect(take.options().signal?.aborted).toBe(true)
    await act(async () => take.result.resolve({ text: `Late`, raw: `late` }))
    expect(input().value).toBe(`Keep this`)
  })

  it(`cancels pending permission without touching typed work or its image`, async () => {
    const grant = Promise.withResolvers<Awaited<ReturnType<ChatAskProps[`record`]>>>()
    let permission: AbortSignal | undefined
    const asked = await mount(newChat({
      image: { id: IMAGE, uploading: false },
      record: ({ signal }) => {
        permission = signal
        return grant.promise
      },
    }))
    await click(`chat-mic`)
    expect(one(`chat-stop`)).toBeNull()
    await type(`Edited while waiting`)
    await submit()
    await click(`chat-cancel-recording`)
    expect(permission?.aborted).toBe(true)
    await act(async () => grant.resolve({ ok: false, error: `cancelled` }))
    expect(one(`chat-dictation-error`)).toBeNull()
    expect(input().value).toBe(`Edited while waiting`)
    expect(one(`chat-image-row`)).not.toBeNull()
    expect(asked).toEqual([])
  })

  it(`announces recording without the clock and cancels without an upload`, async () => {
    const take = recording()
    await mount(newChat(take))
    expect(mic()?.getAttribute(`aria-label`)).toBe(`Dictate question`)
    await type(`Typed`)
    await click(`chat-mic`)
    expect(take.options().maxMs).toBe(120000)
    expect(one(`chat-dictation-status`)?.getAttribute(`role`)).toBe(`status`)
    expect(one(`chat-dictation-status`)?.textContent).toBe(`Recording`)
    expect(one(`chat-timer`)?.textContent).toBe(`00:00`)
    await click(`chat-cancel-recording`)
    expect(take.options().signal?.aborted).toBe(true)
    take.finish()
    await act(() => Promise.resolve())
    expect(take.counts()).toEqual([0, 0])
    expect(input().value).toBe(`Typed`)
    expect(document.activeElement === mic()).toBe(true)
  })

  it(`stops once, blocks submission and restores only the dictated part of a follow-up`, async () => {
    const take = recording()
    const asked = await mount(oneChat(take))
    await type(`First`)
    await click(`chat-mic`)
    expect(one(`chat-ask`)?.hasAttribute(`disabled`)).toBe(true)
    await submit()
    await act(() => {
      const stop = one(`chat-stop`)!
      stop.click()
      stop.click()
    })
    await act(() => Promise.resolve())
    expect(take.counts()).toEqual([1, 1])
    expect(one(`chat-dictation-status`)?.textContent).toBe(`Transcribing…`)
    await type(`First edit`)
    await submit()
    await act(() => take.result.resolve({ text: `Hello.`, raw: `hello` }))
    await act(() => Promise.resolve())
    expect(input().value).toBe(`First edit Hello.`)
    expect(document.activeElement === input()).toBe(true)
    expect(asked).toEqual([])
    await type(`Before First edit Hello.`)
    await type(`Before First edit Hello. After`)
    await click(`chat-restore`)
    expect(input().value).toBe(`Before First edit hello After`)
    expect(one(`chat-restore`)).toBeNull()
    await submit()
    expect(asked).toEqual([`Before First edit hello After`])
  })

  it(`uploads once at the time limit and keeps typed edits on failure`, async () => {
    const take = recording()
    await mount(newChat(take))
    await click(`chat-mic`)
    input().focus()
    await type(`Keep this`)
    await act(take.finish)
    await act(() => take.result.resolve(`failed`))
    await act(() => Promise.resolve())
    expect(take.counts()).toEqual([0, 1])
    expect(document.activeElement === input()).toBe(true)
    expect(input().value).toBe(`Keep this`)
    expect(one(`chat-dictation-error`)?.textContent).toBe(
      `Couldn’t transcribe the recording. Try again.`,
    )
  })

  it(`refuses an insertion beyond the question limit without truncating the draft`, async () => {
    const take = recording()
    await mount(newChat(take))
    const full = `a`.repeat(4000)
    await type(full)
    await click(`chat-mic`)
    await click(`chat-stop`)
    await act(async () => take.result.resolve({ text: `Hello`, raw: `Hello` }))
    expect(input().value).toBe(full)
    expect(one(`chat-dictation-error`)?.textContent).toContain(`Shorten`)
    expect(one(`chat-restore`)).toBeNull()
  })

  it(`retires Restore when the person rewrites the transcript`, async () => {
    const take = recording()
    await mount(newChat(take))
    await click(`chat-mic`)
    await click(`chat-stop`)
    await act(async () => take.result.resolve({ text: `Hello.`, raw: `hello` }))
    expect(one(`chat-restore`)).not.toBeNull()
    await type(`Hello?`)
    expect(one(`chat-restore`)).toBeNull()
  })

  it(`ignores a late transcription after leaving the chat`, async () => {
    const take = recording()
    let draft = `Already typed`
    await mount(newChat({ ...take, draft: { value: draft }, onDraft: (text) => draft = text }))
    await click(`chat-mic`)
    await click(`chat-stop`)
    await act(() => render(null, root!))
    expect(take.options().signal?.aborted).toBe(true)
    await act(() => take.result.resolve({ text: `Late`, raw: `late` }))
    expect(draft).toBe(`Already typed`)
  })
})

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
      `<a href="javascript:alert(1)">click</a> <img src=x onerror=alert(1)> javascript:alert(2) ` +
      `[x](javascript:alert(1))`
    await mount(oneChat({ chat: chat([answer({ text })]) }))
    const shown = one(`chat-answer-text`)!
    expect(shown.textContent).toBe(text)
    expect(shown.querySelector(`a, img`)).toBeNull()
  })

  it(`formats bold, a list and inline code in an answer`, async () => {
    const text = `**Two** causes:\n\n- slow \`deno task check\`\n- a flaky test`
    await mount(oneChat({ chat: chat([answer({ text })]) }))
    const shown = one(`chat-answer-text`)!
    expect(shown.querySelector(`strong`)?.textContent).toBe(`Two`)
    expect([...shown.querySelectorAll(`li`)].map((li) => li.textContent)).toEqual([
      `slow deno task check`,
      `a flaky test`,
    ])
    expect(shown.querySelector(`code`)?.textContent).toBe(`deno task check`)
  })

  it(`links a pull request address inside a sentence, its full stop or bracket outside`, async () => {
    const text = `Opened https://github.com/a/b/pull/3. See (https://github.com/a/c/pull/4).`
    await mount(oneChat({ chat: chat([answer({ text })]) }))
    const shown = one(`chat-answer-text`)!
    const links = [...shown.querySelectorAll(`a`)]
    expect(links.map((a) => [a.textContent, a.getAttribute(`href`)])).toEqual([
      [`b#3`, `https://github.com/a/b/pull/3`],
      [`c#4`, `https://github.com/a/c/pull/4`],
    ])
    expect(shown.textContent).toBe(`Opened b#3. See (c#4).`)
  })

  it(`leaves every other address, and one inside inline code, as text with no link`, async () => {
    for (
      const text of [
        `https://evil.test/?u=https://github.com/a/b/pull/3`,
        `https://github.com/a/b/pull/3/files`,
        `https://github.com/a/b/pull/3.diff`,
        `https://github.com/a/b/pull/3#discussion_r1`,
        `https://github.com/a/b/issues/3`,
        `https://github.com.evil.test/a/b/pull/3`,
        `\`https://github.com/a/b/pull/3\``,
      ]
    ) {
      await mount(oneChat({ chat: chat([answer({ text })]) }))
      const shown = one(`chat-answer-text`)!
      expect(shown.textContent).toBe(text.replaceAll(`\``, ``))
      expect(shown.querySelector(`a`)).toBeNull()
    }
  })

  it(`keeps every *, _ and backtick of the question and of a tool call`, async () => {
    const detail = `ls **/*.ts __tests__ \`x\``
    const asked = chat([answer({ tools: [{ at: `2026-11-29T10:00:30.000Z`, detail }] })])
    asked.turns[0].text = `Why **now**, _really_ \`x\`?`
    await mount(oneChat({ chat: asked }))
    expect(one(`chat-question`)!.textContent).toContain(asked.turns[0].text)
    await act(() => one(`chat-tools`)!.querySelector(`summary`)!.click())
    expect(one(`chat-tools`)!.querySelector(`li`)!.textContent).toBe(detail)
  })

  it(`draws a blank answer, and the API's longest one of addresses or stars, without a link`, async () => {
    const address = `https://github.com/a/b/pull/`
    for (const text of [` \n `, address.repeat(715).slice(0, 20_000), `*`.repeat(20_000)]) {
      await mount(oneChat({ chat: chat([answer({ text })]) }))
      const shown = one(`chat-answer-text`)!
      expect(shown.textContent).toBe(text.trim())
      expect(shown.querySelector(`a`)).toBeNull()
    }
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

  it(`draws the tool calls only once their list is opened, and keeps them drawn`, async () => {
    await mount(oneChat())
    const tools = one(`chat-tools`) as unknown as HTMLDetailsElement
    expect(document.body.textContent).not.toContain(`Read runs table`)
    await act(() => tools.querySelector(`summary`)!.click())
    expect(tools.open).toBe(true)
    expect(tools.textContent).toContain(`Read runs table`)
    // A refreshed chat draws the screen again: the list stays open, with its calls.
    await mount(oneChat({ chat: chat([answer({ text: `Read again.` })]) }))
    expect(one(`chat-answer-text`)?.textContent).toBe(`Read again.`)
    expect(one(`chat-tools`)).toBe(tools)
    expect(tools.open).toBe(true)
    expect(tools.textContent).toContain(`Read runs table`)
  })

  it(`draws no tool list for an answer without tools, then one when a tool arrives`, async () => {
    await mount(oneChat({ chat: chat([answer({ tools: [] })]) }))
    expect(one(`chat-tools`)).toBeNull()
    await mount(oneChat())
    expect(one(`chat-tools`)).not.toBeNull()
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
        ...noMic,
        draft: { value: `` },
        onDraft: () => {},
        onAsk: () => {},
        pending: false,
        sendError: null,
        image: null,
        imageError: null,
        imageSrc: (id) => id,
        onImage: () => {},
        onRemoveImage: () => {},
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
        ...noMic,
        draft: { value: `` },
        onDraft: () => {},
        onAsk: () => {},
        pending: false,
        sendError: null,
        image: null,
        imageError: null,
        imageSrc: (id) => id,
        onImage: () => {},
        onRemoveImage: () => {},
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
    await mount(newChat({ context: `run`, run: RUN }))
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
  const saved = `2026-11-28T08:15:00.000Z`

  it(`dates saved empty history inside the open dialog only`, async () => {
    await mount(newChat({ listReadAt: saved }))
    expect(one(`chat-list-copy`)).toBeNull()
    await openHistory()
    const notice = one(`chat-list-copy`)
    expect(notice?.textContent).toContain(formats.time(saved))
    expect(one(`chat-history`)?.contains(notice)).toBe(true)
    expect(notice?.nextElementSibling).toBe(one(`chat-list-empty`))
  })

  it(`dates a saved conversation without marking its live history`, async () => {
    await mount(oneChat({ chatReadAt: saved }))
    expect(one(`chat-copy`)?.textContent).toContain(formats.time(saved))
    await openHistory()
    expect(one(`chat-list-copy`)).toBeNull()
  })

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

  it(`counts the saved chats about a run only when the open history is truncated`, async () => {
    const history = {
      about: { href: `/runs/${RUN}`, title: `Fix CI` },
      chats: [CHAT, TURN].map((id) => ({ ...rows()[0], id, runId: RUN, context: `run` as const })),
      listReadAt: saved,
      hasMore: true,
    }
    await mount(newChat(history))
    const note = `Only the 2 most recent chats are shown.`
    expect(document.body.textContent).not.toContain(note)
    await openHistory()
    expect(one(`chat-list`)?.nextElementSibling?.textContent).toBe(note)
    await mount(newChat({ chats: history.chats }))
    expect(one(`chat-list`)?.children.length).toBe(2)
    expect(document.body.textContent).not.toContain(note)
    for (const state of [{ chats: [] }, { chats: null }, { chats: null, error: `down` }]) {
      await mount(newChat({ ...history, ...state }))
      expect(one(`chat-history`)?.textContent).not.toContain(`most recent chats`)
    }
  })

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

describe(`attach an image`, () => {
  const file = (name: string, type: string) => new File([`x`], name, { type })
  const attachButton = () => document.getElementById(`chat-image`) as unknown as HTMLButtonElement
  const said = () => one(`chat-form`)!.querySelector(`p.sr-only[aria-live=polite]`)!.textContent
  const remove = () =>
    document.querySelector<HTMLButtonElement>(`[aria-label="Remove image"]`) as HTMLButtonElement

  /** Pastes into the question's field; answers whether the screen took the paste over. */
  async function paste(text: string, files: File[]): Promise<boolean> {
    const event = new window.Event(`paste`, { bubbles: true, cancelable: true })
    Object.defineProperty(event, `clipboardData`, {
      value: { files, getData: (type: string) => type === `text/plain` ? text : `` },
    })
    await act(() => {
      input().dispatchEvent(event as unknown as Event)
    })
    return event.defaultPrevented
  }

  it(`hands a picked file to the app and shows it as attached, to replace`, async () => {
    await mount(newChat())
    expect(attachButton().textContent).toBe(`Attach image`)
    const native = one(`chat-form`)!.querySelector<HTMLInputElement>(`input[type=file]`)!
    Object.defineProperty(native, `files`, {
      value: [file(`a.png`, `image/png`)],
      configurable: true,
    })
    await act(() => {
      native.dispatchEvent(new window.Event(`change`, { bubbles: true }) as unknown as Event)
    })
    expect(attached.map((f) => f.name)).toEqual([`a.png`])
    expect(attachButton().textContent).toBe(`Replace image`)
    expect(document.querySelector(`img`)?.getAttribute(`src`)).toBe(`/images/${IMAGE}`)
    expect(said()).toBe(`Image attached`)
  })

  it(`hands a file the picker's filter refused to the app too, which says why`, async () => {
    await mount(newChat())
    const native = one(`chat-form`)!.querySelector<HTMLInputElement>(`input[type=file]`)!
    Object.defineProperty(native, `files`, {
      value: [file(`a.pdf`, `application/pdf`)],
      configurable: true,
    })
    await act(() => {
      native.dispatchEvent(new window.Event(`change`, { bubbles: true }) as unknown as Event)
    })
    expect(attached.map((f) => f.name)).toEqual([`a.pdf`])
  })

  it(`attaches the first image of a pasted clipboard that holds no text`, async () => {
    await mount(newChat())
    expect(await paste(``, [file(`a.txt`, `text/plain`), file(`b.png`, `image/png`)])).toBe(true)
    expect(attached.map((f) => f.name)).toEqual([`b.png`])
  })

  it(`pastes the text, not the file, when the clipboard holds both`, async () => {
    await mount(newChat())
    expect(await paste(`cells`, [file(`b.png`, `image/png`)])).toBe(false)
    expect(attached).toEqual([])
  })

  it(`hands over a pasted file that is no image, so its type is refused`, async () => {
    await mount(newChat())
    expect(await paste(``, [file(`a.pdf`, `application/pdf`)])).toBe(true)
    expect(attached.map((f) => f.name)).toEqual([`a.pdf`])
  })

  it(`leaves a paste with neither text nor files alone`, async () => {
    await mount(newChat())
    expect(await paste(``, [])).toBe(false)
    expect(attached).toEqual([])
  })

  it(`shows an upload on its way, which Remove cancels`, async () => {
    let removed = 0
    await mount(
      newChat({ image: { id: null, uploading: true }, onRemoveImage: () => removed++ }),
    )
    expect(one(`chat-image-row`)?.textContent).toContain(`Uploading image…`)
    expect(said()).toBe(`Uploading image…`)
    expect(attachButton().textContent).toBe(`Replace image`)
    expect(document.querySelector(`img`)).toBeNull()
    await act(() => remove().click())
    expect(removed).toBe(1)
  })

  const cancelUpload = () => one(`chat-upload-cancel`) as unknown as HTMLButtonElement | null
  const uploading = { id: null, uploading: true }

  async function cancel() {
    expect(cancelUpload()).not.toBeNull()
    await act(() => cancelUpload()!.click())
  }

  for (const [pending, upload] of [[true, false], [false, true], [false, false]]) {
    it(`draws no Cancel upload with pending ${pending} and uploading ${upload}`, async () => {
      await mount(newChat({ pending, image: { id: IMAGE, uploading: upload } }))
      expect(cancelUpload()).toBeNull()
    })
  }

  it(`offers Cancel upload, outside the disabled form, while a question waits for it`, async () => {
    let removed = 0
    await mount(newChat({ pending: true, image: uploading, onRemoveImage: () => removed++ }))
    expect(cancelUpload()?.textContent).toBe(`Cancel upload`)
    expect(cancelUpload()?.closest(`fieldset[disabled]`)).toBeNull()
    expect(said()).toBe(
      `Your question will be sent once the image uploads. To stop, use Cancel upload.`,
    )
    await cancel()
    expect(removed).toBe(1)
  })

  for (
    const [name, left] of [
      [`no earlier image`, null],
      [`the earlier image back`, { id: IMAGE, uploading: false }],
    ] as const
  ) {
    it(`says the upload was cancelled, with ${name}, and focuses the question`, async () => {
      await mount(newChat({ pending: true, image: uploading }))
      await cancel()
      await mount(newChat({ pending: false, image: left }))
      expect(document.activeElement).toBe(input())
      expect(said()).toBe(`Upload cancelled. Nothing was sent.`)
    })
  }

  /** A new chat whose upload, waited for by a question, was just cancelled. */
  async function cancelled(): Promise<string[]> {
    await mount(newChat({ pending: true, image: uploading }))
    await cancel()
    return await mount(newChat())
  }

  it(`stops saying the upload was cancelled once an image is attached again`, async () => {
    await cancelled()
    await paste(``, [file(`b.png`, `image/png`)])
    expect(said()).toBe(`Image attached`)
  })

  it(`stops saying the upload was cancelled once the question is asked again`, async () => {
    const asked = await cancelled()
    await type(`Why?`)
    await submit()
    expect(asked).toEqual([`Why?`])
    expect(said()).toBe(``)
  })

  it(`says the image was removed by the row's button after an earlier cancel`, async () => {
    await mount(newChat({ pending: true, image: uploading }))
    await cancel()
    await mount(newChat({ image: { id: IMAGE, uploading: false } }))
    await act(() => remove().click())
    await mount(newChat())
    expect(said()).toBe(`Image removed`)
  })

  it(`says in the question's hint that an image can be pasted`, async () => {
    await mount(newChat())
    const [first] = input().getAttribute(`aria-describedby`)!.split(` `)
    expect(document.getElementById(first)?.textContent).toBe(
      `The answer is read-only. It changes nothing. You can also paste an image here.`,
    )
  })

  it(`moves focus to the attach button when the image is removed, and says so`, async () => {
    await mount(newChat())
    await paste(``, [file(`b.png`, `image/png`)])
    await act(() => remove().click())
    expect(one(`chat-image-row`)).toBeNull()
    expect(document.activeElement?.id).toBe(`chat-image`)
    expect(said()).toBe(`Image removed`)
  })

  it(`shows why an image was not attached, tied to the button, with the question kept`, async () => {
    await mount(newChat({ imageError: `Attach a PNG, JPEG or WebP image.` }))
    await type(`Why?`)
    const error = document.getElementById(attachButton().getAttribute(`aria-describedby`)!)
    expect(error?.textContent).toBe(`Attach a PNG, JPEG or WebP image.`)
    expect(error?.getAttribute(`role`)).toBe(`alert`)
    expect(input().value).toBe(`Why?`)
  })

  it(`shows an icon in place of a thumbnail that fails to load`, async () => {
    await mount(newChat({ image: { id: IMAGE, uploading: false } }))
    await act(() => {
      document.querySelector(`img`)!.dispatchEvent(
        new window.Event(`error`) as unknown as Event,
      )
    })
    expect(document.querySelector(`img`)).toBeNull()
    expect(one(`chat-image-row`)?.querySelector(`svg`)).not.toBeNull()
  })

  it(`disables the attach and remove buttons while the question is on its way`, async () => {
    await mount(newChat({ pending: true, image: { id: IMAGE, uploading: false } }))
    expect(attachButton().closest(`fieldset[disabled]`)).not.toBeNull()
    expect(remove().closest(`fieldset[disabled]`)).not.toBeNull()
  })

  it(`opens a turn's image in the viewer`, async () => {
    const shown = chat([answer()])
    shown.turns[0].image = { id: IMAGE }
    await mount(oneChat({ chat: shown }))
    const view = document.querySelector<HTMLButtonElement>(`[aria-label="View image"]`)!
    expect(view.querySelector(`img`)?.getAttribute(`src`)).toBe(`/images/${IMAGE}`)
    expect(document.querySelector(`dialog img[alt="Image attached to the question"]`)).toBeNull()
    await act(() => view.click())
    expect(document.querySelector(`dialog img[alt="Image attached to the question"]`))
      .not.toBeNull()
  })

  it(`says so when a turn's image fails to load`, async () => {
    const shown = chat([answer()])
    shown.turns[0].image = { id: IMAGE }
    await mount(oneChat({ chat: shown }))
    await act(() => {
      document.querySelector(`[aria-label="View image"] img`)!.dispatchEvent(
        new window.Event(`error`) as unknown as Event,
      )
    })
    expect(one(`chat-question`)?.textContent).toContain(`Couldn't load the image.`)
    expect(document.querySelector(`[aria-label="View image"]`)).toBeNull()
  })

  it(`draws no picture for a turn with none`, async () => {
    await mount(oneChat())
    expect(document.querySelector(`[aria-label="View image"]`)).toBeNull()
  })
})
