/**
 * Turns complete transcript lines into what one read adds to the database. Pure: no I/O.
 *
 * A transcript is untrusted input: any line may be anything. A line that does not parse, or an
 * entry missing what it needs, is skipped, never a reason to fail the import. A field the entry
 * can do without, of the wrong kind, reads as missing and keeps the entry.
 *
 * @module
 */
import { type Type, type } from "arktype"
import { ColumnKind, columnValidator } from "@server/engine-mirror/columns.ts"
import type { Usage } from "@server/engine-runs/cost.ts"

/** Tool output is cut to this many UTF-8 bytes before it is stored. */
export const OUTPUT_LIMIT = 16 * 1024

/**
 * The `sessionId` written on the line a row comes from. A fork or a resume copies earlier lines
 * into its new transcript with this field unchanged, so it tells a copy from the file's own line.
 */
export interface Origin {
  sessionId?: string
}

/** One user or assistant message. */
export interface ParsedMessage extends Origin {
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
  calls: Map<string, { at: string; model: string; usage: Usage } & Origin>
  toolUses: ({ id: string; name: string; input: string; at: string } & Origin)[]
  toolResults: {
    id: string
    at: string
    isError: boolean
    output: string
    resumedAgentId?: string
  }[]
  prs: { url: string; repo?: string; number?: number; at: string }[]
}

/** A field read as `field` when it fits, and as missing when it does not; never a refusal. */
function lenient<T>(field: Type<T>) {
  return type(`unknown`).pipe((value) => field.allows(value) ? value : undefined)
}

const text = lenient(type(`string`))

/** A time the mirror would store: ISO 8601 in UTC, at most milliseconds, a real date. */
const Time = type(`string`).and(columnValidator({ name: `timestamp`, kind: ColumnKind.Timestamp }))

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

const TextBlock = type({ type: `'text'`, text: `string` })

/** A message's content: its text, or blocks of any kind. */
const Content = type(`string`).or(`unknown[]`)

const ToolUse = type({ type: `'tool_use'`, id: `string`, "name?": text, "input?": `unknown` })

const ToolResult = type({
  type: `'tool_result'`,
  tool_use_id: `string`,
  "is_error?": `unknown`,
  "content?": lenient(Content),
})

/** A content block the import stores; text blocks are read by {@link textOf}, others skipped. */
const Block = ToolUse.or(ToolResult)

/** A custom title; it has no time and is kept whenever it comes. */
const TitleEntry = type({ type: `'custom-title'`, "customTitle?": text })

/** A PR link; another number than Postgres's INT4 column holds is stored as none. */
const PrEntry = type({
  type: `'pr-link'`,
  timestamp: Time,
  "prUrl?": text,
  "prRepository?": text,
  "prNumber?": lenient(type(`-2147483647 <= number.integer <= 2147483647`)),
})

/** A user or assistant message; one without a uuid or a message object is skipped. */
const MessageEntry = type({
  type: `'user' | 'assistant'`,
  timestamp: Time,
  uuid: `string`,
  message: {
    "id?": text,
    "model?": text,
    "role?": text,
    "content?": lenient(Content),
    "usage?": lenient(usageSchema),
  },
  "sessionId?": text,
  "cwd?": text,
  "gitBranch?": text,
  "entrypoint?": text,
  "toolUseResult?": lenient(type({ resumedAgentId: `string` })),
})

/** One transcript line: JSON of an entry the import reads. Any other line is skipped. */
const Line = type(`string.json.parse`).to(TitleEntry.or(PrEntry).or(MessageEntry))

/** The text blocks of a message's content, joined with newlines; undefined when there are none. */
function textOf(content: typeof Content.infer | undefined): string | undefined {
  if (typeof content === `string`) return content || undefined
  const texts = (content ?? []).filter((block) => TextBlock.allows(block))
    .map((block) => block.text)
  return texts.length > 0 ? texts.join(`\n`) : undefined
}

/** Cuts `text` to at most `limit` UTF-8 bytes; a character cut in half becomes U+FFFD. */
export function truncateBytes(text: string, limit = OUTPUT_LIMIT): string {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= limit) return text
  return new TextDecoder().decode(bytes.subarray(0, limit))
}

/** Adds a message entry's tool uses and tool results to `batch`; other blocks are skipped. */
function addBlocks(
  batch: Batch,
  entry: typeof MessageEntry.infer,
  content: unknown[],
  at: string,
): void {
  for (const item of content) {
    // `allows` first: a refusal built for every text block made a long message ten times slower.
    if (!Block.allows(item)) continue
    const block = Block.assert(item)
    if (block.type === `tool_use`) {
      batch.toolUses.push({
        id: block.id,
        name: block.name ?? ``,
        input: JSON.stringify(block.input ?? null),
        at,
        sessionId: entry.sessionId,
      })
    } else {
      batch.toolResults.push({
        id: block.tool_use_id,
        at,
        isError: block.is_error === true,
        output: truncateBytes(textOf(block.content) ?? ``),
        resumedAgentId: entry.toolUseResult?.resumedAgentId,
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
    const entry = Line(line)
    if (entry instanceof type.errors) continue
    if (entry.type === `custom-title`) {
      batch.title = entry.customTitle ?? batch.title
      continue
    }
    const at = entry.timestamp
    if (at < since) continue

    if (entry.type === `pr-link`) {
      if (entry.prUrl) {
        batch.prs.push({ url: entry.prUrl, repo: entry.prRepository, number: entry.prNumber, at })
      }
      continue
    }
    const { message } = entry

    batch.firstAt ??= at
    batch.lastAt = at
    batch.cwd ??= entry.cwd
    batch.gitBranch ??= entry.gitBranch
    batch.entrypoint ??= entry.entrypoint

    const { id: messageId, model, usage } = message
    const { sessionId } = entry
    batch.messages.push({
      uuid: entry.uuid,
      at,
      role: message.role ?? entry.type,
      messageId,
      model,
      text: textOf(message.content),
      sessionId,
    })

    if (messageId && model && !model.startsWith(`<`) && usage) {
      batch.calls.set(messageId, { at, model, usage, sessionId })
    }
    if (Array.isArray(message.content)) addBlocks(batch, entry, message.content, at)
  }
  return batch
}
