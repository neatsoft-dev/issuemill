/**
 * A question the owner asks in a chat (docs/engine-runs.md, "Chat questions"): the API records it
 * as a `chat_turns` row, in a new `chats` row or a known one. A read run on the host answers it
 * later and fills the turn's `run_id`; nothing here starts one.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  CHAT_IMAGE_EXPIRY_MINUTES,
  CHAT_QUESTION_ASKED_EVENT,
  CHAT_QUESTION_RETRIED_EVENT,
  type ChatContext,
} from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import type { GroupScope } from "@server/engine-settings/groups.ts"
import { RunStatus } from "./run.ts"
import { readRunTextScope, type RunTextOwner } from "./run-text.ts"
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
  /**
   * The uploaded image to attach to the new turn; `null` for none, and empty for a value that is
   * no UUID, which names no image.
   */
  imageId: string | null
  /** Checked and trimmed already. */
  text: string
}

/** What a chat question came to: the chat's and the new turn's ids, or why nothing was written. */
export type SendChatOutcome =
  | { outcome: `sent`; chatId: string; turnId: string }
  | { outcome: `run_not_found` | `chat_not_found` | `run_mismatch` | `busy` | `image_not_found` }

/**
 * Records `question` at `at`. One transaction writes the chat when it is new, the turn, its
 * `chat.question_asked` audit row (the ids, never the text) and a change notice. A new chat's run
 * must be in `runs`, whatever its status, and `actor`, who sees `scope`, may read its text
 * ({@link readRunTextScope}; `null`, the host's, reads all), else `run_not_found`. A follow-up
 * locks its chat's row first, so two follow-ups at once cannot both find the chat free: the chat
 * must exist, have been started by `actor` (a follow-up resumes the starter's Claude session, which
 * holds their earlier answers; a chat whose starter is deleted takes none), and be about no run or
 * one whose text `actor` may read (`chat_not_found`, before any other check, so another's chat or
 * one out of scope tells nothing), a `runId` or `context` given must be the chat's own (`run_mismatch`), and its last turn
 * must be answered, by a run that is not running any more (`busy`). An image the question names
 * is locked after those checks and before any write: it must be `actor`'s own, attached to no
 * turn and kept no more than {@link CHAT_IMAGE_EXPIRY_MINUTES} before `at`, else `image_not_found`,
 * so two questions at once cannot both take it. An empty id is no such image, refused at the same
 * place. The image is attached to the new turn and its id joins the audit row's details. A refusal
 * writes nothing. A retry is caught by the command's idempotency key, not here.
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
        const [run] = await db<RunTextOwner[]>`
          SELECT id, name, issue, cwd, account FROM runs WHERE id = ${question.runId}`
        if (!run || !(await readRunTextScope(db, scope, actor.userId))(run)) {
          return { outcome: `run_not_found` }
        }
      }
    } else {
      const [chat] = await db<
        ({ runId: string | null; userId: number | null; context: ChatContext } & RunTextOwner)[]
      >`
        SELECT c.run_id AS "runId", c.user_id AS "userId", c.context, r.id, r.name, r.issue, r.cwd,
          r.account
          FROM chats c LEFT JOIN runs r ON r.id = c.run_id
         WHERE c.id = ${chatId} FOR UPDATE OF c`
      if (!chat || chat.userId !== actor.userId) return { outcome: `chat_not_found` }
      if (chat.runId !== null && !(await readRunTextScope(db, scope, actor.userId))(chat)) {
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
    if (question.imageId !== null) {
      // Postgres throws on an empty string cast to uuid, so it is never asked.
      const [image] = question.imageId === `` ? [] : await db`
        SELECT 1 FROM chat_images
         WHERE id = ${question.imageId} AND user_id = ${actor.userId} AND turn_id IS NULL
           AND created_at >= ${at}::timestamptz
             - make_interval(mins => ${CHAT_IMAGE_EXPIRY_MINUTES})
           FOR UPDATE`
      if (!image) return { outcome: `image_not_found` }
    }
    if (chatId === null) {
      chatId = uuidV7()
      await db`INSERT INTO chats (id, run_id, user_id, created_at, context)
        VALUES (${chatId}, ${question.runId}, ${actor.userId}, ${at}, ${question.context})`
    }
    const turnId = uuidV7()
    await db`INSERT INTO chat_turns (id, chat_id, text, user_id, asked_at)
      VALUES (${turnId}, ${chatId}, ${question.text}, ${actor.userId}, ${at})`
    const details: Record<string, string> = { chatId, turnId }
    if (question.imageId !== null) {
      await db`UPDATE chat_images SET turn_id = ${turnId} WHERE id = ${question.imageId}`
      details.imageId = question.imageId
    }
    await db`
      INSERT INTO audit_events (
        event_kind, actor_user_id, request_id, entity_type, entity_id, details
      ) VALUES (
        ${CHAT_QUESTION_ASKED_EVENT}, ${actor.userId}, ${actor.requestId}, ${CHAT_ENTITY},
        ${chatId}, ${db.json(details)}
      )`
    await announceEngineChange(db, question.chatId === null ? 2 : 1)
    return { outcome: `sent`, chatId, turnId }
  }) as SendChatOutcome
}

/** What a chat retry came to: the chat's and the turn's ids, or why nothing was written. */
export type RetryChatOutcome =
  | { outcome: `retried`; chatId: string; turnId: string }
  | { outcome: `chat_not_found` | `invalid` | `busy` }

