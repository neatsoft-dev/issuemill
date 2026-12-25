/**
 * A message the owner sends a running run (docs/engine-runs.md, "Messages"): the API records it as
 * a `run_events` row, and the run's supervisor on the host writes it to a file of its own in the
 * run's messages folder, which a `PostToolUse` hook shows the lead once, after its next tool call,
 * and renames to `.read`. The supervisor then records it as delivered. Only the new engine's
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

/** The name {@link messageFile} gets once the hook has shown it. */
export function messageReadFile(messagesDir: string, eventId: string): string {
  return `${messagesDir}/${eventId}.read`
}

/** What delivering messages needs from the supervisor. */
export interface DeliverDeps {
  sql: postgres.Sql
  files: Pick<RunFilesPort, `makePrivateDir` | `writePrivateAtomic` | `size`>
  runsDir: string
  now(): Date
}

/**
 * One look at run `id`'s messages with no `MessageDelivered` naming them, oldest first. One whose
 * file ({@link messageFile}) still waits for the hook is left alone. One the hook renamed
 * ({@link messageReadFile}) gets its `MessageDelivered` event. One with neither is written whole
 * to its file, through a temporary name, unless the run has a `Stop` event or `write` is false.
 * The waiting name is checked first: the hook renames it at any moment, so the other order could
 * miss both and write the message twice. A failed record is tried again on the next tick. One
 * query when there is nothing to do.
 */
export async function deliverMessages(deps: DeliverDeps, id: string, write = true): Promise<void> {
  const rows = await deps.sql<{ id: string; at: Date; detail: string; stopped: boolean }[]>`
    SELECT m.id, m.at, m.detail, EXISTS (
        SELECT 1 FROM run_events s WHERE s.run_id = ${id} AND s.kind = ${RunEventKind.Stop}
      ) AS stopped
    FROM run_events m
    WHERE m.run_id = ${id} AND m.kind = ${RunEventKind.MessageRequest}
      AND NOT EXISTS (
        SELECT 1 FROM run_events d WHERE d.run_id = ${id}
          AND d.kind = ${RunEventKind.MessageDelivered} AND d.detail = m.id::text)
    ORDER BY m.id`
  const dir = runFiles(deps.runsDir, id).messages
  for (const row of rows) {
    const file = messageFile(dir, row.id)
    if (await deps.files.size(file) !== null) continue
    if (await deps.files.size(messageReadFile(dir, row.id)) !== null) {
      await addEvent(deps.sql, id, RunEventKind.MessageDelivered, row.id, deps.now())
    } else if (write && !row.stopped) {
      await deps.files.makePrivateDir(dir)
      await deps.files.writePrivateAtomic(file, messageText(row.at, row.detail))
    }
  }
}
