/**
 * Chat (spy4x/ringmaster#513): the owner's questions about a run or about the engine's data, and
 * the read runs' answers. The page reads `GET /api/engine/chats/:id` while one chat is open, and
 * `GET /api/engine/chats` (with `?run=`) while a new chat's page is; it asks through the command
 * `engine.chat.send`. Both reads and the command hold the engine's own gate; nothing here reads
 * anything else.
 *
 * @module
 */
import { computed, type Signal, signal } from "@preact/signals"
import {
  CHAT_IMAGE_MAX_BYTES,
  CHAT_IMAGE_TYPES,
  type ChatContextName,
  type ChatDictation,
  type EngineChat,
  type EngineChatList,
} from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import { ReadRefused } from "@spy4x/realtime/read-cache"
import { callCommand, type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { apiFetch } from "./api.ts"
import { createDataAge } from "./data-age.ts"
import { type EngineReadFailure, failedRead, readFailure, refusedRead } from "./engine-read.ts"
import { READ_KEYS } from "./read-keys.ts"
import type { ChatImageDraft } from "@ui/chat-screen.tsx"
import type { Message } from "@ui/shell/message.ts"

/** The API path of one chat. */
export const engineChatPath = (id: string): string => `/api/engine/chats/${encodeURIComponent(id)}`

/** The API path of the chats list: those about run `run`, or every chat for `null`. */
export const engineChatsPath = (run: string | null): string =>
  run === null ? `/api/engine/chats` : `/api/engine/chats?run=${encodeURIComponent(run)}`

const CHAT_IMAGES_PATH = `/api/engine/chat-images`

/** The API path of one uploaded chat image: its bytes, and its removal. */
export const chatImagePath = (id: string): string => `${CHAT_IMAGES_PATH}/${encodeURIComponent(id)}`

/** How long an upload may take: the server converts the picture, which can take a minute. */
const UPLOAD_TIMEOUT_MS = 120_000

/** Send the clip once. A network failure must never replay a metered request. */
export async function transcribeChat(
  clip: Blob,
  signal: AbortSignal,
): Promise<ChatDictation | `off` | `budget` | `failed`> {
  try {
    const result = await apiFetch<ChatDictation>(`/api/engine/chat-dictation`, {
      method: `POST`,
      body: clip,
      headers: { "content-type": clip.type },
      timeoutMs: UPLOAD_TIMEOUT_MS,
      signal,
    })
    if (!result.ok) {
      if (result.error.reason === `CHAT_DICTATION_OFF`) return `off`
      return result.error.reason === `CHAT_DICTATION_BUDGET` ? `budget` : `failed`
    }
    return result.data.text.trim() ? result.data : `failed`
  } catch {
    return `failed`
  }
}

/** One chat's read: the chat, no such chat, or why it could not be read. */
export type EngineChatRead =
  | { ok: true; chat: EngineChat }
  | { ok: false; missing: true; status?: number; code?: string }
  | (EngineReadFailure & { missing?: false })

/** The chats list's read: the list, or why it could not be read. */
export type EngineChatsRead = { ok: true; list: EngineChatList } | EngineReadFailure

/**
 * A question as the command takes it: a follow-up in `chatId` (which names no context), or a new
 * chat with its `context` and, for the `run` one, its `runId`.
 */
export interface ChatAsk {
  chatId?: string
  runId?: string
  context?: ChatContextName
  text: string
  /** The uploaded image the question carries. */
  imageId?: string
}

/** An upload's end: the stored image, or the API's sentence (`null` when it never answered). */
export type ChatImageUpload = { ok: true; id: string } | { ok: false; message: string | null }

/** Why an upload did not store its image. */
type ChatImageRefusal = Extract<ChatImageUpload, { ok: false }>

/** What the store calls. Injected so tests need no network. */
export interface EngineChatDependencies {
  readChat(id: string): Promise<EngineChatRead>
  readChats(run: string | null): Promise<EngineChatsRead>
  /** The command `engine.chat.send`; a refusal rejects with `RealtimeRequestError`. */
  send(ask: ChatAsk): Promise<{ chatId: string; turnId: string }>
  /** The command `engine.chat.retry`; a refusal rejects with `RealtimeRequestError`. */
  retry(turnId: string): Promise<{ chatId: string; turnId: string }>
  /** Uploads one image. Rejects when no answer came, `signal` aborted included. */
  uploadImage(file: File, signal: AbortSignal): Promise<ChatImageUpload>
  deleteImage(id: string): Promise<void>
}

/** The reads over HTTP and the command over the calls port. A chat's 404 is no such chat. */
export const engineChatHttp: EngineChatDependencies = {
  readChat: async (id) => {
    const result = await apiFetch<EngineChat>(engineChatPath(id), {})
    if (result.ok) return { ok: true, chat: result.data }
    return result.status === 404
      ? { ok: false, missing: true, status: result.status, code: result.error.code }
      : readFailure(result)
  },
  readChats: async (run) => {
    const result = await apiFetch<EngineChatList>(engineChatsPath(run), {})
    return result.ok ? { ok: true, list: result.data } : readFailure(result)
  },
  send: (ask) => callCommand(`engine.chat.send`, ask),
  retry: (turnId) => callCommand(`engine.chat.retry`, { turnId }),
  uploadImage: async (file, signal) => {
    const result = await apiFetch<{ id: string }>(CHAT_IMAGES_PATH, {
      method: `POST`,
      body: file,
      headers: { "content-type": file.type },
      signal,
      timeoutMs: UPLOAD_TIMEOUT_MS,
    })
    return result.ok
      ? { ok: true, id: result.data.id }
      : { ok: false, message: result.error.message }
  },
  deleteImage: async (id) => {
    await apiFetch(chatImagePath(id), { method: `DELETE` })
  },
}

/**
 * The page open: one chat, or a new chat's page with the context it asks in and the run the page
 * names (`null` for none). Only the `run` context uses the run: it is what the chat asks about and
 * what the list narrows to.
 */
export type ChatTarget = { chat: string } | { run: string | null; context: ChatContextName }

/** Why the last question was not recorded: the API's words, or `null` when it gave none. */
export interface ChatSendError {
  message: string | null
}

/** What asking came to: the chat and the turn the API recorded, or `null` when it refused. */
export type ChatSent = { chatId: string; turnId: string } | null

const targetKey = (target: ChatTarget) =>
  `chat` in target ? `chat:${target.chat}` : `new:${target.context}:${target.run ?? ``}`

/** The run a new chat's page asks about, which is only its page's run in the `run` context. */
const askedRun = (target: { run: string | null; context: ChatContextName }) =>
  target.context === `run` ? target.run : null

/**
 * Chat's state: the open chat (`null` until its first read), the chats list of a new chat's page,
 * why the last read failed, the chat's id when there is no such chat, and the question on its way.
 * Why a question or a retry failed is kept for the page it was asked on and shown on that page only.
 * It reads only while a chat page is open (`open` returns the close), so the mirror's hints cost
 * nothing elsewhere. An answer for another page, older than a later read, or arriving after the
 * page closed or the person signed out, is dropped. A failed read keeps what is shown, unless the
 * server refused this person. The device keeps each read's last answer and shows it until the
 * server's replaces it.
 */
export function createEngineChatStore(
  dependencies: EngineChatDependencies = engineChatHttp,
  device: LocalReads = noLocalReads,
) {
  const chat = signal<EngineChat | null>(null)
  const list = signal<EngineChatList | null>(null)
  const chatAge = createDataAge()
  const listAge = createDataAge()
  const chatReadAt = chatAge.readAt
  const listReadAt = listAge.readAt
  const refreshing = signal(false)
  const error = signal<string | null>(null)
  const missing = signal<string | null>(null)
  const sending = signal(false)
  const retrying = signal(false)
  /** The key of `target`, for the errors below to follow the page open. */
  const current = signal<string | null>(null)
  const sendErrors = signal<ReadonlyMap<string, ChatSendError>>(new Map())
  const retryErrors = signal<ReadonlyMap<string, ChatSendError>>(new Map())
  const sendError = computed(() => sendErrors.value.get(current.value ?? ``) ?? null)
  const retryError = computed(() => retryErrors.value.get(current.value ?? ``) ?? null)
  /** An error of `target`'s page arrived while that page was closed, so nobody saw it yet. */
  let unseen = false
  /** The turn this page just asked, so the screen can move focus to its answer once. */
  const asked = signal<string | null>(null)
  /** The draft's image, which stays while the person moves between chat pages, like its text. */
  const image = signal<ChatImageDraft | null>(null)
  const imageError = signal<Message | null>(null)
  /** The question typed so far: one draft, kept while the person moves between chat pages. */
  const draft = signal(``)
  /**
   * The upload in flight; `done` answers why it failed, `aborted` when it was cancelled or
   * replaced, or `null` once the image is stored.
   */
  let upload:
    | { abort: AbortController; done: Promise<ChatImageRefusal | `aborted` | null> }
    | null = null
  /** Counts sign-outs: what was started before the last one changes nothing. */
  let session = 0
  let target: ChatTarget | null = null
  let opened = 0
  const isOpen = () => opened > 0
  let reads = 0

  async function refresh(): Promise<void> {
    const open = target
    if (!isOpen() || open === null) return
    const read = ++reads
    const startedAt = Date.now()
    const current = () => read === reads && opened > 0 && target === open
    refreshing.value = true
    try {
      if (`chat` in open) {
        const id = open.chat
        const answer = await device.through(
          READ_KEYS.engineChat(id),
          async () => {
            const result = await dependencies.readChat(id)
            if (result.ok) return result.chat
            if (result.missing) throw new ReadRefused(result, result.status ?? 404, result.code)
            return refusedRead(result)
          },
          (copy) => {
            if (!current() || (copy && chat.value !== null)) return false
            chat.value = copy?.value ?? null
            if (copy) chatAge.copied(copy.savedAt)
            else chatAge.reset()
          },
        )
        if (!current()) return
        if (answer.fresh) {
          chat.value = answer.value
          chatAge.fresh()
        } else if (chat.value === null) {
          chat.value = answer.value
          chatAge.copied(answer.savedAt)
        } else chatAge.failed(startedAt)
      } else {
        const run = askedRun(open)
        const answer = await device.through(
          READ_KEYS.engineChats(run),
          async () => {
            const result = await dependencies.readChats(run)
            return result.ok ? result.list : refusedRead(result)
          },
          (copy) => {
            if (!current() || (copy && list.value !== null)) return false
            list.value = copy?.value ?? null
            if (copy) listAge.copied(copy.savedAt)
            else listAge.reset()
          },
        )
        if (!current()) return
        if (answer.fresh) {
          list.value = answer.value
          listAge.fresh()
        } else if (list.value === null) {
          list.value = answer.value
          listAge.copied(answer.savedAt)
        } else listAge.failed(startedAt)
      }
      error.value = null
      missing.value = null
    } catch (cause) {
      if (!current()) return
      if (cause instanceof ReadRefused && (cause.failure as { missing?: boolean }).missing) {
        chat.value = null
        chatAge.reset()
        error.value = null
        missing.value = `chat` in open ? open.chat : null
        return
      }
      const failed = failedRead(cause)
      if (failed.refused) {
        chat.value = null
        list.value = null
        chatAge.reset()
        listAge.reset()
      } else if (`chat` in open && chat.value !== null) chatAge.failed(startedAt)
      else if (!(`chat` in open) && list.value !== null) listAge.failed(startedAt)
      error.value = failed.error
    } finally {
      if (current()) refreshing.value = false
    }
  }

  /** Keeps `error` for page `key`, or forgets that page's with `null`. */
  function keep(
    errors: Signal<ReadonlyMap<string, ChatSendError>>,
    key: string,
    error: ChatSendError | null,
  ): void {
    const next = new Map(errors.peek())
    if (error) next.set(key, error)
    else next.delete(key)
    errors.value = next
    if (error && !isOpen() && key === current.peek()) unseen = true
  }

  /** The key of the chat page open now, `null` while none is. */
  const openKey = (): string | null => isOpen() ? current.peek() : null

  /** A chat page opened: read now, and on every refresh until the returned close runs. */
  function open(next: ChatTarget): () => void {
    const key = targetKey(next)
    if (current.peek() !== key) {
      // An error seen on the page being left is gone with it.
      const left = current.peek()
      if (left !== null && !unseen) {
        keep(sendErrors, left, null)
        keep(retryErrors, left, null)
      }
      // Another page: drop what the last one showed, so it never stands in for this one.
      reads++
      refreshing.value = false
      chat.value = null
      list.value = null
      chatAge.reset()
      listAge.reset()
      error.value = null
      missing.value = null
      // `asked` stays: a new chat's question opens that chat's page, which focuses its answer.
      target = next
      current.value = key
    }
    unseen = false
    opened++
    void refresh()
    let closed = false
    return () => {
      if (closed) return
      closed = true
      opened--
    }
  }

  /**
   * Reads every chat for a chat page's history, which the page does not read by itself; a new
   * chat's page already holds its list. An answer for another page is dropped.
   */
  async function readHistory(): Promise<void> {
    const open = target
    if (open === null || !(`chat` in open)) return
    const result = await dependencies.readChats(null)
    if (opened === 0 || target !== open) return
    if (result.ok) list.value = result.list
    else error.value = result.error
  }

  /** Deletes a stored image nobody will send; the server sweeps one this fails to delete. */
  function discard(id: string): void {
    void dependencies.deleteImage(id).catch(() => {})
  }

  /** The stored image alone, once nothing is on its way. */
  const stored = (id: string | null): ChatImageDraft | null =>
    id === null ? null : { id, uploading: false }

  /**
   * Uploads `file` as the draft's image, in place of an upload in flight. A wrong type or size is
   * refused here, and nothing is sent. The earlier stored image stays until the new one is stored,
   * and after a refusal.
   */
  function attach(file: File): void {
    imageError.value = null
    if (!CHAT_IMAGE_TYPES.includes(file.type)) {
      imageError.value = `Reason.CHAT_IMAGE_TYPE`
      return
    }
    if (file.size > CHAT_IMAGE_MAX_BYTES) {
      imageError.value = `Reason.CHAT_IMAGE_TOO_LARGE`
      return
    }
    upload?.abort.abort()
    const abort = new AbortController()
    const started = session
    const previous = image.peek()?.id ?? null
    image.value = { id: previous, uploading: true }
    const done = (async () => {
      let result: ChatImageUpload
      try {
        result = await dependencies.uploadImage(file, abort.signal)
      } catch {
        result = { ok: false, message: null }
      }
      if (abort.signal.aborted) {
        // A late answer never wins. After a sign-out nothing is sent, a DELETE included.
        if (result.ok && started === session) discard(result.id)
        return `aborted`
      }
      upload = null
      if (result.ok) {
        image.value = stored(result.id)
        if (previous !== null) discard(previous)
        return null
      }
      image.value = stored(previous)
      imageError.value = result.message ?? `Chat.imageUploadFailed`
      return result
    })()
    upload = { abort, done }
  }

  /**
   * Cancels the upload in flight, which keeps an earlier image, or else drops the stored one. With
   * a question on its way and no upload in flight it does nothing: that question carries the image.
   */
  function removeImage(): void {
    if (!upload && sending.peek()) return
    imageError.value = null
    const id = image.peek()?.id ?? null
    if (upload) {
      upload.abort.abort()
      upload = null
      image.value = stored(id)
      return
    }
    image.value = null
    if (id !== null) discard(id)
  }

  /**
   * Asks `text`: a follow-up in the open chat, or a new chat in the new chat page's context.
   * Refuses a second question while one is on its way. A recorded question reads the open chat
   * again; a refusal keeps the API's words in the asking page's `sendError`, and no answer at all
   * keeps `null` words.
   * An upload in flight is waited for, and its failure or cancel asks nothing; the question
   * carries the stored image, whose own failures show in `imageError`. An image the server says is
   * gone is dropped, and the page still open is read again.
   */
  async function send(text: string): Promise<ChatSent> {
    const open = target
    if (sending.peek() || open === null) return null
    sending.value = true
    const key = targetKey(open)
    keep(sendErrors, key, null)
    const started = session
    try {
      const failed = upload && await upload.done
      if (started !== session || failed === `aborted`) return null
      if (failed) {
        if (failed.message === null) imageError.value = `Chat.imageNotSent`
        return null
      }
      const imageId = image.peek()?.id
      const run = `chat` in open ? null : askedRun(open)
      const ask: ChatAsk = `chat` in open
        ? { chatId: open.chat, text }
        : run === null
        ? { context: open.context, text }
        : { context: open.context, runId: run, text }
      if (imageId) ask.imageId = imageId
      const sent = await dependencies.send(ask)
      if (started !== session) return null
      image.value = null
      imageError.value = null
      asked.value = sent.turnId
      if (`chat` in open) void refresh()
      return sent
    } catch (cause) {
      if (started !== session) return null
      const code = cause instanceof RealtimeRequestError
        ? (cause.details as { code?: unknown } | undefined)?.code
        : undefined
      if (code === `CHAT_IMAGE_NOT_FOUND`) {
        image.value = null
        imageError.value = `Chat.imageGone`
        void refresh()
        return null
      }
      keep(sendErrors, key, {
        message: cause instanceof RealtimeRequestError && cause.message ? cause.message : null,
      })
      return null
    } finally {
      if (started === session) sending.value = false
    }
  }

  /**
   * Asks turn `turnId` again after its run ended without an answer. Refuses a second retry while
   * one is on its way. A recorded retry reads the open chat again and marks the turn as asked, so
   * focus moves to its new answer; a refusal keeps the API's words in that chat's `retryError`, and
   * no answer at all keeps `null` words.
   */
  async function retry(turnId: string): Promise<void> {
    const open = target
    if (retrying.peek() || open === null || !(`chat` in open)) return
    retrying.value = true
    const key = targetKey(open)
    keep(retryErrors, key, null)
    const started = session
    try {
      await dependencies.retry(turnId)
      if (started !== session) return
      asked.value = turnId
      void refresh()
    } catch (cause) {
      if (started !== session) return
      keep(retryErrors, key, {
        message: cause instanceof RealtimeRequestError && cause.message ? cause.message : null,
      })
    } finally {
      if (started === session) retrying.value = false
    }
  }

  function reset(): void {
    session++
    upload?.abort.abort()
    upload = null
    image.value = null
    imageError.value = null
    draft.value = ``
    reads++
    refreshing.value = false
    target = null
    chat.value = null
    list.value = null
    chatAge.reset()
    listAge.reset()
    error.value = null
    missing.value = null
    sending.value = false
    current.value = null
    sendErrors.value = new Map()
    retryErrors.value = new Map()
    unseen = false
    retrying.value = false
    asked.value = null
  }

  return {
    chat,
    list,
    chatReadAt,
    listReadAt,
    refreshing,
    error,
    missing,
    sending,
    sendError,
    retrying,
    retryError,
    asked,
    image,
    imageError,
    draft,
    attach,
    removeImage,
    isOpen,
    openKey,
    refresh,
    readHistory,
    open,
    send,
    retry,
    reset,
  }
}

export type EngineChatStore = ReturnType<typeof createEngineChatStore>

/** The app's one chat store, over the device's copies. */
export const engineChatStore = createEngineChatStore(engineChatHttp, localReads)
