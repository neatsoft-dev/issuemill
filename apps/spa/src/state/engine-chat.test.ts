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
  const retries: { turnId: string; settle: () => void; refuse: (cause: unknown) => void }[] = []
  const data = createEngineChatStore({
    readChat: (id) => new Promise((settle) => chats.push({ id, settle })),
    readChats: (run) => new Promise((settle) => lists.push({ run, settle })),
    send: (ask) =>
      new Promise((resolve, refuse) =>
        sends.push({ ask, settle: () => resolve({ chatId: A, turnId: B }), refuse })
      ),
    retry: (turnId) =>
      new Promise((resolve, refuse) =>
        retries.push({ turnId, settle: () => resolve({ chatId: A, turnId }), refuse })
      ),
  })
  return { data, chats, lists, sends, retries }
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
    data.open({ run: RUN, context: `run` })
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

  it(`asks a new chat in the page's context, naming the run only in the run context`, async () => {
    const { data, sends } = store()
    data.open({ run: RUN, context: `run` })
    void data.send(`Why?`)
    expect(sends[0].ask).toEqual({ context: `run`, runId: RUN, text: `Why?` })
    sends[0].settle()
    await tick()
    data.open({ run: null, context: `none` })
    void data.send(`What ran?`)
    expect(sends[1].ask).toEqual({ context: `none`, text: `What ran?` })
    sends[1].settle()
    await tick()
    data.open({ run: null, context: `recent` })
    void data.send(`What ran lately?`)
    expect(sends[2].ask).toEqual({ context: `recent`, text: `What ran lately?` })
    sends[2].settle()
    await tick()
    // A run page's chat switched to another context names no run: the API refuses one.
    data.open({ run: RUN, context: `none` })
    void data.send(`Anything?`)
    expect(sends[3].ask).toEqual({ context: `none`, text: `Anything?` })
  })

  it(`names no context in a follow-up, which keeps its chat's`, () => {
    const { data, sends } = store()
    data.open({ chat: A })
    void data.send(`And then?`)
    expect(`context` in sends[0].ask).toBe(false)
  })

  it(`lists every chat, not the run's, once the context is not the run`, () => {
    const { data, lists } = store()
    data.open({ run: RUN, context: `recent` })
    expect(lists.map((l) => l.run)).toEqual([null])
  })

  it(`treats the same run in another context as another page and drops its list and send error`, async () => {
    const { data, lists, sends } = store()
    data.open({ run: null, context: `none` })
    lists[0].settle({ ok: true, list: LIST })
    await tick()
    const lost = data.send(`One`)
    sends[0].refuse(new Error(`socket closed`))
    await lost
    expect(data.list.value).toBe(LIST)
    expect(data.sendError.value).not.toBeNull()
    data.open({ run: null, context: `recent` })
    expect(data.list.value).toBeNull()
    expect(data.sendError.value).toBeNull()
  })

  it(`reads every chat for a chat page's history on demand, and drops it once another page opens`, async () => {
    const { data, chats, lists } = store()
    data.open({ chat: A })
    expect(lists).toHaveLength(0)
    const read = data.readHistory()
    expect(lists.map((l) => l.run)).toEqual([null])
    data.open({ chat: B })
    lists[0].settle({ ok: true, list: LIST })
    await read
    expect(data.list.value).toBeNull()
    const again = data.readHistory()
    lists[1].settle({ ok: true, list: LIST })
    await again
    expect(data.list.value).toBe(LIST)
    expect(chats).toHaveLength(2)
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

  it(`retries a turn in the open chat, reads it again and marks the turn as asked`, async () => {
    const { data, chats, retries } = store()
    data.open({ chat: A })
    const retried = data.retry(B)
    expect(data.retrying.value).toBe(true)
    expect(retries[0].turnId).toBe(B)
    retries[0].settle()
    await retried
    expect(data.retrying.value).toBe(false)
    expect(data.asked.value).toBe(B)
    expect(chats).toHaveLength(2)
  })

  it(`sends one retry while one is on its way`, async () => {
    const { data, retries } = store()
    data.open({ chat: A })
    void data.retry(B)
    void data.retry(B)
    await tick()
    expect(retries).toHaveLength(1)
  })

  it(`keeps the API's words when it refuses a retry, none when it never answered, and clears them on success`, async () => {
    const { data, retries } = store()
    data.open({ chat: A })
    const refused = data.retry(B)
    retries[0].refuse(
      new RealtimeRequestError(`conflict`, `Wait for the run to end.`, { code: `CHAT_BUSY` }),
    )
    await refused
    expect(data.retryError.value).toEqual({ message: `Wait for the run to end.` })
    const lost = data.retry(B)
    expect(data.retryError.value).toBeNull()
    retries[1].refuse(new Error(`socket closed`))
    await lost
    expect(data.retryError.value).toEqual({ message: null })
    const done = data.retry(B)
    retries[2].settle()
    await done
    expect(data.retryError.value).toBeNull()
  })

  it(`drops a retry error once another chat opens`, async () => {
    const { data, retries } = store()
    data.open({ chat: A })
    const lost = data.retry(B)
    retries[0].refuse(new Error(`socket closed`))
    await lost
    data.open({ chat: B })
    expect(data.retryError.value).toBeNull()
  })

  it(`asks the API for the chats about one run only when given one`, () => {
    expect(engineChatsPath(null)).toBe(`/api/engine/chats`)
    expect(engineChatsPath(RUN)).toBe(`/api/engine/chats?run=${RUN}`)
  })
})
