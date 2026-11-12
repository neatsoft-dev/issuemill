/**
 * Turns complete transcript lines into what one read adds to the database. Pure: no I/O.
 *
 * A transcript is untrusted input: any line may be anything. A line that does not parse, or an
 * entry missing what it needs, is skipped, never a reason to fail the import.
 *
 * @module
 */
import { type } from "arktype"
import { ColumnKind, columnValidator } from "@server/engine-mirror/columns.ts"
import type { Usage } from "@server/engine-runs/cost.ts"

/** Tool output is cut to this many UTF-8 bytes before it is stored. */
export const OUTPUT_LIMIT = 16 * 1024

/** One user or assistant message. */
export interface ParsedMessage {
  uuid: string
  at: string
  role: string
  messageId?: string
  model?: string
  text?: string
}

/** What one read of a transcript adds to the database. */
export interface Batch {
  cwd?: string
  gitBranch?: string
  entrypoint?: string
  title?: string
  /** The first and last message times; unset when the read held no message. */
  firstAt?: string
  lastAt?: string
  messages: ParsedMessage[]
  /** Usage per `message.id`, the last line of each id winning. */
  calls: Map<string, { at: string; model: string; usage: Usage }>
  toolUses: { id: string; name: string; input: string; at: string }[]
  toolResults: {
    id: string
    at: string
    isError: boolean
    output: string
    resumedAgentId?: string
  }[]
  prs: { url: string; repo?: string; number?: number; at: string }[]
}

type Json = Record<string, unknown>

/** A time the mirror would store: ISO 8601 in UTC, at most milliseconds, a real date. */
const isTime = columnValidator({ name: `timestamp`, kind: ColumnKind.Timestamp }).allows

const count = `null | (number.integer & number.safe >= 0)`

/**
 * The token counts of a call. Extra fields are allowed; a count that is not a whole number of at
 * least 0 drops the call, since Postgres could not store it.
 */
const usageSchema = type({
  "input_tokens?": count,
  "output_tokens?": count,
  "cache_read_input_tokens?": count,
  "cache_creation_input_tokens?": count,
  "cache_creation?": type({
    "ephemeral_5m_input_tokens?": count,
    "ephemeral_1h_input_tokens?": count,
  }).or(`null`),
})

/** A PR number Postgres's INT4 column holds; another one is stored as NULL. */
function prNumber(value: unknown): number | undefined {
  return Number.isInteger(value) && Math.abs(value as number) <= 2_147_483_647
    ? value as number
    : undefined
}

function isObject(value: unknown): value is Json {
  return typeof value === `object` && value !== null
}

function str(value: unknown): string | undefined {
  return typeof value === `string` ? value : undefined
}

/** The text blocks of a message's content, joined with newlines; undefined when there are none. */
function textOf(content: unknown): string | undefined {
  if (typeof content === `string`) return content || undefined
  if (!Array.isArray(content)) return undefined
  const texts = content.filter((block) => block?.type === `text` && typeof block.text === `string`)
    .map((block) => block.text as string)
  return texts.length > 0 ? texts.join(`\n`) : undefined
}

/** Cuts `text` to at most `limit` UTF-8 bytes; a character cut in half becomes U+FFFD. */
export function truncateBytes(text: string, limit = OUTPUT_LIMIT): string {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= limit) return text
  return new TextDecoder().decode(bytes.subarray(0, limit))
}

/** Parses one line into an object, or undefined when it is blank, broken or not an object. */
function entryOf(line: string): Json | undefined {
  if (line.trim().length === 0) return undefined
  try {
    const entry = JSON.parse(line)
    return isObject(entry) ? entry : undefined
  } catch {
    return undefined
  }
}

/** Adds a message entry's tool uses and tool results to `batch`. */
function addBlocks(batch: Batch, entry: Json, content: unknown[], at: string): void {
  for (const block of content) {
    if (!isObject(block)) continue
    if (block.type === `tool_use` && typeof block.id === `string`) {
      batch.toolUses.push({
        id: block.id,
        name: str(block.name) ?? ``,
        input: JSON.stringify(block.input ?? null),
        at,
      })
    } else if (block.type === `tool_result` && typeof block.tool_use_id === `string`) {
      const result = entry.toolUseResult
      batch.toolResults.push({
        id: block.tool_use_id,
        at,
        isError: block.is_error === true,
        output: truncateBytes(textOf(block.content) ?? ``),
        resumedAgentId: isObject(result) ? str(result.resumedAgentId) : undefined,
      })
    }
  }
}

/**
 * Parses complete transcript lines into a batch. Entries timed before `since` are dropped, by
 * comparing the text as the old engine did; a `custom-title` entry has no time and is always kept.
 * An entry whose time is missing or not a real UTC time is dropped too.
 */
export function parseLines(lines: readonly string[], since: string): Batch {
  const batch: Batch = { messages: [], calls: new Map(), toolUses: [], toolResults: [], prs: [] }
  for (const line of lines) {
    const entry = entryOf(line)
    if (!entry) continue
    if (entry.type === `custom-title`) {
      batch.title = str(entry.customTitle) ?? batch.title
      continue
    }
    const at = str(entry.timestamp)
    if (at === undefined || at < since || !isTime(at)) continue

    if (entry.type === `pr-link`) {
      const url = str(entry.prUrl)
      if (url) {
        batch.prs.push({
          url,
          repo: str(entry.prRepository),
          number: prNumber(entry.prNumber),
          at,
        })
      }
      continue
    }
    if (entry.type !== `user` && entry.type !== `assistant`) continue
    const uuid = str(entry.uuid)
    const message = entry.message
    if (uuid === undefined || !isObject(message)) continue

    batch.firstAt ??= at
    batch.lastAt = at
    batch.cwd ??= str(entry.cwd)
    batch.gitBranch ??= str(entry.gitBranch)
    batch.entrypoint ??= str(entry.entrypoint)

    const messageId = str(message.id)
    const model = str(message.model)
    batch.messages.push({
      uuid,
      at,
      role: str(message.role) ?? entry.type,
      messageId,
      model,
      text: textOf(message.content),
    })

    const usage = message.usage
    if (messageId && model && !model.startsWith(`<`) && usageSchema.allows(usage)) {
      batch.calls.set(messageId, { at, model, usage: usage as Usage })
    }
    if (Array.isArray(message.content)) addBlocks(batch, entry, message.content, at)
  }
  return batch
}
