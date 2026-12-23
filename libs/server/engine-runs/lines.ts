/**
 * A bounded line reader for the large JSONL files an agent writes on the host: a Codex child's
 * rollout, an Antigravity run's stream and its subagents' transcripts. Also the line parser and
 * token-count shape that the event readers share.
 *
 * @module
 */
import type { RunFilesPort } from "./files.ts"

/** How many bytes of a file are read at a time. */
export const LINE_CHUNK_BYTES = 1024 * 1024

/** The longest line that is yielded; a longer one is skipped unread. */
export const LINE_MAX = 1024 * 1024

/** The two reads the reader needs, which both the run's and the account's file ports have. */
export type LineFiles = Pick<RunFilesPort, `readFrom` | `size`>

/** The arktype definition of a token count that an event line may carry. */
export const tokens = `0 <= number.integer <= 1000000000000`

/** The JSON value of `line`, or `undefined` when it is not JSON. */
export function parse(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/**
 * The lines of `path`, read {@link LINE_CHUNK_BYTES} at a time; a line over {@link LINE_MAX} is
 * skipped, so memory stays within a chunk and a line. A missing file has no lines.
 */
export async function* readLines(files: LineFiles, path: string): AsyncGenerator<string> {
  const size = await files.size(path)
  if (size === null) return
  const decoder = new TextDecoder()
  let carry = ``
  let skipping = false
  for (let offset = 0; offset < size;) {
    const bytes = await files.readFrom(path, offset, LINE_CHUNK_BYTES)
    if (!bytes || bytes.length === 0) return
    offset += bytes.length
    const lines = (carry + decoder.decode(bytes, { stream: true })).split(`\n`)
    carry = lines.pop()!
    for (const line of lines) {
      if (skipping) skipping = false
      else if (line.length <= LINE_MAX) yield line
    }
    if (carry.length > LINE_MAX) {
      carry = ``
      skipping = true
    }
  }
  const last = carry + decoder.decode()
  if (!skipping && last.length <= LINE_MAX) yield last
}
