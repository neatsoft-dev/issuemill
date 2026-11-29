import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineChat, EngineChatList } from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import {
  type ChatAsk,
  createEngineChatStore,
  type EngineChatRead,
  engineChatsPath,
  type EngineChatsRead,
} from "./engine-chat.ts"

/** Lets a settled read reach the store. */
const tick = () => new Promise((settle) => setTimeout(settle, 0))

const A = `01a1cd00-0000-7000-8000-0000000000c1`
const B = `01a1cd00-0000-7000-8000-0000000000c2`
const RUN = `01a1cd00-0000-7000-8000-0000000000a1`
const chatOf = (id: string) =>
  ({ id, now: `2026-11-29T10:00:00.000Z`, turns: [] }) as unknown as EngineChat
const LIST = { now: `2026-11-29T10:00:00.000Z`, chats: [] } as EngineChatList

/** A store whose reads and sends wait until the test settles them. */
function store() {
  const chats: { id: string; settle: (read: EngineChatRead) => void }[] = []
  const lists: { run: string | null; settle: (read: EngineChatsRead) => void }[] = []
  const sends: { ask: ChatAsk; settle: () => void; refuse: (cause: unknown) => void }[] = []
  const data = createEngineChatStore({
    readChat: (id) => new Promise((settle) => chats.push({ id, settle })),
    readChats: (run) => new Promise((settle) => lists.push({ run, settle })),
    send: (ask) =>
      new Promise((resolve, refuse) =>
        sends.push({ ask, settle: () => resolve({ chatId: A, turnId: B }), refuse })
      ),
  })
  return { data, chats, lists, sends }
}

describe(`engine chat store`, () => {
  it(`reads nothing until a chat page opens, then the chat or the list it shows`, async () => {
    const { data, chats, lists } = store()
    await data.refresh()
    expect(chats.length + lists.length).toBe(0)
    data.open({ chat: A })
    chats[0].settle({ ok: true, chat: chatOf(A) })
    await tick()
    expect(data.chat.value?.id).toBe(A)
    data.open({ run: RUN })
    expect(lists.map((l) => l.run)).toEqual([RUN])
    expect(data.chat.value).toBeNull()
    lists[0].settle({ ok: true, list: LIST })
    await tick()
    expect(data.list.value).toBe(LIST)
  })

  it(`reads again on a refresh while open, and stops once the page closes`, () => {
    const { data, chats } = store()
    const close = data.open({ chat: A })
    void data.refresh()
    expect(chats).toHaveLength(2)
    close()
    void data.refresh()
    expect(chats).toHaveLength(2)
  })

  it(`drops an answer for a chat page that is no longer open`, async () => {
    const { data, chats } = store()
    data.open({ chat: A })
    data.open({ chat: B })
    chats[0].settle({ ok: true, chat: chatOf(A) })
    await tick()
    expect(data.chat.value).toBeNull()
    chats[1].settle({ ok: true, chat: chatOf(B) })
    await tick()
    expect(data.chat.value?.id).toBe(B)
  })

  it(`records a chat the API does not hold as missing`, async () => {
    const { data, chats } = store()
    data.open({ chat: A })
    chats[0].settle({ ok: false, missing: true, status: 404, code: `CHAT_NOT_FOUND` })
    await tick()
    expect(data.missing.value).toBe(A)
    expect(data.chat.value).toBeNull()
  })

  it(`asks a follow-up in the open chat and reads it again`, async () => {
    const { data, chats, sends } = store()
    data.open({ chat: A })
    const sent = data.send(`And then?`)
    expect(data.sending.value).toBe(true)
    expect(sends[0].ask).toEqual({ chatId: A, text: `And then?` })
    sends[0].settle()
    expect(await sent).toEqual({ chatId: A, turnId: B })
    expect(data.sending.value).toBe(false)
    expect(data.asked.value).toBe(B)
    expect(chats).toHaveLength(2)
  })

  it(`asks a new chat about the page's run, or about all runs without one`, () => {
    const { data, sends } = store()
    data.open({ run: RUN })
    void data.send(`Why?`)
    expect(sends[0].ask).toEqual({ runId: RUN, text: `Why?` })
    sends[0].settle()
    data.open({ run: null })
    return tick().then(() => {
      void data.send(`What ran?`)
      expect(sends[1].ask).toEqual({ text: `What ran?` })
    })
  })

  it(`refuses a second question while one is on its way`, async () => {
    const { data, sends } = store()
    data.open({ chat: A })
    void data.send(`One`)
    expect(await data.send(`Two`)).toBeNull()
    expect(sends).toHaveLength(1)
  })

  it(`keeps the API's words when it refuses, and none when it never answered`, async () => {
    const { data, sends } = store()
    data.open({ chat: A })
    const refused = data.send(`One`)
    sends[0].refuse(
      new RealtimeRequestError(`conflict`, `Wait for the answer first.`, { code: `CHAT_BUSY` }),
    )
    expect(await refused).toBeNull()
    expect(data.sendError.value).toEqual({ message: `Wait for the answer first.` })
    const lost = data.send(`One`)
    sends[1].refuse(new Error(`socket closed`))
    await lost
    expect(data.sendError.value).toEqual({ message: null })
  })

  it(`asks the API for the chats about one run only when given one`, () => {
    expect(engineChatsPath(null)).toBe(`/api/engine/chats`)
    expect(engineChatsPath(RUN)).toBe(`/api/engine/chats?run=${RUN}`)
  })
})
