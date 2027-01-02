import { QueueStatus } from "@server/engine-queue/queue.ts"
import type { RunFilesPort } from "./files.ts"
import type { EngineDeps } from "./lifecycle.ts"
import { runDir, RunStatus } from "./run.ts"
import { CHAT_NAME } from "./run-text.ts"

const RETENTION_MS = 90 * 24 * 60 * 60 * 1000

/** Expire old events and default-root folders independently, keeping the run and its figures. */
export async function expireRunDetails(
  { sql, runsDir, files, now, log }: Pick<EngineDeps, `sql` | `runsDir` | `now` | `log`> & {
    files: Pick<RunFilesPort, `list` | `removeDir`> | null
  },
): Promise<void> {
  const cutoff = new Date(now().getTime() - RETENTION_MS)
  const eligible = sql`
      r.ended_at < ${cutoff}
        AND r.status NOT IN (${RunStatus.Parked}, ${RunStatus.Blocked}, ${RunStatus.Waiting})
        -- Settlement counts failed attempts in run_events while the item stays claimed.
        AND NOT EXISTS (SELECT 1 FROM queue_items q WHERE q.run_id = r.id AND q.status = ${QueueStatus.Claimed})
        AND r.closing_steps = '{}'
        AND NOT EXISTS (SELECT 1 FROM asks a WHERE a.closed_at IS NULL AND a.run_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM asks a WHERE a.closed_at IS NULL AND a.source = 'run:' || r.id)
        AND NOT EXISTS (SELECT 1 FROM asks a WHERE a.closed_at IS NULL AND lower(a.issue) = lower(r.issue))
        AND r.resume_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM runs next WHERE next.resume_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM chats c WHERE c.run_id = r.id)
        -- A replaced attempt loses its last link when the retry audit expires.
        AND r.name <> ${CHAT_NAME}`
  try {
    await sql`DELETE FROM run_events e USING runs r
      WHERE e.run_id = r.id AND e.at < ${cutoff} AND ${eligible}`
  } catch (error) {
    log(`Could not expire run events: ${error}`)
  }
  if (!files) return
  try {
    const folders = await files.list(runsDir)
    if (!folders.length) return
    const rows = await sql<{ id: string }[]>`
      SELECT r.id FROM runs r WHERE r.id::text = ANY(${folders}::text[]) AND ${eligible}`
    for (const { id } of rows) {
      try {
        await files.removeDir(runDir(runsDir, id))
      } catch (error) {
        log(`Could not remove run folder ${id}: ${error}`)
      }
    }
  } catch (error) {
    log(`Could not expire run folders: ${error}`)
  }
}
