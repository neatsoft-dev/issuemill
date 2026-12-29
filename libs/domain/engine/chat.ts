import { type } from "arktype"
import { storable } from "./pause.ts"

/** The longest chat question, counted after the trim. */
export const CHAT_TEXT_MAX = 4000

/** What a chat knows (docs/engine-runs.md, "Chat questions"); stored as the number. */
export enum ChatContext {
  /** No engine data and no tools: the question only. */
  None = 1,
  /** The asker's newest runs. */
  Recent = 2,
  /** One run's row, answer and events. */
  Run = 3,
}

/** The wire names of {@link ChatContext}, as `engine.chat.send` takes them. */
export const CHAT_CONTEXTS = {
  none: ChatContext.None,
  recent: ChatContext.Recent,
  run: ChatContext.Run,
} as const

/** A wire name of {@link ChatContext}: `none`, `recent` or `run`. */
export type ChatContextName = keyof typeof CHAT_CONTEXTS

/** The wire name of `context`, as the reads answer it. */
export const chatContextName = (context: ChatContext) => ChatContext[context].toLowerCase()

/**
 * The payload of `engine.chat.send` (docs/engine-runs.md, "Chat questions"): the owner's question,
 * trimmed to 1 to {@link CHAT_TEXT_MAX} characters, beside an optional `chatId` (a follow-up),
 * `runId` (the run asked about) and `imageId` (an uploaded image to attach), which the handler
 * reads, and `context` (`none`, `recent` or `run`). Any other key is refused.
 */
export const ChatSendBody = type({
  "+": `reject`,
  "chatId?": `unknown`,
  "runId?": `unknown`,
  "imageId?": `unknown`,
  "context?": `"none" | "recent" | "run"`,
  text: type(`string.trim`)
    .to(type(`string`).atLeastLength(1).atMostLength(CHAT_TEXT_MAX).narrow(storable)),
})

/**
 * The payload of `engine.chat.retry` (docs/engine-runs.md, "Chat questions"): the turn whose
 * answering run ended without an answer, which the handler reads. Any other key is refused.
 */
export const ChatRetryBody = type({ "+": `reject`, turnId: `unknown` })

/**
 * Why a chat question was refused: a body that is no {@link ChatSendBody} or a run other than the
 * chat's, an unknown chat, or a chat whose last question is not answered yet. A retry's `CHAT_INVALID`
 * is a turn that is not its chat's last or was answered `done`; its `CHAT_BUSY`, a turn with no
 * ended run to replace. `CHAT_IMAGE_NOT_FOUND` (see {@link ChatImageErrorCode}) refuses a question
 * whose image is not the asker's own, unattached and unexpired.
 */
export type ChatErrorCode =
  | `CHAT_INVALID`
  | `CHAT_NOT_FOUND`
  | `CHAT_BUSY`
  | `CHAT_IMAGE_NOT_FOUND`

/** The image types a chat question accepts. */
export const CHAT_IMAGE_TYPES: readonly string[] = [`image/png`, `image/jpeg`, `image/webp`]

/** The largest image upload, in bytes. */
export const CHAT_IMAGE_MAX_BYTES = 10 * 1024 * 1024

/** The most pixels (width times height) an upload may have; more is refused before decoding. */
export const CHAT_IMAGE_MAX_PIXELS = 40_000_000

/** The stored width: Claude's recommended long edge. A smaller image is never enlarged. */
export const CHAT_IMAGE_WIDTH = 1568

/** The most images one person may have uploaded and not yet attached to a question. */
export const CHAT_IMAGE_PENDING_MAX = 5

/** An image no question has attached is deleted after this many minutes. */
export const CHAT_IMAGE_EXPIRY_MINUTES = 60

/** A stored chat image: always a WebP, no wider than {@link CHAT_IMAGE_WIDTH}. */
export interface ChatImage {
  contentType: string
  width: number
  height: number
  bytes: Uint8Array
}

/** Why an image upload or read was refused. */
export type ChatImageErrorCode =
  | `CHAT_IMAGE_TYPE`
  | `CHAT_IMAGE_TOO_LARGE`
  | `CHAT_IMAGE_CONTENT`
  | `CHAT_IMAGE_UNREADABLE`
  | `CHAT_IMAGE_PIXELS`
  | `CHAT_IMAGE_PENDING`
  | `CHAT_IMAGE_NOT_FOUND`

