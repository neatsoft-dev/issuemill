/**
 * A question the owner asks in a chat (docs/engine-runs.md, "Chat questions"): the API records it
 * as a `chat_turns` row, in a new `chats` row or a known one. A read run on the host answers it
 * later and fills the turn's `run_id`; nothing here starts one.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { CHAT_QUESTION_ASKED_EVENT, type ChatContext } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import {
  type GroupScope,
  inScope,
  readRunGroup,
  type RunOwner,
} from "@server/engine-settings/groups.ts"
import { RunStatus } from "./run.ts"
import type { StopActor } from "./stop-request.ts"

/** The audit entity of a chat question: the chat it was asked in. */
export const CHAT_ENTITY = `chat`

/** What a chat question asks: the chat to follow up in or `null` for a new one, and its run. */
export interface ChatQuestion {
  chatId: string | null
  /** The run asked about; `null` for none (a new chat of another context, or a follow-up). */
  runId: string | null
  /**
   * What a new chat knows, already checked against `runId`; `null` for a follow-up that names
   * none. A follow-up's must be its chat's.
   */
  context: ChatContext | null
  /** Checked and trimmed already. */
  text: string
}

/** What a chat question came to: the chat's and the new turn's ids, or why nothing was written. */
export type SendChatOutcome =
  | { outcome: `sent`; chatId: string; turnId: string }
  | { outcome: `run_not_found` | `chat_not_found` | `run_mismatch` | `busy` }

/**
 * Records `question` at `at`. One transaction writes the chat when it is new, the turn, its
 * `chat.question_asked` audit row (the ids, never the text) and a change notice. A new chat's run
 * must be in `runs`, whatever its status, and in `scope` (docs/engine-projects.md, "Groups";
 * `null`, the host's, sees all), else `run_not_found`. A follow-up locks its chat's row first, so
 * two follow-ups at once cannot both find the chat free: the chat must exist, have been started by
 * `actor` (a follow-up resumes the starter's Claude session, which holds their earlier answers;
 * a chat whose starter is deleted takes none), and its run, when it has one, be in `scope`
 * (`chat_not_found`, before any other check, so another's chat or one out of scope tells
 * nothing), a `runId` or `context` given must be the chat's own (`run_mismatch`), and its last turn
 * must be answered, by a run that is not running any more (`busy`). A refusal writes nothing. A
 * retry is caught by the command's idempotency key, not here.
 */
export async function sendChat(
  sql: postgres.Sql,
  question: ChatQuestion,
  actor: StopActor,
  scope: GroupScope | null,
  at: Date,
): Promise<SendChatOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    let chatId = question.chatId
    if (chatId === null) {
      if (question.runId !== null) {
        const [run] = await db<RunOwner[]>`
          SELECT issue, cwd, account FROM runs WHERE id = ${question.runId}`
        if (!run || !inScope(scope, await readRunGroup(db, run))) {
          return { outcome: `run_not_found` }
        }
      }
      chatId = uuidV7()
      await db`INSERT INTO chats (id, run_id, user_id, created_at, context)
        VALUES (${chatId}, ${question.runId}, ${actor.userId}, ${at}, ${question.context})`
    } else {
      const [chat] = await db<
        ({ runId: string | null; userId: number | null; context: ChatContext } & RunOwner)[]
      >`
        SELECT c.run_id AS "runId", c.user_id AS "userId", c.context, r.issue, r.cwd, r.account
          FROM chats c LEFT JOIN runs r ON r.id = c.run_id
         WHERE c.id = ${chatId} FOR UPDATE OF c`
      if (!chat || chat.userId !== actor.userId) return { outcome: `chat_not_found` }
      if (chat.runId !== null && !inScope(scope, await readRunGroup(db, chat))) {
        return { outcome: `chat_not_found` }
      }
      if (
        (question.runId !== null && question.runId !== chat.runId) ||
        (question.context !== null && question.context !== chat.context)
      ) {
        return { outcome: `run_mismatch` }
      }
      const [last] = await db<{ runId: string | null; status: number | null }[]>`
        SELECT t.run_id AS "runId", r.status FROM chat_turns t
        LEFT JOIN runs r ON r.id = t.run_id
        WHERE t.chat_id = ${chatId}
        ORDER BY t.asked_at DESC, t.id DESC LIMIT 1`
      if (last && (last.runId === null || last.status === RunStatus.Running)) {
        return { outcome: `busy` }
      }
    }
    const turnId = uuidV7()
    await db`INSERT INTO chat_turns (id, chat_id, text, user_id, asked_at)
      VALUES (${turnId}, ${chatId}, ${question.text}, ${actor.userId}, ${at})`
    await db`
      INSERT INTO audit_events (
        event_kind, actor_user_id, request_id, entity_type, entity_id, details
      ) VALUES (
        ${CHAT_QUESTION_ASKED_EVENT}, ${actor.userId}, ${actor.requestId}, ${CHAT_ENTITY},
        ${chatId}, ${db.json({ chatId, turnId })}
      )`
    await announceEngineChange(db, question.chatId === null ? 2 : 1)
    return { outcome: `sent`, chatId, turnId }
  }) as SendChatOutcome
}
