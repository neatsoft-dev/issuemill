/**
 * Why a run's commands were refused (spy4x/ringmaster#542). The result event's
 * `permission_denials` names each refused call by its `tool_use_id`; the reason is the text of
 * that call's error `tool_result`, which Claude Code writes to the stream when it refuses, long
 * before the result event. So `finish` reads the whole `events.jsonl` once for those ids.
 *
 * @module
 */
import { type } from "arktype"
import { refusalReason } from "@server/engine-lessons/lessons.ts"
import type { RunFilesPort } from "./files.ts"
import { CHUNK_BYTES, splitChunk } from "./stream.ts"

const UserEvent = type({ type: `'user'`, message: { content: `unknown[]` } })

const ErrorResult = type({
  type: `'tool_result'`,
  tool_use_id: `string`,
  is_error: `true`,
  content: `unknown`,
})

const TextBlock = type({ type: `'text'`, text: `string` })

/** A tool result's text: its string content, or its text blocks joined. */
function resultText(content: unknown): string {
  if (typeof content === `string`) return content
  if (!Array.isArray(content)) return ``
  return content.map((block) => {
    const text = TextBlock(block)
    return text instanceof type.errors ? `` : text.text
  }).join(`\n`)
}

/** Adds to `reasons` the refusal reason of each error result in `lines` whose id is in `ids`. */
export function collectDenialReasons(
  lines: readonly string[],
  ids: ReadonlySet<string>,
  reasons: Map<string, string>,
): void {
  for (const line of lines) {
    // Cheap test first: most lines are no error result.
    if (!line.includes(`"is_error":true`)) continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      continue
    }
    const event = UserEvent(value)
    if (event instanceof type.errors) continue
    for (const block of event.message.content) {
      const result = ErrorResult(block)
      if (result instanceof type.errors || !ids.has(result.tool_use_id)) continue
      if (reasons.has(result.tool_use_id)) continue
      const reason = refusalReason(resultText(result.content))
      if (reason) reasons.set(result.tool_use_id, reason)
    }
  }
}

/**
 * The refusal reasons of calls `ids` in the events file `events` of `size` bytes, by id: read
 * from its start, {@link CHUNK_BYTES} at a time, until every id has one or the file ends. A
 * missing file gives none, and a read that throws ends the search with the reasons found so far,
 * so each refused call still gets its lesson, without a reason.
 */
export async function readDenialReasons(
  files: RunFilesPort,
  events: string,
  size: number,
  ids: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const reasons = new Map<string, string>()
  let offset = 0
  while (ids.size > reasons.size && offset < size) {
    const bytes = await files.readFrom(events, offset, CHUNK_BYTES).catch(() => null)
    if (!bytes || bytes.length === 0) break
    const chunk = splitChunk(bytes, offset + bytes.length >= size)
    if (chunk.consumed === 0) break
    collectDenialReasons(chunk.lines, ids, reasons)
    offset += chunk.consumed
  }
  return reasons
}
