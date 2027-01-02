/**
 * Reads a run's new stream lines into the database: from the offset the last read stopped at, at
 * most {@link CHUNK_BYTES} at a time, so a large `events.jsonl` never sits in memory whole and no
 * line is read twice. The reader's state between batches is saved with the offset, so the next
 * read, maybe in another process, continues from it.
 *
 * @module
 */
import type postgres from "postgres"
import { addCall } from "./cost.ts"
import type { RunFilesPort } from "./files.ts"
import { ingestState, saveIngest } from "./store.ts"
import {
  CHUNK_BYTES,
  readEvents,
  splitChunk,
  type StreamFacts,
  type StreamState,
} from "./stream.ts"

/**
 * Reads run `id`'s events file from its offset to its end. Without `final`, a last line with no
 * newline yet waits for the next read; with it (the run has ended), that line counts too.
 * `read` is the run's agent's reader of its stream (`Agent.readEvents`), Claude Code's by default;
 * it gets the state the run's last batch left. Answers how many bytes this call consumed.
 */
export async function ingest(
  sql: postgres.Sql,
  files: RunFilesPort,
  id: string,
  events: string,
  now: () => Date,
  final: boolean,
  read: (lines: readonly string[], state: StreamState | null) => StreamFacts = readEvents,
): Promise<number> {
  let consumed = 0
  while (true) {
    const state = await ingestState(sql, id)
    if (!state) return consumed
    const bytes = await files.readFrom(events, state.offset, CHUNK_BYTES)
    if (!bytes || bytes.length === 0) return consumed
    const atEnd = bytes.length < CHUNK_BYTES
    const chunk = splitChunk(bytes, final && atEnd)
    if (chunk.consumed === 0) return consumed
    const facts = read(chunk.lines, state.stream)
    const at = now()
    const saved = await saveIngest(sql, id, {
      from: state.offset,
      to: state.offset + chunk.consumed,
      estimate: facts.calls.reduce(addCall, state.estimate),
      tools: facts.tools,
      activity: facts.activity,
      outcome: facts.outcome,
      limits: facts.limits,
      limitsAt: facts.limits && facts.limitsAt && facts.limitsAt.getTime() <= at.getTime()
        ? facts.limitsAt
        : null,
      stream: facts.state ?? null,
      at,
    })
    // Another read moved the offset first: it saved these lines.
    if (!saved) return consumed
    consumed += chunk.consumed
    if (atEnd) return consumed
  }
}