/** The English sentence of each {@link ChatImageErrorCode}, the one the API sends as `message`. */
export const CHAT_IMAGE_MESSAGES: Record<ChatImageErrorCode, string> = {
  CHAT_IMAGE_TYPE: `Attach a PNG, JPEG or WebP image.`,
  CHAT_IMAGE_TOO_LARGE: `An image can be up to 10 MB.`,
  CHAT_IMAGE_CONTENT: `This file is not the image its type says.`,
  CHAT_IMAGE_UNREADABLE: `This image can't be read. Attach a PNG, JPEG or WebP image.`,
  CHAT_IMAGE_PIXELS: `The image has more than 40 million pixels. Attach a smaller one.`,
  CHAT_IMAGE_PENDING:
    `You have 5 images waiting for a question. Ask one, or wait an hour, and try again.`,
  CHAT_IMAGE_NOT_FOUND: `There's no such image.`,
}

/** The audit kind of a chat question; its details hold the chat's and the turn's ids. */
export const CHAT_QUESTION_ASKED_EVENT = `chat.question_asked`

/** The audit kind of a chat retry; its details hold the chat's, turn's and replaced run's ids. */
export const CHAT_QUESTION_RETRIED_EVENT = `chat.question_retried`

/** A chat answers at most this many of its newest turns. */
export const CHAT_TURNS_MAX = 200

/** An answer lists at most this many of its run's newest tool calls. */
export const CHAT_TOOLS_MAX = 50

/** The chats list holds at most this many chats, those asked in last. */
export const CHATS_MAX = 50

/** A chat's first question is cut to this many characters in the list. */
export const CHAT_FIRST_QUESTION_MAX = 200

/** The run a chat asks about, as `GET /api/engine/chats/:id` names it. */
export interface ChatAbout {
  id: string
  name: string
  issue: string | null
  /** The queue item's title of the run's issue. */
  title: string | null
  /** The status's lowercase name, as the CLI prints it. */
  status: string
}

/** One tool call of an answering run: the tool's name and description. Times are ISO. */
export interface ChatTool {
  at: string
  detail: string
}

/** The read run that answers a turn. Times are ISO. */
export interface ChatAnswer {
  runId: string
  /** The status's lowercase name: `running` while it works. */
  status: string
  startedAt: string
  endedAt: string | null
  /** Micros, millionths of a dollar; `null` while the run has none. */
  costMicros: number | null
  /** The answer: the run's `summary`; `null` while it runs or when it gave none. */
  text: string | null
  /** The detail of the run's newest error event; `null` when it has none. */
  error: string | null
  /** The newest {@link CHAT_TOOLS_MAX} tool calls, oldest first. */
  tools: ChatTool[]
  /**
   * The run failed before it launched (no sign-in, no account free, a limit): it has no `start`
   * event, and `error` says why. A run that launched and then failed is not unavailable.
   */
  unavailable: boolean
}

/** One question of a chat and its answer, `null` until a run answers it. */
export interface ChatTurn {
  id: string
  text: string
  askedAt: string
  /**
   * The image the question carries, named by its id to the person who uploaded it only; `null`
   * for others and for none.
   */
  image: { id: string } | null
  answer: ChatAnswer | null
}

/** One chat, as `GET /api/engine/chats/:id` answers it. Times are ISO. */
export interface EngineChat {
  /** The moment the chat was read. */
  now: string
  id: string
  createdAt: string
  /** What the chat knows: `none`, `recent` or `run`. */
  context: string
  /** The run the chat asks about; `null` unless its context is `run`. */
  about: ChatAbout | null
  /** The newest {@link CHAT_TURNS_MAX} turns, oldest first. */
  turns: ChatTurn[]
}

/** One row of the chats list. Times are ISO. */
export interface ChatListRow {
  id: string
  /** The run the chat asks about; `null` for none. */
  runId: string | null
  createdAt: string
  /** What the chat knows: `none`, `recent` or `run`. */
  context: string
  /** Cut to {@link CHAT_FIRST_QUESTION_MAX} characters. */
  firstQuestion: string
  lastAskedAt: string
  /** How many questions the chat holds. */
  turns: number
  /** The sum of the answering runs' costs; `null` when none has a cost. */
  costMicros: number | null
}

/** The chats list, as `GET /api/engine/chats` answers it: those asked in last first. */
export interface EngineChatList {
  /** The moment the list was read. */
  now: string
  chats: ChatListRow[]
  /** Another visible chat matches the same run filter. */
  hasMore: boolean
}

/** The chats list's query: the run asked about, a UUID of any version. Any other key is refused. */
export const ChatsQuery = type({ "+": `reject`, "run?": `string.uuid` })
