/**
 * A run's own push (docs/engine-runs.md, `agent-run push`): the command records it as a
 * `run_events` row, and the run's supervisor on the host sends it through `sendPush`
 * (`@server/engine-pushes/send.ts`), the engine's one way to push. The command reaches only
 * Postgres, so the run never reads the account tokens file, and the push keeps the engine's daily
 * cap, guard and secret scan.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type Push, PushKind } from "@server/engine-pushes/push.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
import { RunEventKind, RunStatus } from "./run.ts"
import { addEvent } from "./store.ts"

/** A `PushRequest` event's detail, as {@link askPush} writes it. */
export const StoredPush = type({
  kind: `${PushKind.Urgent} | ${PushKind.Good} | ${PushKind.Notice}`,
  title: `string`,
  body: `string`,
})

/**
 * Records `push` for run `id` to send, in one transaction that locks the run's row. Answers false,
 * writing nothing, when `id` names no running run: a run that ended has no supervisor to send it.
 */
export async function askPush(
  sql: postgres.Sql,
  id: string,
  push: Push,
  at: Date,
): Promise<boolean> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    const [run] = await db<
      { status: number }[]
    >`SELECT status FROM runs WHERE id = ${id} FOR UPDATE`
    if (run?.status !== RunStatus.Running) return false
    const detail = JSON.stringify({ kind: push.kind, title: push.title, body: push.body })
    await db`INSERT INTO run_events (id, run_id, at, kind, detail)
      VALUES (${uuidV7()}, ${id}, ${at}, ${RunEventKind.PushRequest}, ${detail})`
    return true
  }) as boolean
}

/** `text` parsed as JSON, or null when it is none. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** What sending a run's pushes needs from the supervisor. */
export interface SendPushesDeps {
  sql: postgres.Sql
  push: Pusher
  now(): Date
}

/**
 * One look for run `id`'s pushes not handled yet, oldest first: a `PushRequest` with no `PushSent`
 * naming it. Each goes through `push` about run `id`, then a `PushSent` event records its request's
 * id and what came of it, so a push the cap held or the guard refused is not tried again. The
 * send comes first: a failed record sends it twice on the next tick, where the other order could
 * lose it. One query when there is nothing to send.
 */
export async function sendRunPushes(deps: SendPushesDeps, id: string): Promise<void> {
  const rows = await deps.sql<{ id: string; detail: string }[]>`
    SELECT r.id, r.detail FROM run_events r
    WHERE r.run_id = ${id} AND r.kind = ${RunEventKind.PushRequest}
      AND NOT EXISTS (
        SELECT 1 FROM run_events s WHERE s.run_id = ${id} AND s.kind = ${RunEventKind.PushSent}
          AND split_part(s.detail, ' ', 1) = r.id::text)
    ORDER BY r.id`
  for (const row of rows) {
    const push = StoredPush(parseJson(row.detail))
    const outcome = push instanceof type.errors
      ? { detail: `unreadable request` }
      : await deps.push(push, id)
    await addEvent(deps.sql, id, RunEventKind.PushSent, `${row.id} ${outcome.detail}`, deps.now())
  }
}
