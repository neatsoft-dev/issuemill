/**
 * What an account's delete for good removes of the person's chat questions (docs/engine-runs.md,
 * "Chat questions").
 *
 * @module
 */
import type postgres from "postgres"
import { CHAT_QUESTION_RETRIED_EVENT } from "@domain/engine"

/**
 * Deletes every question `userId` asked, whoever started the chat, with its image, then each chat
 * of theirs that has no question left. Every run that answered one of the questions, attempts a
 * retry replaced included, stays with its cost and status, but loses its answer and its events, and
 * so do the copies of its words ({@link eraseCopies}). The run a chat is about and other people's
 * questions and answers are not touched. Inside the delete's transaction, before the account goes:
 * the foreign keys then empty the ids this reads.
 */
export async function eraseChatQuestions(
  tx: postgres.TransactionSql,
  userId: number,
): Promise<void> {
  // An attempt's id is the turn's own or its `retry_id`, linked in `run_id` or not yet; one between
  // the first and the last is named only by the audit row of the retry that replaced it.
  const answers = await tx<{ id: string }[]>`
    UPDATE runs SET result = NULL, activity = NULL, stream_state = NULL
    WHERE name = 'chat' AND id IN (
      SELECT unnest(ARRAY[id, run_id, retry_id]) FROM chat_turns WHERE user_id = ${userId}
      UNION
      SELECT (audit_events.details->>'replacedRunId')::uuid
      FROM audit_events
      INNER JOIN chat_turns ON chat_turns.id::text = audit_events.details->>'turnId'
      WHERE audit_events.event_kind = ${CHAT_QUESTION_RETRIED_EVENT}
        AND chat_turns.user_id = ${userId}
    )
    RETURNING id
  `
  const ids = answers.map(({ id }) => id)
  await tx`DELETE FROM run_events WHERE run_id = ANY(${ids}::uuid[])`
  if (ids.length > 0) await eraseCopies(tx, ids)
  const turns = await tx<{ chatId: string }[]>`
    DELETE FROM chat_turns WHERE user_id = ${userId} RETURNING chat_id AS "chatId"
  `
  await tx`
    DELETE FROM chats
    WHERE (user_id = ${userId} OR id = ANY(${turns.map(({ chatId }) => chatId)}::uuid[]))
      AND NOT EXISTS (SELECT 1 FROM chat_turns WHERE chat_turns.chat_id = chats.id)
  `
}

/**
 * Removes what other tables copied of the words of the runs `ids`: stored digests, the asks and
 * `denied` lessons their answers and refused commands left, and the transcript import's rows.
 *
 * A digest's `summary` is a model's sentences over its facts (`engine-report/summary.ts`). Of a
 * run's words it reads only `needsOwner`, `injection` and a lesson's detail, so a summary goes only
 * when one of those facts was one of these runs'. A slow step in a digest names no run, so it stays;
 * new digests list none of a chat run's (`engine-report/read.ts`).
 */
async function eraseCopies(tx: postgres.TransactionSql, ids: string[]): Promise<void> {
  const anyId = ids.join(`|`)
  // Every right side reads the row as it was, so `summary` sees the facts before they are cleared.
  await tx`
    UPDATE digests SET
      text = regexp_replace(text, ${`(run (?:${anyId})) wrote [^\n]*`}, ${`\\1`}, 'g'),
      summary = CASE WHEN EXISTS (
          SELECT 1 FROM jsonb_array_elements(facts->'runs') r
          WHERE r->>'id' = ANY(${ids}::text[])
            AND COALESCE(r->'answer'->>'needsOwner', r->'answer'->>'injection') IS NOT NULL
        ) OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(facts->'lessons') l
          WHERE l->>'runId' = ANY(${ids}::text[])
        ) THEN NULL ELSE summary END,
      facts = facts || jsonb_build_object(
        'runs', (
          SELECT COALESCE(jsonb_agg(
            CASE WHEN r->>'id' = ANY(${ids}::text[])
              THEN r || '{"activity": null, "answer": null}' ELSE r END ORDER BY n), '[]')
          FROM jsonb_array_elements(facts->'runs') WITH ORDINALITY AS runs (r, n)
        ),
        'notes', COALESCE(facts->'notes', '{}') - ${ids}::text[],
        'lessons', (
          SELECT COALESCE(jsonb_agg(
            CASE WHEN l->>'runId' = ANY(${ids}::text[])
              THEN l || '{"detail": ""}' ELSE l END ORDER BY n), '[]')
          FROM jsonb_array_elements(facts->'lessons') WITH ORDINALITY AS lessons (l, n)
        )
      )
    WHERE facts::text ~ ${anyId}
  `
  await tx`
    UPDATE asks SET question = 'Removed with the account that asked.', options = '[]',
      context = '', closed_at = COALESCE(closed_at, now())
    WHERE source = ANY(${ids.map((id) => `run:${id}`)})
  `
  await tx`DELETE FROM lessons WHERE run_id = ANY(${ids}::uuid[])`
  // A run's session has the run's id; its subagents' sessions name it as their transcript.
  const sessions = () =>
    tx`SELECT id FROM engine_sessions WHERE transcript_session = ANY(${ids}::text[])`
  await tx`UPDATE engine_messages SET text = NULL WHERE session_id IN (${sessions()})`
  await tx`
    UPDATE engine_tool_calls SET input = '{}', output = NULL WHERE session_id IN (${sessions()})
  `
  await tx`
    UPDATE engine_sessions SET title = NULL, description = NULL
    WHERE transcript_session = ANY(${ids}::text[])
  `
}
