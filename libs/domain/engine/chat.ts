import { type } from "arktype"
import { storable } from "./pause.ts"

/** The longest chat question, counted after the trim. */
export const CHAT_TEXT_MAX = 4000

/**
 * The payload of `engine.chat.send` (docs/engine-runs.md, "Chat questions"): the owner's question,
 * trimmed to 1 to {@link CHAT_TEXT_MAX} characters, beside an optional `chatId` (a follow-up) and
 * `runId` (the run asked about), which the handler reads. Any other key is refused.
 */
export const ChatSendBody = type({
  "+": `reject`,
  "chatId?": `unknown`,
  "runId?": `unknown`,
  text: type(`string.trim`)
    .to(type(`string`).atLeastLength(1).atMostLength(CHAT_TEXT_MAX).narrow(storable)),
})

/**
 * Why a chat question was refused: a body that is no {@link ChatSendBody} or a run other than the
 * chat's, an unknown chat, or a chat whose last question is not answered yet.
 */
export type ChatErrorCode = `CHAT_INVALID` | `CHAT_NOT_FOUND` | `CHAT_BUSY`

/** The audit kind of a chat question; its details hold the chat's and the turn's ids. */
export const CHAT_QUESTION_ASKED_EVENT = `chat.question_asked`
