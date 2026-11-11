/**
 * Reads what a run did from the `claude --output-format stream-json` lines in its `events.jsonl`:
 * its tool calls, its last words, its API calls and the CLI's result event. Every line is checked
 * with arktype; a line that is not JSON, or not a shape the engine reads, is skipped.
 *
 * @module
 */
import { type } from "arktype"
import { type RunOutcome, toOutcome } from "./answer.ts"
import type { Call } from "./cost.ts"

/** The longest activity text kept, and the longest tool description. */
export const ACTIVITY_MAX = 300
export const TOOL_DETAIL_MAX = 160

/**
 * The most bytes one read of `events.jsonl` takes. A line longer than this is cut: its pieces are
 * not JSON, so they are skipped, and a result event that long counts as missing.
 */
export const CHUNK_BYTES = 4 * 1024 * 1024

const tokens = `0 <= number.integer <= 1000000000000`

const Usage = type({
  "input_tokens?": tokens,
  "output_tokens?": tokens,
  "cache_read_input_tokens?": tokens,
  "cache_creation_input_tokens?": tokens,
  "cache_creation?": {
    "ephemeral_5m_input_tokens?": tokens,
    "ephemeral_1h_input_tokens?": tokens,
  },
})

const Assistant = type({
  type: `'assistant'`,
  message: {
    "id?": `0 < string <= 200`,
    "model?": `string <= 200`,
    "usage?": Usage,
    "content?": `unknown[]`,
  },
})

const TextBlock = type({ type: `'text'`, text: `string` })

const ToolBlock = type({
  type: `'tool_use'`,
  name: `0 < string <= 200`,
  "input?": type({
    "description?": `unknown`,
    "subagent_type?": `unknown`,
    "skill?": `unknown`,
    "file_path?": `unknown`,
  }),
})

/** What a batch of lines shows. */
export interface StreamFacts {
  /** One line per tool call: the tool's name and its own description, never its command. */
  tools: string[]
  /** The last non-empty text the model wrote, at most {@link ACTIVITY_MAX} characters. */
  activity: string | null
  /** Every API call line with a message id, in order; one call may repeat over its blocks. */
  calls: Call[]
  /** The last result event, or null. */
  outcome: RunOutcome | null
}

function parse(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** The facts of `lines`, in order. */
export function readEvents(lines: readonly string[]): StreamFacts {
  const facts: StreamFacts = { tools: [], activity: null, calls: [], outcome: null }
  for (const line of lines) {
    if (!line.trim()) continue
    const value = parse(line)
    if (value === undefined) continue
    const outcome = toOutcome(value)
    if (outcome) {
      facts.outcome = outcome
      continue
    }
    const event = Assistant(value)
    if (event instanceof type.errors) continue
    const { id, model, usage, content } = event.message
    if (id && usage) facts.calls.push({ id, model: model ?? ``, usage })
    for (const item of content ?? []) {
      const text = TextBlock(item)
      if (!(text instanceof type.errors) && text.text.trim()) {
        facts.activity = text.text.trim().slice(0, ACTIVITY_MAX)
      }
      const tool = ToolBlock(item)
      if (tool instanceof type.errors) continue
      // The tool's own description, never its command: a command can carry a secret.
      const input = tool.input ?? {}
      const what = [input.description, input.subagent_type, input.skill, input.file_path]
        .find((value) => typeof value === `string` && value.length > 0) as string | undefined
      facts.tools.push(what ? `${tool.name}: ${what.slice(0, TOOL_DETAIL_MAX)}` : tool.name)
    }
  }
  return facts
}

/** The complete lines at the start of `bytes`, and how many bytes they take with their newlines. */
export interface Chunk {
  lines: string[]
  consumed: number
}

const NEWLINE = 0x0a

/**
 * Splits bytes read from `events.jsonl` at its last newline, so a line still being written stays
 * for the next read. `final` takes the rest too: at the end of a run nothing more comes. A chunk
 * of {@link CHUNK_BYTES} with no newline is one line too long to keep; it is consumed and skipped.
 */
export function splitChunk(bytes: Uint8Array, final: boolean): Chunk {
  const last = bytes.lastIndexOf(NEWLINE)
  const decode = (end: number) => new TextDecoder().decode(bytes.subarray(0, end)).split(`\n`)
  if (final) return { lines: decode(bytes.length), consumed: bytes.length }
  if (last >= 0) return { lines: decode(last), consumed: last + 1 }
  if (bytes.length >= CHUNK_BYTES) return { lines: [], consumed: bytes.length }
  return { lines: [], consumed: 0 }
}
