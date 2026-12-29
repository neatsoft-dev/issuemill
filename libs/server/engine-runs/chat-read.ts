/**
 * The owner's chats read back (docs/engine-runs.md, "Chat questions"): one chat with its turns and
 * each turn's answering run, and the list of chats. Only `chats`, `chat_turns`, `chat_images`
 * (ids only, never the bytes), `runs`, `run_events` and `queue_items` are read, each read in one
 * read-only snapshot.
 *
 * @module
 */
import type postgres from "postgres"
import {
  CHAT_FIRST_QUESTION_MAX,
  CHAT_TOOLS_MAX,
  CHAT_TURNS_MAX,
  type ChatAnswer,
  type ChatContext,
  chatContextName,
  type ChatListRow,
  CHATS_MAX,
  type ChatTool,
  type EngineChat,
  type EngineChatList,
} from "@domain/engine"
import { isoTime } from "@server/engine-overview/days.ts"
import { MAX_TEXT, parseReport } from "@server/engine-run/+lib.ts"
import type { GroupScope, RunOwner } from "@server/engine-settings/+lib.ts"
import { RunEventKind, RunStatus, STATUS_NAMES } from "./run.ts"
import { readRunTextScope, type RunTextOwner } from "./run-text.ts"

const numberOrNull = (value: number | string | null) => value === null ? null : Number(value)

/**
 * Chat `id` as of `now`, or `null` when there is no such chat: the run it asks about, and its
 * newest {@link CHAT_TURNS_MAX} turns oldest first, each with its answering run's status, times,
 * cost, `summary` as the answer, newest error and newest {@link CHAT_TOOLS_MAX} tool calls, and
 * `unavailable` when the run failed with no `start` event (it never launched). A retried turn has
 * no answer until its new run is linked. A turn names the image attached to it (`image: { id }`)
 * only to the person who uploaded it, `null` for others and for none. `id` must be a UUID: the
 * route checks it first. Texts are cut to {@link MAX_TEXT} in the query. Also `null` when person
 * `viewerId` may not see the chat: one about no run shows to its starter only, one about a run to
 * those who may read the run's text ({@link readRunTextScope}).
 */
export async function readChat(
  sql: postgres.Sql,
  id: string,
  now: Date,
  viewerId: number,
  scope: GroupScope,
): Promise<EngineChat | null> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const [chat] = await db<
      ({
        id: string
        createdAt: Date
        runId: string | null
        userId: number | null
        context: ChatContext
        name: string | null
        title: string | null
        status: RunStatus | null
      } & RunOwner)[]
    >`
      SELECT c.id, c.created_at AS "createdAt", c.run_id AS "runId", c.user_id AS "userId",
        c.context, r.name, r.issue, r.cwd, r.account, r.status,
        left(q.title, ${MAX_TEXT}) AS title
      FROM chats c LEFT JOIN runs r ON r.id = c.run_id LEFT JOIN queue_items q ON q.issue = r.issue
      WHERE c.id = ${id}`
    if (!chat) return null
    const seen = chat.runId === null
      ? chat.userId === viewerId
      : (await readRunTextScope(db, scope, viewerId))({ ...chat, id: chat.runId, name: chat.name! })
    if (!seen) return null
    const turns = await db<
      {
        id: string
        text: string
        askedAt: Date
        runId: string | null
        status: RunStatus | null
        startedAt: Date | null
        endedAt: Date | null
        costMicros: string | number | null
        resultJson: string | null
        launched: boolean
        imageId: string | null
      }[]
    >`
      SELECT * FROM (
        SELECT t.id, t.text, t.asked_at AS "askedAt", t.run_id AS "runId", r.status,
          (SELECT i.id FROM chat_images i
            WHERE i.turn_id = t.id AND i.user_id = ${viewerId}) AS "imageId",
          r.started_at AS "startedAt", r.ended_at AS "endedAt", r.cost_micros AS "costMicros",
          r.result::text AS "resultJson",
          EXISTS (SELECT 1 FROM run_events e
                   WHERE e.run_id = r.id AND e.kind = ${RunEventKind.Start}) AS launched
        FROM chat_turns t LEFT JOIN runs r ON r.id = t.run_id
        WHERE t.chat_id = ${id}
        ORDER BY t.asked_at DESC, t.id DESC LIMIT ${CHAT_TURNS_MAX}
      ) newest ORDER BY "askedAt", id`
    const runIds = turns.flatMap((turn) => turn.runId === null ? [] : [turn.runId])
    const events = runIds.length === 0 ? [] : await db<
      { runId: string; kind: RunEventKind; at: Date; detail: string }[]
    >`
      SELECT "runId", kind, at, detail FROM (
        SELECT run_id AS "runId", kind, at, id, left(detail, ${MAX_TEXT}) AS detail,
          row_number() OVER (PARTITION BY run_id, kind ORDER BY id DESC) AS n
        FROM run_events
        WHERE run_id = ANY(${runIds}::uuid[])
          AND kind IN (${RunEventKind.Error}, ${RunEventKind.Tool})
      ) newest
      WHERE (kind = ${RunEventKind.Tool} AND n <= ${CHAT_TOOLS_MAX})
        OR (kind = ${RunEventKind.Error} AND n = 1)
      ORDER BY id`
    const errors = new Map<string, string>()
    const tools = new Map<string, ChatTool[]>()
    for (const event of events) {
      if (event.kind === RunEventKind.Error) errors.set(event.runId, event.detail)
      else {
        const list = tools.get(event.runId) ?? []
        list.push({ at: event.at.toISOString(), detail: event.detail })
        tools.set(event.runId, list)
      }
    }
    return {
      now: now.toISOString(),
      id: chat.id,
      createdAt: chat.createdAt.toISOString(),
      context: chatContextName(chat.context),
      about: chat.runId === null || chat.status === null ? null : {
        id: chat.runId,
        name: chat.name!,
        issue: chat.issue,
        title: chat.title,
        status: STATUS_NAMES[chat.status],
      },
      turns: turns.map((turn) => ({
        id: turn.id,
        text: turn.text,
        askedAt: turn.askedAt.toISOString(),
        image: turn.imageId === null ? null : { id: turn.imageId },
        answer: turn.runId === null || turn.status === null ? null : {
          runId: turn.runId,
          status: STATUS_NAMES[turn.status],
          startedAt: turn.startedAt!.toISOString(),
          endedAt: isoTime(turn.endedAt),
          costMicros: numberOrNull(turn.costMicros),
          text: parseReport(turn.resultJson)?.summary ?? null,
          error: errors.get(turn.runId) ?? null,
          tools: tools.get(turn.runId) ?? [],
          unavailable: turn.status === RunStatus.Failed && !turn.launched,
        } satisfies ChatAnswer,
      })),
    }
  }) as EngineChat | null
}