/**
 * Has the chat starter answer turn `turnId` again, in a new run. One transaction locks the
 * turn's chat row, as a follow-up does, and checks the turn like {@link sendChat} checks a chat:
 * it must exist, its chat be `actor`'s and about no run or one whose text they may read
 * (`chat_not_found`). It must be its chat's last turn, answered by a run that did not end `done`
 * (`invalid`); a turn with no run linked yet, or whose run still runs, is `busy`. It then clears the turn's `run_id` and sets a
 * new `retry_id`, only where `run_id` is still the ended run read under the lock, and writes a
 * `chat.question_retried` audit row (the ids and the replaced run's, never the text) and a change
 * notice. The replaced run stays in `runs`. A second retry finds no run linked: `busy`, writes
 * nothing, so a retry is charged once.
 */
export async function retryChat(
  sql: postgres.Sql,
  turnId: string,
  actor: StopActor,
  scope: GroupScope | null,
): Promise<RetryChatOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    const [chat] = await db<
      ({ chatId: string; userId: number | null; chatRunId: string | null } & RunTextOwner)[]
    >`
      SELECT c.id AS "chatId", c.user_id AS "userId", c.run_id AS "chatRunId", r.id, r.name,
        r.issue, r.cwd, r.account
        FROM chat_turns t JOIN chats c ON c.id = t.chat_id LEFT JOIN runs r ON r.id = c.run_id
       WHERE t.id = ${turnId} FOR UPDATE OF c`
    if (!chat || chat.userId !== actor.userId) return { outcome: `chat_not_found` }
    if (chat.chatRunId !== null && !(await readRunTextScope(db, scope, actor.userId))(chat)) {
      return { outcome: `chat_not_found` }
    }
    const [last] = await db<{ id: string; runId: string | null; status: number | null }[]>`
      SELECT t.id, t.run_id AS "runId", r.status FROM chat_turns t
      LEFT JOIN runs r ON r.id = t.run_id
      WHERE t.chat_id = ${chat.chatId}
      ORDER BY t.asked_at DESC, t.id DESC LIMIT 1`
    if (last.id !== turnId) return { outcome: `invalid` }
    if (last.runId === null || last.status === RunStatus.Running) return { outcome: `busy` }
    if (last.status === RunStatus.Done) return { outcome: `invalid` }
    const retried = await db`
      UPDATE chat_turns SET run_id = NULL, retry_id = ${uuidV7()}
       WHERE id = ${turnId} AND run_id = ${last.runId}`
    if (retried.count !== 1) return { outcome: `busy` }
    await db`
      INSERT INTO audit_events (
        event_kind, actor_user_id, request_id, entity_type, entity_id, details
      ) VALUES (
        ${CHAT_QUESTION_RETRIED_EVENT}, ${actor.userId}, ${actor.requestId}, ${CHAT_ENTITY},
        ${chat.chatId}, ${db.json({ chatId: chat.chatId, turnId, replacedRunId: last.runId })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `retried`, chatId: chat.chatId, turnId }
  }) as RetryChatOutcome
}
