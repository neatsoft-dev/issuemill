import { expect } from "@std/expect"
import { stub } from "@std/testing/mock"
import { describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import type { EngineChat, EngineChatList } from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { LocalReads } from "../modules.ts"
import { DATA_AGE_ALLOWANCE_MS } from "./data-age.ts"
import {
  type ChatAsk,
  createEngineChatStore,
  type EngineChatRead,
  engineChatsPath,
  type EngineChatsRead,
  transcribeChat,
} from "./engine-chat.ts"
import { memoryDevice } from "./memory-reads.ts"
import { READ_KEYS } from "./read-keys.ts"

it(`recognizes disabled dictation by reason and keeps other failures retryable`, async () => {
  const responses = [
    Response.json({ error: { reason: `CHAT_DICTATION_OFF` } }, { status: 503 }),
    Response.json({ error: { reason: `UNAVAILABLE` } }, { status: 503 }),
    Response.json({ text: `  `, raw: `  ` }),
  ]
  using _post = stub(globalThis, `fetch`, async () => {
    const response = responses.shift()
    if (!response) throw new TypeError(`offline`)
    return response
  })
  const clip = new Blob([`hello`])
  const { signal } = new AbortController()
  expect(await transcribeChat(clip, signal)).toBe(`off`)
  expect(await transcribeChat(clip, signal)).toBe(`failed`)
  expect(await transcribeChat(clip, signal)).toBe(`failed`)
  expect(await transcribeChat(clip, signal)).toBe(`failed`)
})

it(`posts one raw clip and distinguishes an exhausted budget from other failures`, async () => {
  const clip = new Blob([`hello`], { type: `audio/webm;codecs=opus` })
  const cancel = new AbortController()
  const answer = { text: `Hello.`, raw: `hello` }
  const responses = [
    Response.json(answer),
    Response.json({ error: { reason: `CHAT_DICTATION_BUDGET` } }, { status: 429 }),
    Response.json({ error: { reason: `CHAT_DICTATION_FAILED` } }, { status: 502 }),
  ]
  using post = stub(globalThis, `fetch`, () => Promise.resolve(responses.shift()!))
  expect(await transcribeChat(clip, cancel.signal)).toEqual(answer)
  expect(post.calls).toHaveLength(1)
  const [url, init] = post.calls[0].args
  expect(url).toBe(`/api/engine/chat-dictation`)
  expect(init?.method).toBe(`POST`)
  expect(init?.body).toBe(clip)
  expect(new Headers(init?.headers).get(`content-type`)).toBe(clip.type)
  expect(await transcribeChat(clip, cancel.signal)).toBe(`budget`)
  expect(await transcribeChat(clip, cancel.signal)).toBe(`failed`)
})

/** Lets a settled read reach the store. */
const tick = () => new Promise((settle) => setTimeout(settle, 0))

const A = `01a1cd00-0000-7000-8000-0000000000c1`
const B = `01a1cd00-0000-7000-8000-0000000000c2`
const RUN = `01a1cd00-0000-7000-8000-0000000000a1`
const chatOf = (id: string) =>
  ({ id, now: `2026-11-29T10:00:00.000Z`, turns: [] }) as unknown as EngineChat
const LIST: EngineChatList = { now: `2026-11-29T10:00:00.000Z`, chats: [], hasMore: false }

/** A store whose reads and sends wait until the test settles them. */
function store(device?: LocalReads) {
  const chats: { id: string; settle: (read: EngineChatRead) => void }[] = []
  const lists: { run: string | null; settle: (read: EngineChatsRead) => void }[] = []
  const sends: { ask: ChatAsk; settle: () => void; refuse: (cause: unknown) => void }[] = []
  const retries: { turnId: string; settle: () => void; refuse: (cause: unknown) => void }[] = []
  const uploads: {
    file: File
    signal: AbortSignal
    stored: (id: string) => void
    refused: (message: string | null) => void
    lost: () => void
  }[] = []
  const deleted: string[] = []
  const data = createEngineChatStore({
    uploadImage: (file, signal) =>
      new Promise((resolve, reject) =>
        uploads.push({
          file,
          signal,
          stored: (id) => resolve({ ok: true, id }),
          refused: (message) => resolve({ ok: false, message }),
          lost: () => reject(new Error(`network`)),
        })
      ),
    deleteImage: (id) => {
      deleted.push(id)
      return Promise.reject(new Error(`already swept`))
    },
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
  }, device)
  return { data, chats, lists, sends, retries, uploads, deleted }
}

describe(`engine chat store`, () => {
  const saved = `2026-11-28T08:15:00.000Z`
  const unavailable = { ok: false, status: 503, error: `unavailable` } as const

  // Regression for https://github.com/spy4x/issuemill/issues/2706
  it(`dates empty run history through a server failure until a fresh list arrives`, async () => {
    const { device, save } = memoryDevice()
    save(READ_KEYS.engineChats(RUN), LIST, Date.parse(saved))
    const { data, lists } = store(device)
    data.open({ run: RUN, context: `run` })
    await tick()
    expect(data.listReadAt.value).toBe(saved)
    lists[0].settle(unavailable)
    await tick()
    expect(data.list.value).toEqual(LIST)
    expect(data.listReadAt.value).toBe(saved)
    const fresh = data.refresh()
    lists[1].settle({ ok: true, list: LIST })
    await fresh
    expect(data.listReadAt.value).toBeNull()
    const time = new FakeTime()
    try {
      const startedAt = Date.now()
      const fallback = data.refresh()
      lists[2].settle(unavailable)
      await fallback
      expect(data.listReadAt.value).toBeNull()
      await time.tickAsync(DATA_AGE_ALLOWANCE_MS)
      expect(data.listReadAt.value).toBe(new Date(startedAt).toISOString())
    } finally {
      time.restore()
    }
    const refused = data.refresh()
    lists[3].settle({ ok: false, status: 403, error: `forbidden` })
    await refused
    expect(data.list.value).toBeNull()
    expect(data.listReadAt.value).toBeNull()
  })

  it(`keeps the saved chat time separate from live history until the chat recovers`, async () => {
    const { device, save } = memoryDevice()
    save(READ_KEYS.engineChat(A), chatOf(A), Date.parse(saved))
    const { data, chats, lists } = store(device)
    data.open({ chat: A })
    await tick()
    expect(data.chatReadAt.value).toBe(saved)
    chats[0].settle(unavailable)
    const history = data.readHistory()
    lists[0].settle({ ok: true, list: LIST })
    await history
    await tick()
    expect(data.chatReadAt.value).toBe(saved)
    expect(data.listReadAt.value).toBeNull()
    const fresh = data.refresh()
    chats[1].settle({ ok: true, chat: chatOf(A) })
    await fresh
    expect(data.chatReadAt.value).toBeNull()
    const time = new FakeTime()
    try {
      const startedAt = Date.now()
      const fallback = data.refresh()
      chats[2].settle(unavailable)
      await fallback
      expect(data.chatReadAt.value).toBeNull()
      await time.tickAsync(DATA_AGE_ALLOWANCE_MS)
      expect(data.chatReadAt.value).toBe(new Date(startedAt).toISOString())
    } finally {
      time.restore()
    }
  })

  it(`drops saved times on switches, late answers, missing chats and reset`, async () => {
    const { device, save } = memoryDevice()
    save(READ_KEYS.engineChats(null), LIST, Date.parse(saved))
    save(READ_KEYS.engineChat(A), chatOf(A), Date.parse(saved))
    const { data, lists, chats } = store(device)
    data.open({ run: null, context: `none` })
    await tick()
    expect(data.listReadAt.value).toBe(saved)
    data.open({ chat: A })
    expect(data.listReadAt.value).toBeNull()
    lists[0].settle(unavailable)
    await tick()
    expect(data.listReadAt.value).toBeNull()
    expect(data.chatReadAt.value).toBe(saved)
    data.open({ chat: B })
    expect(data.chatReadAt.value).toBeNull()
    chats[0].settle(unavailable)
    await tick()
    expect(data.chatReadAt.value).toBeNull()
    data.open({ chat: A })
    await tick()
    expect(data.chatReadAt.value).toBe(saved)
    chats[2].settle({ ok: false, missing: true, status: 404, code: `CHAT_NOT_FOUND` })
    await tick()
    expect(data.chatReadAt.value).toBeNull()
    data.open({ run: null, context: `none` })
    await tick()
    expect(data.listReadAt.value).toBe(saved)
    data.reset()
    expect(data.listReadAt.value).toBeNull()
  })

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

  /** Each way a question fails, asked in the chat open now. */
  const FAILURES = [
    {
      name: `question`,
      fail: (made: ReturnType<typeof store>) => {
        const lost = made.data.send(`One`)
        return async () => {
          made.sends.at(-1)!.refuse(new Error(`socket closed`))
          await lost
        }
      },
      error: (made: ReturnType<typeof store>) => made.data.sendError.value,
    },
    {
      name: `retry`,
      fail: (made: ReturnType<typeof store>) => {
        const lost = made.data.retry(B)
        return async () => {
          made.retries.at(-1)!.refuse(new Error(`socket closed`))
          await lost
        }
      },
      error: (made: ReturnType<typeof store>) => made.data.retryError.value,
    },
  ]

  for (const { name, fail, error } of FAILURES) {
    it(`shows a failed ${name} on its own chat only, also after asking in another`, async () => {
      const made = store()
      const closeA = made.data.open({ chat: A })
      const answer = fail(made)
      closeA()
      const closeB = made.data.open({ chat: B })
      await answer()
      expect(error(made)).toBeNull()
      const answerB = fail(made)
      await answerB()
      closeB()
      made.data.open({ chat: A })
      expect(error(made)).toEqual({ message: null })
    })

    it(`keeps a ${name}'s failure that arrived on no chat page until its chat is left`, async () => {
      const made = store()
      const closeA = made.data.open({ chat: A })
      const answer = fail(made)
      closeA()
      await answer()
      made.data.open({ chat: B })()
      made.data.open({ chat: A })
      expect(error(made)).toEqual({ message: null })
      made.data.open({ chat: B })
      made.data.open({ chat: A })
      expect(error(made)).toBeNull()
    })

    it(`forgets a failed ${name} on sign-out`, async () => {
      const made = store()
      made.data.open({ chat: A })
      await fail(made)()
      made.data.reset()
      made.data.open({ chat: A })
      expect(error(made)).toBeNull()
    })
  }

  it(`changes nothing when a retry ends after sign-out`, async () => {
    const { data, retries } = store()
    data.open({ chat: A })
    const refused = data.retry(B)
    data.reset()
    data.open({ chat: A })
    retries[0].refuse(new Error(`socket closed`))
    await refused
    expect(data.retryError.value).toBeNull()
    const recorded = data.retry(B)
    data.reset()
    data.open({ chat: A })
    void data.retry(RUN)
    retries[1].settle()
    await recorded
    expect([data.asked.value, data.retrying.value]).toEqual([null, true])
  })

  it(`asks the API for the chats about one run only when given one`, () => {
    expect(engineChatsPath(null)).toBe(`/api/engine/chats`)
    expect(engineChatsPath(RUN)).toBe(`/api/engine/chats?run=${RUN}`)
  })

  const png = (size = 8, type = `image/png`) =>
    new File([new Uint8Array(size)], `shot.png`, { type })
  const IMG1 = `01a1cd00-0000-7000-8000-0000000000f1`
  const IMG2 = `01a1cd00-0000-7000-8000-0000000000f2`

  /** A store on a chat page with one image already stored. */
  async function attached() {
    const made = store()
    made.data.open({ chat: A })
    made.data.attach(png())
    made.uploads[0].stored(IMG1)
    await tick()
    return made
  }

  it(`uploads an attached image and keeps its id`, async () => {
    const { data, uploads } = store()
    data.attach(png())
    expect(data.image.value).toEqual({ id: null, uploading: true })
    uploads[0].stored(IMG1)
    await tick()
    expect(data.image.value).toEqual({ id: IMG1, uploading: false })
    expect(data.imageError.value).toBeNull()
  })

  it(`refuses a wrong type or an oversize file without sending it, keeping the earlier image`, async () => {
    const { data, uploads } = await attached()
    data.attach(png(8, `application/pdf`))
    expect(data.imageError.value).toBe(`Reason.CHAT_IMAGE_TYPE`)
    data.attach(png(10 * 1024 * 1024 + 1))
    expect(data.imageError.value).toBe(`Reason.CHAT_IMAGE_TOO_LARGE`)
    expect(uploads).toHaveLength(1)
    expect(data.image.value).toEqual({ id: IMG1, uploading: false })
  })

  it(`takes a file of exactly the size limit`, () => {
    const { data, uploads } = store()
    data.attach(png(10 * 1024 * 1024))
    expect(uploads).toHaveLength(1)
  })

  it(`replaces the image once the new one is stored, and deletes the old one`, async () => {
    const { data, uploads, deleted } = await attached()
    data.attach(png())
    expect(data.image.value).toEqual({ id: IMG1, uploading: true })
    uploads[1].stored(IMG2)
    await tick()
    expect(data.image.value).toEqual({ id: IMG2, uploading: false })
    expect(deleted).toEqual([IMG1])
  })

  it(`keeps the earlier image when an upload is refused or lost, with the reason`, async () => {
    const { data, uploads, deleted } = await attached()
    data.attach(png())
    uploads[1].refused(`Five images already wait.`)
    await tick()
    expect(data.imageError.value).toBe(`Five images already wait.`)
    expect(data.image.value).toEqual({ id: IMG1, uploading: false })
    data.attach(png())
    expect(data.imageError.value).toBeNull()
    uploads[2].lost()
    await tick()
    expect(data.imageError.value).toBe(`Chat.imageUploadFailed`)
    expect(data.image.value).toEqual({ id: IMG1, uploading: false })
    expect(deleted).toEqual([])
  })

  it(`aborts the upload a second attach replaces, and deletes what it stored late`, async () => {
    const { data, uploads, deleted } = store()
    data.attach(png())
    data.attach(png())
    expect(uploads[0].signal.aborted).toBe(true)
    uploads[1].stored(IMG2)
    await tick()
    uploads[0].stored(IMG1)
    await tick()
    expect(data.image.value).toEqual({ id: IMG2, uploading: false })
    expect(deleted).toEqual([IMG1])
  })

  it(`shows nothing for an aborted upload that fails`, async () => {
    const { data, uploads } = store()
    data.attach(png())
    data.removeImage()
    uploads[0].lost()
    await tick()
    expect(data.imageError.value).toBeNull()
    expect(data.image.value).toBeNull()
  })

  it(`cancels the upload on remove, bringing the earlier image back`, async () => {
    const { data, uploads, deleted } = await attached()
    data.attach(png())
    data.removeImage()
    expect(uploads[1].signal.aborted).toBe(true)
    expect(data.image.value).toEqual({ id: IMG1, uploading: false })
    expect(deleted).toEqual([])
    uploads[1].stored(IMG2)
    await tick()
    expect(data.image.value).toEqual({ id: IMG1, uploading: false })
    expect(deleted).toEqual([IMG2])
  })

  it(`drops a stored image on remove, deletes it and clears the error`, async () => {
    const { data, deleted } = await attached()
    data.attach(png(8, `text/plain`))
    data.removeImage()
    expect(data.image.value).toBeNull()
    expect(data.imageError.value).toBeNull()
    expect(deleted).toEqual([IMG1])
  })

  it(`asks with the stored image's id, then drops it without deleting it`, async () => {
    const { data, sends, deleted } = await attached()
    data.attach(png(8, `text/plain`))
    const sent = data.send(`What is this?`)
    await tick()
    expect(sends[0].ask).toEqual({ chatId: A, text: `What is this?`, imageId: IMG1 })
    sends[0].settle()
    await sent
    expect(data.image.value).toBeNull()
    expect(data.imageError.value).toBeNull()
    expect(deleted).toEqual([])
  })

  it(`waits for the upload before asking, and refuses a second question meanwhile`, async () => {
    const { data, sends, uploads } = store()
    data.open({ chat: A })
    data.attach(png())
    const sent = data.send(`What is this?`)
    expect(data.sending.value).toBe(true)
    expect(await data.send(`Again`)).toBeNull()
    await tick()
    expect(sends).toHaveLength(0)
    uploads[0].stored(IMG1)
    await tick()
    expect(sends[0].ask).toEqual({ chatId: A, text: `What is this?`, imageId: IMG1 })
    sends[0].settle()
    expect(await sent).toEqual({ chatId: A, turnId: B })
  })

  for (
    const [name, fail, shown] of [
      [`lost`, null, `Chat.imageNotSent`],
      [`refused`, `This image can't be read.`, `This image can't be read.`],
    ] as const
  ) {
    it(`asks nothing when the awaited upload is ${name}`, async () => {
      const { data, sends, uploads } = store()
      data.open({ chat: A })
      data.attach(png())
      const sent = data.send(`What is this?`)
      if (fail === null) uploads[0].lost()
      else uploads[0].refused(fail)
      expect(await sent).toBeNull()
      expect(sends).toHaveLength(0)
      expect(data.imageError.value).toBe(shown)
      expect(data.sendError.value).toBeNull()
      expect(data.sending.value).toBe(false)
    })
  }

  for (const earlier of [false, true]) {
    it(
      `asks nothing when the awaited upload is cancelled, ${
        earlier ? `bringing the earlier image back` : `with no earlier image`
      }`,
      async () => {
        const { data, sends, uploads } = earlier ? await attached() : store()
        data.open({ chat: A })
        data.attach(png())
        const sent = data.send(`What is this?`)
        data.removeImage()
        // An aborted request ends with a rejection.
        uploads.at(-1)!.lost()
        await tick()
        expect(sends).toHaveLength(0)
        expect(await sent).toBeNull()
        expect(data.image.value).toEqual(earlier ? { id: IMG1, uploading: false } : null)
        expect(data.imageError.value).toBeNull()
        expect(data.sendError.value).toBeNull()
        expect(data.sending.value).toBe(false)
      },
    )
  }

  it(`keeps the image of a question on its way when Remove arrives late`, async () => {
    const { data, sends, deleted } = await attached()
    const sent = data.send(`What is this?`)
    await tick()
    data.removeImage()
    expect(deleted).toEqual([])
    expect(data.image.value).toEqual({ id: IMG1, uploading: false })
    sends[0].settle()
    await sent
  })

  it(`drops an image that is gone, says so and reads the open chat again`, async () => {
    const { data, chats, sends } = await attached()
    const sent = data.send(`What is this?`)
    const reads = chats.length
    await tick()
    sends[0].refuse(
      new RealtimeRequestError(`not_found`, `There's no such image.`, {
        code: `CHAT_IMAGE_NOT_FOUND`,
      }),
    )
    expect(await sent).toBeNull()
    expect(data.image.value).toBeNull()
    expect(data.imageError.value).toBe(`Chat.imageGone`)
    expect(data.sendError.value).toBeNull()
    expect(chats).toHaveLength(reads + 1)
  })

  it(`keeps the image when the question is refused for another reason`, async () => {
    const { data, sends } = await attached()
    const sent = data.send(`What is this?`)
    await tick()
    sends[0].refuse(new RealtimeRequestError(`conflict`, `Wait.`, { code: `CHAT_BUSY` }))
    expect(await sent).toBeNull()
    expect(data.image.value).toEqual({ id: IMG1, uploading: false })
    expect(data.sendError.value).toEqual({ message: `Wait.` })
  })

  it(`keeps the image while moving between chat pages`, async () => {
    const { data } = await attached()
    data.open({ run: null, context: `none` })
    expect(data.image.value).toEqual({ id: IMG1, uploading: false })
  })

  it(`clears the image on sign-out, aborting the upload and deleting nothing after it`, async () => {
    const { data, uploads, deleted } = await attached()
    data.attach(png())
    data.reset()
    expect(uploads[1].signal.aborted).toBe(true)
    expect(data.image.value).toBeNull()
    uploads[1].stored(IMG2)
    await tick()
    expect(data.image.value).toBeNull()
    expect(deleted).toEqual([])
  })

  it(`changes nothing when a question or its upload ends after sign-out`, async () => {
    const { data, sends, uploads } = store()
    data.open({ chat: A })
    data.attach(png())
    const waiting = data.send(`One`)
    data.reset()
    uploads[0].lost()
    expect(await waiting).toBeNull()
    expect(data.imageError.value).toBeNull()
    expect(sends).toHaveLength(0)
    data.open({ chat: A })
    const sent = data.send(`Two`)
    await tick()
    data.reset()
    sends[0].refuse(new Error(`socket closed`))
    expect(await sent).toBeNull()
    expect(data.sendError.value).toBeNull()
    expect(data.asked.value).toBeNull()
  })

  it(`changes nothing when a question succeeds after sign-out`, async () => {
    const { data, sends, uploads } = store()
    data.open({ chat: A })
    const sent = data.send(`One`)
    await tick()
    data.reset()
    data.open({ chat: A })
    data.attach(png())
    uploads[0].stored(IMG2)
    await tick()
    sends[0].settle()
    expect(await sent).toBeNull()
    expect(data.asked.value).toBeNull()
    expect(data.image.value).toEqual({ id: IMG2, uploading: false })
  })

  it(`drops the typed question at sign-out`, () => {
    const { data } = store()
    data.draft.value = `Why?`
    data.reset()
    expect(data.draft.value).toBe(``)
  })

  it(`stays sending for a new session's question when an old one ends`, async () => {
    const { data, sends } = store()
    data.open({ chat: A })
    const old = data.send(`One`)
    await tick()
    data.reset()
    data.open({ chat: A })
    void data.send(`Two`)
    sends[0].settle()
    await old
    expect(data.sending.value).toBe(true)
  })

  it(`keeps the fresher chat and list when a failed read returns an older saved copy`, async () => {
    const freshChat = chatOf(A)
    const staleChat = { ...freshChat, now: `2026-11-20T10:00:00.000Z` }
    const staleList: EngineChatList = { ...LIST, now: `2026-11-20T10:00:00.000Z` }
    let chatCalls = 0
    let listCalls = 0
    let resolveChat!: () => void
    let resolveList!: () => void
    const device = {
      through: async <T>(key: string, fn: () => Promise<T>) => {
        if (key === READ_KEYS.engineChat(A)) {
          chatCalls++
          if (chatCalls === 1) return { value: await fn(), fresh: true, savedAt: 100 }
          await new Promise<void>((r) => resolveChat = r)
          return { value: staleChat as T, fresh: false, savedAt: 1 }
        }
        listCalls++
        if (listCalls === 1) return { value: await fn(), fresh: true, savedAt: 100 }
        await new Promise<void>((r) => resolveList = r)
        return { value: staleList as T, fresh: false, savedAt: 1 }
      },
      clear: () => Promise.resolve(),
    } as unknown as LocalReads
    const data = createEngineChatStore({
      readChat: () => Promise.resolve({ ok: true, chat: freshChat }),
      readChats: () => Promise.resolve({ ok: true, list: LIST }),
      send: () => Promise.resolve({ chatId: A, turnId: `t1` }),
      retry: () => Promise.resolve({ chatId: A, turnId: `t1` }),
      uploadImage: () => Promise.resolve({ ok: true, id: `i1` }),
      deleteImage: () => Promise.resolve(),
    }, device)
    data.open({ chat: A })
    await tick()
    expect(data.chat.value).toEqual(freshChat)
    const p1 = data.refresh()
    expect(data.refreshing.value).toBe(true)
    resolveChat()
    await p1
    expect(data.refreshing.value).toBe(false)
    expect(data.chat.value).toEqual(freshChat)
    expect(data.chatReadAt.value).toBeNull()

    data.open({ run: null, context: `general` as never })
    await tick()
    expect(data.list.value).toEqual(LIST)
    const p2 = data.refresh()
    expect(data.refreshing.value).toBe(true)
    resolveList()
    await p2
    expect(data.refreshing.value).toBe(false)
    expect(data.list.value).toEqual(LIST)
    expect(data.listReadAt.value).toBeNull()
  })
})
