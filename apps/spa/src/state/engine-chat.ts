/**
 * Chat (spy4x/ringmaster#513): the owner's questions about a run or about the engine's data, and
 * the read runs' answers. The page reads `GET /api/engine/chats/:id` while one chat is open, and
 * `GET /api/engine/chats` (with `?run=`) while a new chat's page is; it asks through the command
 * `engine.chat.send`. Both reads and the command hold the engine's own gate; nothing here reads
 * anything else.
 *
 * @module
 */
import { signal } from "@preact/signals"
import type { ChatContextName, EngineChat, EngineChatList } from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import { ReadRefused } from "@spy4x/realtime/read-cache"
import { callCommand, type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { apiFetch } from "./api.ts"
import { type EngineReadFailure, failedRead, readFailure, refusedRead } from "./engine-read.ts"
import { READ_KEYS } from "./read-keys.ts"

/** The API path of one chat. */
export const engineChatPath = (id: string): string => `/api/engine/chats/${encodeURIComponent(id)}`

/** The API path of the chats list: those about run `run`, or every chat for `null`. */
export const engineChatsPath = (run: string | null): string =>
  run === null ? `/api/engine/chats` : `/api/engine/chats?run=${encodeURIComponent(run)}`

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
}

/** What the store calls. Injected so tests need no network. */
export interface EngineChatDependencies {
  readChat(id: string): Promise<EngineChatRead>
  readChats(run: string | null): Promise<EngineChatsRead>
  /** The command `engine.chat.send`; a refusal rejects with `RealtimeRequestError`. */
  send(ask: ChatAsk): Promise<{ chatId: string; turnId: string }>
  /** The command `engine.chat.retry`; a refusal rejects with `RealtimeRequestError`. */
  retry(turnId: string): Promise<{ chatId: string; turnId: string }>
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
  const error = signal<string | null>(null)
  const missing = signal<string | null>(null)
  const sending = signal(false)
  const sendError = signal<ChatSendError | null>(null)
  const retrying = signal(false)
  const retryError = signal<ChatSendError | null>(null)
  /** The turn this page just asked, so the screen can move focus to its answer once. */
  const asked = signal<string | null>(null)
  let target: ChatTarget | null = null
  let opened = 0
  const isOpen = () => opened > 0
  let reads = 0

  async function refresh(): Promise<void> {
    const open = target
    if (!isOpen() || open === null) return
    const read = ++reads
    const current = () => read === reads && opened > 0 && target === open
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
          },
        )
        if (!current()) return
        chat.value = answer.value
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
          },
        )
        if (!current()) return
        list.value = answer.value
      }
      error.value = null
      missing.value = null
    } catch (cause) {
      if (!current()) return
      if (cause instanceof ReadRefused && (cause.failure as { missing?: boolean }).missing) {
        chat.value = null
        error.value = null
        missing.value = `chat` in open ? open.chat : null
        return
      }
      const failed = failedRead(cause)
      if (failed.refused) {
        chat.value = null
        list.value = null
      }
      error.value = failed.error
    }
  }

  /** A chat page opened: read now, and on every refresh until the returned close runs. */
  function open(next: ChatTarget): () => void {
    if (target === null || targetKey(target) !== targetKey(next)) {
      // Another page: drop what the last one showed, so it never stands in for this one.
      reads++
      chat.value = null
      list.value = null
      error.value = null
      missing.value = null
      sendError.value = null
      retryError.value = null
      // `asked` stays: a new chat's question opens that chat's page, which focuses its answer.
      target = next
    }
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

  /**
   * Asks `text`: a follow-up in the open chat, or a new chat in the new chat page's context.
   * Refuses a second question while one is on its way. A recorded question reads the open chat
   * again; a refusal keeps the API's words in `sendError`, and no answer at all keeps `null` words.
   */
  async function send(text: string): Promise<ChatSent> {
    const open = target
    if (sending.peek() || open === null) return null
    sending.value = true
    sendError.value = null
    try {
      const run = `chat` in open ? null : askedRun(open)
      const ask: ChatAsk = `chat` in open
        ? { chatId: open.chat, text }
        : run === null
        ? { context: open.context, text }
        : { context: open.context, runId: run, text }
      const sent = await dependencies.send(ask)
      asked.value = sent.turnId
      if (`chat` in open) void refresh()
      return sent
    } catch (cause) {
      sendError.value = {
        message: cause instanceof RealtimeRequestError && cause.message ? cause.message : null,
      }
      return null
    } finally {
      sending.value = false
    }
  }

  /**
   * Asks turn `turnId` again after its run ended without an answer. Refuses a second retry while
   * one is on its way. A recorded retry reads the open chat again and marks the turn as asked, so
   * focus moves to its new answer; a refusal keeps the API's words in `retryError`, and no answer
   * at all keeps `null` words.
   */
  async function retry(turnId: string): Promise<void> {
    const open = target
    if (retrying.peek() || open === null || !(`chat` in open)) return
    retrying.value = true
    retryError.value = null
    try {
      await dependencies.retry(turnId)
      asked.value = turnId
      void refresh()
    } catch (cause) {
      retryError.value = {
        message: cause instanceof RealtimeRequestError && cause.message ? cause.message : null,
      }
    } finally {
      retrying.value = false
    }
  }

  function reset(): void {
    reads++
    target = null
    chat.value = null
    list.value = null
    error.value = null
    missing.value = null
    sending.value = false
    sendError.value = null
    retrying.value = false
    retryError.value = null
    asked.value = null
  }

  return {
    chat,
    list,
    error,
    missing,
    sending,
    sendError,
    retrying,
    retryError,
    asked,
    isOpen,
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
