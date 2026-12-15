/**
 * Why a run's commands were refused (spy4x/ringmaster#542). The result event's
 * `permission_denials` names each refused call by its `tool_use_id`; the reason is the text of
 * that call's error `tool_result`, and the guard that refused it is the `decision_reason_type` of
 * its `system` `permission_denied` event. Claude Code writes both to the stream when it refuses,
 * long before the result event. So `finish` reads the whole `events.jsonl` once for those ids.
 *
 * @module
 */
import { type } from "arktype"
import { type Refusal, refusalReason } from "@server/engine-lessons/lessons.ts"
import type { RunFilesPort } from "./files.ts"
import { CHUNK_BYTES, splitChunk } from "./stream.ts"

const UserEvent = type({ type: `'user'`, message: { content: `unknown[]` } })

const ErrorResult = type({
  type: `'tool_result'`,
  tool_use_id: `string`,
  is_error: `true`,
  content: `unknown`,
})

/** The guard is kept only as a short plain name, so no secret or prose reaches a lesson. */
const PermissionDenied = type({
  type: `'system'`,
  subtype: `'permission_denied'`,
  tool_use_id: `string`,
  decision_reason_type: /^[A-Za-z][\w-]{0,39}$/,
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

/**
 * Adds to `refusals` what `lines` say about each call in `ids`: the guard of its first
 * `permission_denied` event and the reason of its first error result.
 */
export function collectDenialReasons(
  lines: readonly string[],
  ids: ReadonlySet<string>,
  refusals: Map<string, Refusal>,
): void {
  for (const line of lines) {
    // Cheap test first: most lines are neither an error result nor a refusal event.
    if (!line.includes(`"is_error":true`) && !line.includes(`"permission_denied"`)) continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      continue
    }
    const denied = PermissionDenied(value)
    if (!(denied instanceof type.errors)) {
      const refusal = refusals.get(denied.tool_use_id) ?? {}
      if (ids.has(denied.tool_use_id) && !refusal.guard) {
        refusals.set(denied.tool_use_id, { ...refusal, guard: denied.decision_reason_type })
      }
      continue
    }
    const event = UserEvent(value)
    if (event instanceof type.errors) continue
    for (const block of event.message.content) {
      const result = ErrorResult(block)
      if (result instanceof type.errors || !ids.has(result.tool_use_id)) continue
      const refusal = refusals.get(result.tool_use_id) ?? {}
      if (refusal.reason) continue
      const reason = refusalReason(resultText(result.content))
      if (reason) refusals.set(result.tool_use_id, { ...refusal, reason })
    }
  }
}

/**
 * What the events file `events` of `size` bytes says about refused calls `ids`, by id: read from
 * its start, {@link CHUNK_BYTES} at a time, until every id has a reason or the file ends, so a
 * call with a guard and no error result reads it to the end. A missing file gives none, and a
 * read that throws ends the search with what was found so far, so each refused call still gets
 * its lesson, without a reason.
 */
export async function readDenialReasons(
  files: RunFilesPort,
  events: string,
  size: number,
  ids: ReadonlySet<string>,
): Promise<Map<string, Refusal>> {
  const refusals = new Map<string, Refusal>()
  const withReason = () => [...refusals.values()].filter((refusal) => refusal.reason).length
  let offset = 0
  while (ids.size > withReason() && offset < size) {
    const bytes = await files.readFrom(events, offset, CHUNK_BYTES).catch(() => null)
    if (!bytes || bytes.length === 0) break
    const chunk = splitChunk(bytes, offset + bytes.length >= size)
    if (chunk.consumed === 0) break
    collectDenialReasons(chunk.lines, ids, refusals)
    offset += chunk.consumed
  }
  return refusals
}
