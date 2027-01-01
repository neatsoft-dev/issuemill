/**
 * The transcript import: one pass that reads what Claude Code's transcripts gained since the last
 * pass into the `engine_*` transcript tables (docs/engine-import.md).
 *
 * @module
 */
import type postgres from "postgres"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { readChunks } from "./chunks.ts"
import type { TranscriptFiles } from "./files.ts"
import { listTranscripts } from "./list.ts"
import { readMeta } from "./meta.ts"
import { parseLines } from "./parse.ts"
import { refreshMainCi } from "./main-ci.ts"
import { type Gh, refreshPrStats } from "./pr-stats.ts"
import { linkSubagents, writeChunk } from "./write.ts"

/** What one pass did. */
export interface ImportStats {
  /** Transcript files read, in part or whole. */
  files: number
  /** Complete lines read. */
  lines: number
  /** Rows inserted or changed, subagent links and PR stats included. */
  changed: number
  /** PRs whose fields came from GitHub; only when the pass was given `gh`. */
  prs?: number
  /** Merges whose main CI state came from GitHub; only when the pass was given `gh`. */
  mainCi?: number
}

/** The outcome of one pass. On failure the chunks written before the error stay. */
export interface ImportResult {
  success: boolean
  output: ImportStats
  error?: string
  /** Why the PR stats step stopped early. It never fails the pass. */
  prStatsError?: string
  /** Why the main CI step stopped early. It never fails the pass. */
  mainCiError?: string
}

/** What a pass needs. */
export interface ImportOptions {
  files: TranscriptFiles
  sql: postgres.Sql
  /** The Claude Code projects folder, `~/.claude/projects`. */
  projectsDir: string
  now: () => Date
  /** Bytes per chunk; tests make it small. */
  chunkBytes?: number
  /**
   * Runs `gh`. When given, the pass ends by reading linked and run-named PRs (`pr-stats.ts`), then
   * the CI state of recent merges (`main-ci.ts`), from GitHub.
   */
  gh?: Gh
  /** Milliseconds one `gh` call may take; tests make it small. */
  ghTimeoutMs?: number
}

/** Any number, so two passes started together run one after the other. */
export const IMPORT_LOCK = 4_900_057

/**
 * Expire messages for the caller's eligible runs, including subagents and future imports.
 * Take the import lock before reading sessions so a pass in progress can commit its last chunk.
 * The caller holds the lock through commit and must use READ COMMITTED.
 */
export async function expireMessages(tx: postgres.TransactionSql, runIds: readonly string[]) {
  if (!runIds.length) return
  await tx`SELECT pg_advisory_xact_lock(${IMPORT_LOCK})`
  await tx`INSERT INTO engine_expired_transcripts (id)
    SELECT unnest(${runIds}::text[]) ON CONFLICT DO NOTHING`
  await tx`WITH expired AS (
    DELETE FROM engine_messages m USING engine_sessions s
    WHERE m.session_id = s.id AND s.transcript_session = ANY(${runIds}::text[])
    RETURNING m.uuid, m.session_id, m.at
  )
  INSERT INTO engine_expired_messages (uuid, session_id, at)
  SELECT uuid, session_id, at FROM expired`
}

/**
 * The moment imports start from: stored by the first pass when no row exists, read by every pass.
 * The mirror copied the old engine's row, so both engines read from the same moment.
 */
async function importSince(sql: postgres.Sql, now: Date): Promise<string> {
  await sql`INSERT INTO engine_meta (key, value) VALUES ('import_since', ${now.toISOString()})
    ON CONFLICT (key) DO NOTHING`
  const [row] = await sql<{ value: string }[]>`
    SELECT value FROM engine_meta WHERE key = 'import_since'`
  return row.value
}

/** Every file's stored offset and mtime, by path. */
async function fileStates(sql: postgres.Sql) {
  const rows = await sql<{ path: string; offset: string; mtime_ms: number }[]>`
    SELECT path, "offset"::text AS "offset", mtime_ms FROM engine_transcript_files`
  return new Map(
    rows.map((row) => [row.path, { offset: Number(row.offset), mtimeMs: row.mtime_ms }]),
  )
}

