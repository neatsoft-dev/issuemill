/**
 * A stop asked of a run (docs/engine-runs.md): recorded as a `run_events` row, which the run's
 * supervisor on the host acts on. The API runs in a container that can reach neither systemd nor
 * the runs folder, so it only records; the CLI's `stop` records the same way. Only the new engine's
 * `runs` and `run_events` are read or written, never the mirror's `engine_*` tables.
 *
 * @module
 */
import type postgres from "postgres"
import { RUN_STOP_ASKED_EVENT, type RunStop } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import {
  type GroupScope,
  inScope,
  readRunGroup,
  type RunOwner,
} from "@server/engine-settings/groups.ts"
import { GRACEFUL_STOP_SEC, RunEventKind, RunStatus } from "./run.ts"
import { addEvent } from "./store.ts"

/** Who asks from the API: the signed-in operator and the request, for the audit row. */
export interface StopActor {
  userId: number
  requestId: string | null
}

/** What an ask from the API came to: the stop now pending, or why nothing was written. */
export type AskStopOutcome =
  | { outcome: `asked`; stop: RunStop }
  | { outcome: `not_found` | `ended` }

/** The audit row's `entity_type`; `entity_id` is the run's id. */
export const RUN_ENTITY = `run`

/**
 * The stop pending on run `id`: a stop now when one was asked, else the latest graceful stop and its
 * deadline, else null. Works with the API's camelCase client and the engine's plain one alike.
 */
export async function readRunStop(
  sql: postgres.Sql | postgres.TransactionSql,
  id: string,
): Promise<RunStop | null> {
  const rows = await sql<{ kind: number; at: Date }[]>`
    SELECT DISTINCT ON (kind) kind, at FROM run_events
    WHERE run_id = ${id} AND kind IN (${RunEventKind.StopRequest}, ${RunEventKind.StopNowRequest})
    ORDER BY kind, id DESC`
  const now = rows.find((row) => row.kind === RunEventKind.StopNowRequest)
  if (now) return { askedAt: now.at.toISOString(), deadline: null, now: true }
  const graceful = rows.find((row) => row.kind === RunEventKind.StopRequest)
  if (!graceful) return null
  const deadline = new Date(graceful.at.getTime() + GRACEFUL_STOP_SEC * 1000)
  return { askedAt: graceful.at.toISOString(), deadline: deadline.toISOString(), now: false }
}

/**
 * Records a stop of run `id` unless one that covers it is pending: a graceful stop is covered by
 * any stop asked before, a stop now only by an earlier stop now. Answers the stop pending after
 * the call and whether this call wrote its event.
 */
export async function recordStop(
  sql: postgres.Sql,
  id: string,
  now: boolean,
  detail: string,
  at: Date,
): Promise<{ stop: RunStop; added: boolean }> {
  const pending = await readRunStop(sql, id)
  if (pending && (pending.now || !now)) return { stop: pending, added: false }
  const kind = now ? RunEventKind.StopNowRequest : RunEventKind.StopRequest
  await addEvent(sql, id, kind, detail, at)
  return { stop: (await readRunStop(sql, id))!, added: true }
}

/**
 * Asks run `id` of the new engine to stop, gracefully or now, for the operator. One transaction
 * locks the run's row, so two asks at once write once, and writes the event, its `run.stop_asked`
 * audit row and a change notice that refreshes open dashboards. An id the `runs` table lacks (the
 * mirror's runs among them) or a run of a group outside `scope` (docs/engine-projects.md,
 * "Groups"; `null`, the host's, sees all) is `not_found`, whatever its status, and a run that is
 * not running is `ended`; neither, nor an ask a pending stop covers already, writes anything.
 */
export async function askStop(
  sql: postgres.Sql,
  id: string,
  now: boolean,
  actor: StopActor,
  scope: GroupScope | null,
  at: Date,
): Promise<AskStopOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    const [run] = await db<
      (RunOwner & { status: number })[]
    >`SELECT status, issue, cwd, account FROM runs WHERE id = ${id} FOR UPDATE`
    if (!run || !inScope(scope, await readRunGroup(db, run))) return { outcome: `not_found` }
    if (run.status !== RunStatus.Running) return { outcome: `ended` }
    const how = now ? `stop now` : `graceful stop`
    const { stop, added } = await recordStop(db, id, now, `api ${how} by user ${actor.userId}`, at)
    if (added) {
      await db`
        INSERT INTO audit_events (
          event_kind, actor_user_id, request_id, entity_type, entity_id, details
        ) VALUES (
          ${RUN_STOP_ASKED_EVENT}, ${actor.userId}, ${actor.requestId}, ${RUN_ENTITY}, ${id},
          ${db.json({ now, askedAt: stop.askedAt })}
        )`
      await announceEngineChange(db, 1)
    }
    return { outcome: `asked`, stop }
  }) as AskStopOutcome
}