/**
 * The {@link CHATS_MAX} chats asked in last as of `now`, those about run `runId` only when it is
 * not `null`: each with its first question cut to {@link CHAT_FIRST_QUESTION_MAX} characters, its
 * last question's time, its number of turns and the sum of its answering runs' costs. A turn
 * counts the run linked to it now, so a run a retry replaced no longer counts here (Spend still
 * counts it once). Only the chats person `viewerId` may see ({@link readChat}): who may read a run
 * is known in code only, so the runs with chats are read first, one row each, and the list keeps
 * the chats of those the person may read.
 */
export async function readChats(
  sql: postgres.Sql,
  runId: string | null,
  now: Date,
  viewerId: number,
  scope: GroupScope,
): Promise<EngineChatList> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const sees = await readRunTextScope(db, scope, viewerId)
    const runs = await db<RunTextOwner[]>`
      SELECT r.id, r.name, r.issue, r.cwd, r.account FROM runs r
       WHERE r.id IN (SELECT run_id FROM chats) ${runId === null ? db`` : db`AND r.id = ${runId}`}`
    const seen = runs.filter(sees).map((run) => run.id)
    const rows = await db<
      {
        id: string
        runId: string | null
        context: ChatContext
        createdAt: Date
        firstQuestion: string | null
        lastAskedAt: Date | null
        turns: number
        costMicros: string | number | null
      }[]
    >`
      SELECT c.id, c.run_id AS "runId", c.context, c.created_at AS "createdAt",
        left(f.text, ${CHAT_FIRST_QUESTION_MAX}) AS "firstQuestion", s.last AS "lastAskedAt",
        s.turns, s.cost AS "costMicros"
      FROM chats c
      CROSS JOIN LATERAL (
        SELECT max(t.asked_at) AS last, count(*)::int4 AS turns, sum(r.cost_micros) AS cost
        FROM chat_turns t LEFT JOIN runs r ON r.id = t.run_id WHERE t.chat_id = c.id
      ) s
      LEFT JOIN LATERAL (
        SELECT text FROM chat_turns WHERE chat_id = c.id ORDER BY asked_at, id LIMIT 1
      ) f ON true
      WHERE (c.run_id = ANY(${seen}::uuid[]) OR (c.run_id IS NULL AND c.user_id = ${viewerId}))
        ${runId === null ? db`` : db`AND c.run_id = ${runId}`}
      ORDER BY coalesce(s.last, c.created_at) DESC, c.id DESC LIMIT ${CHATS_MAX + 1}`
    return {
      now: now.toISOString(),
      hasMore: rows.length > CHATS_MAX,
      chats: rows.slice(0, CHATS_MAX).map((row): ChatListRow => ({
        id: row.id,
        runId: row.runId,
        context: chatContextName(row.context),
        createdAt: row.createdAt.toISOString(),
        firstQuestion: row.firstQuestion ?? ``,
        lastAskedAt: (row.lastAskedAt ?? row.createdAt).toISOString(),
        turns: row.turns,
        costMicros: numberOrNull(row.costMicros),
      })),
    }
  }) as EngineChatList
}