/**
 * Reads every transcript under `projectsDir` that changed since the last pass, from its stored
 * byte offset on, one transaction per chunk, as the old engine's `importTranscripts` did:
 *
 * - a file last modified before `import_since` is never read;
 * - a file whose mtime equals the stored one is skipped;
 * - a stored offset past the file's size starts the file over (the keys drop what is stored);
 * - an offset at the size only records the new mtime;
 * - the mtime is stored only once the file is read to its end, else 0, so a pass stopped between
 *   two chunks leaves the rest for the next one.
 *
 * Then links subagents and records completion together. Given `gh`, refreshes PR stats and main
 * CI states inside the same lock, so two passes never read the same PRs at once. A failure of
 * either step is returned in `prStatsError` or `mainCiError`, never skips the other step and
 * never fails the pass. A pass that changed more than the completion time announces it on
 * `engine_change`, even when it fails after some chunks. A session-level advisory lock, on a
 * connection of its own, makes two passes run one after the other: the database must be
 * Postgres itself, not a pooler in transaction mode.
 */
export async function importTranscripts(options: ImportOptions): Promise<ImportResult> {
  const { files, sql, projectsDir } = options
  const stats: ImportStats = { files: 0, lines: 0, changed: 0 }
  let lock: postgres.ReservedSql | undefined
  try {
    lock = await sql.reserve()
    await lock`SELECT pg_advisory_lock(${IMPORT_LOCK})`
    const since = await importSince(sql, options.now())
    const sinceMs = Date.parse(since)
    const known = await fileStates(sql)

    for (const file of await listTranscripts(files, projectsDir)) {
      const stat = await files.stat(file.path)
      if (stat === null || stat.mtimeMs < sinceMs) continue
      const stored = known.get(file.path)
      if (stored && stored.mtimeMs === stat.mtimeMs) continue
      const offset = stored && stored.offset <= stat.size ? stored.offset : 0
      if (offset >= stat.size) {
        await sql`UPDATE engine_transcript_files SET mtime_ms = ${stat.mtimeMs}
          WHERE path = ${file.path}`
        continue
      }

      const meta = file.metaPath ? await readMeta(files, file.metaPath) : undefined
      stats.files++
      for await (
        const chunk of readChunks(files, file.path, offset, stat.size, options.chunkBytes)
      ) {
        stats.lines += chunk.lines.length
        const batch = parseLines(chunk.lines, since)
        const state = {
          offset: chunk.offset,
          mtimeMs: chunk.offset >= stat.size ? stat.mtimeMs : 0,
        }
        stats.changed += await sql.begin((tx) => writeChunk(tx, file, meta, batch, state))
      }
    }

    stats.changed += await sql.begin(async (tx) => {
      const linked = await linkSubagents(tx)
      await tx`INSERT INTO engine_import_completion (completed_at) VALUES (${options.now()})
        ON CONFLICT (id) DO UPDATE SET completed_at = EXCLUDED.completed_at`
      return linked
    })
    if (!options.gh) return { success: true, output: stats }
    const prs = await refreshPrStats({
      sql,
      gh: options.gh,
      now: options.now(),
      ghTimeoutMs: options.ghTimeoutMs,
    })
    stats.prs = prs.output.stored
    stats.changed += prs.output.changed
    const ci = await refreshMainCi({
      sql,
      gh: options.gh,
      now: options.now(),
      ghTimeoutMs: options.ghTimeoutMs,
    })
    stats.mainCi = ci.output.stored
    stats.changed += ci.output.changed
    const result: ImportResult = { success: true, output: stats }
    if (!prs.success) result.prStatsError = prs.error
    if (!ci.success) result.mainCiError = ci.error
    return result
  } catch (error) {
    return {
      success: false,
      output: stats,
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    await announceEngineChange(sql, stats.changed).catch(() => {})
    if (lock) {
      await lock`SELECT pg_advisory_unlock(${IMPORT_LOCK})`.catch(() => {})
      lock.release()
    }
  }
}
