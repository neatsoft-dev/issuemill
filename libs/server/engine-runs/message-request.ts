/**
 * A message the owner sends a running run (docs/engine-runs.md, "Messages"): the API records it as
 * a `run_events` row, and the run's supervisor on the host writes it to a file of its own in the
 * run's messages folder, which a `PostToolUse` hook shows the model once, after its next tool call. Only the new engine's
 * `runs` and `run_events` are read or written.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { RUN_MESSAGE_SENT_EVENT } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import {
  type GroupScope,
  inScope,
  readRunGroup,
  type RunOwner,
} from "@server/engine-settings/groups.ts"
import type { RunFilesPort } from "./files.ts"
import { RunEventKind, runFiles, RunStatus } from "./run.ts"
import { RUN_ENTITY, type StopActor } from "./stop-request.ts"
import { addEvent } from "./store.ts"

/** What a message from the API came to: the recorded message's event id, or why nothing was. */
export type SendMessageOutcome =
  | { outcome: `sent`; messageId: string }
  | { outcome: `not_found` | `ended` }

/**
 * Records the owner's message `text` (checked and trimmed already) to run `id`. One transaction
 * locks the run's row and writes the `MessageRequest` event with the whole text, its
 * `run.message_sent` audit row and a change notice. An id the `runs` table lacks or a run of a
 * group outside `scope` (docs/engine-projects.md, "Groups"; `null`, the host's, sees all) is
 * `not_found`, whatever its status, and a run that is not running is `ended`; neither writes
 * anything. Every call that is `sent`
 * writes a new message: a retry is caught by the command's idempotency key, not here.
 */
export async function sendMessage(
  sql: postgres.Sql,
  id: string,
  text: string,
  actor: StopActor,
  scope: GroupScope | null,
  at: Date,
): Promise<SendMessageOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    const [run] = await db<
      (RunOwner & { status: number })[]
    >`SELECT status, issue, cwd, account FROM runs WHERE id = ${id} FOR UPDATE`
    if (!run || !inScope(scope, await readRunGroup(db, run))) return { outcome: `not_found` }
    if (run.status !== RunStatus.Running) return { outcome: `ended` }
    const messageId = uuidV7()
    await db`INSERT INTO run_events (id, run_id, at, kind, detail)
      VALUES (${messageId}, ${id}, ${at}, ${RunEventKind.MessageRequest}, ${text})`
    await db`
      INSERT INTO audit_events (
        event_kind, actor_user_id, request_id, entity_type, entity_id, details
      ) VALUES (
        ${RUN_MESSAGE_SENT_EVENT}, ${actor.userId}, ${actor.requestId}, ${RUN_ENTITY}, ${id},
        ${db.json({ messageId })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `sent`, messageId }
  }) as SendMessageOutcome
}

/** How one message reads in its file: who sent it and when, then the text as sent. */
export function messageText(at: Date, text: string): string {
  return `A message from the owner, sent ${at.toISOString()}:\n${text}\n\n`
}

/** The file of the message whose request event is `eventId`, in a run's messages folder. */
export function messageFile(messagesDir: string, eventId: string): string {
  return `${messagesDir}/${eventId}.msg`
}

/** What delivering messages needs from the supervisor. */
export interface DeliverDeps {
  sql: postgres.Sql
  files: Pick<RunFilesPort, `makePrivateDir` | `writePrivateAtomic`>
  runsDir: string
  now(): Date
}

/**
 * One look for messages to run `id` not delivered yet, oldest first: a `MessageRequest` with no
 * `MessageDelivered` naming it, while the run has no `Stop` event. Each is written whole to its
 * own file ({@link messageFile}, through a temporary name), then its `MessageDelivered` event is
 * recorded. The file comes first: a failed record is tried again on the next tick and shows a
 * message twice, where the other order could lose it; a retry before the hook ran replaces the
 * same file. One query when there is nothing to deliver.
 */
export async function deliverMessages(deps: DeliverDeps, id: string): Promise<void> {
  const rows = await deps.sql<{ id: string; at: Date; detail: string }[]>`
    SELECT m.id, m.at, m.detail FROM run_events m
    WHERE m.run_id = ${id} AND m.kind = ${RunEventKind.MessageRequest}
      AND NOT EXISTS (
        SELECT 1 FROM run_events d WHERE d.run_id = ${id}
          AND d.kind = ${RunEventKind.MessageDelivered} AND d.detail = m.id::text)
      AND NOT EXISTS (
        SELECT 1 FROM run_events s WHERE s.run_id = ${id} AND s.kind = ${RunEventKind.Stop})
    ORDER BY m.id`
  if (rows.length === 0) return
  const dir = runFiles(deps.runsDir, id).messages
  await deps.files.makePrivateDir(dir)
  for (const row of rows) {
    await deps.files.writePrivateAtomic(messageFile(dir, row.id), messageText(row.at, row.detail))
    await addEvent(deps.sql, id, RunEventKind.MessageDelivered, row.id, deps.now())
  }
}
