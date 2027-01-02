/**
 * Reads what a run did from the `claude --output-format stream-json` lines in its `events.jsonl`:
 * its tool calls, its last words, its API calls, its account's usage and the CLI's result event.
 * Every line is checked
 * with arktype; a line that is not JSON, or not a shape the engine reads, is skipped.
 *
 * The stream's `usage.output_tokens` is a small placeholder, so the output is estimated from the
 * text, the tool inputs and the `thinking_tokens` events the lines carry.
 *
 * @module
 */
import { type } from "arktype"
import { type RunOutcome, toOutcome } from "./answer.ts"
import { type Call, callTokens } from "./cost.ts"
import { collectToolInput, parse, strings, tokens } from "./lines.ts"
import {
  newerObservedUsage,
  type ObservedUsage,
  parseObservedAt,
  type UsageReading,
  type UsageWindow,
} from "./usage.ts"

/** The longest activity text kept, and the longest tool description. */
export const ACTIVITY_MAX = 300
export const TOOL_DETAIL_MAX = 160

/**
 * The most bytes one read of `events.jsonl` takes. A line longer than this is cut: its pieces are
 * not JSON, so they are skipped, and a result event that long counts as missing.
 */
export const CHUNK_BYTES = 4 * 1024 * 1024

/**
 * Characters of text and tool input per output token of the run's own messages, on top of the
 * `thinking_tokens` events. Measured on 234 finished runs of Opus 5.6 and Sonnet 5.6
 * (https://github.com/spy4x/issuemill/issues/1950).
 */
const OWN_CHARS_PER_TOKEN = 2
/**
 * The same for a subagent's messages, whose thinking is not in the stream, so one token per
 * character stands for both. Measured on the same runs (issue #1950).
 */
const SUBAGENT_CHARS_PER_TOKEN = 1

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
  /** A non-empty string on a subagent's line. */
  "parent_tool_use_id?": `unknown`,
  message: {
    "id?": `0 < string <= 200`,
    "model?": `string <= 200`,
    "usage?": Usage,
    "content?": `unknown[]`,
  },
})

/** The stream's first line; it names the run's model by its full id. */
const Init = type({
  type: `'system'`,
  subtype: `'init'`,
  model: `0 < string <= 200`,
})

/** Thinking the run's own model did; it names no model and comes before its message. */
const ThinkingTokens = type({
  type: `'system'`,
  subtype: `'thinking_tokens'`,
  estimated_tokens_delta: tokens,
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

const Window = type({
  utilization: `0 <= number <= 100`,
  // Unix seconds, before the year 5100: a Date can hold it.
  resetsAt: `0 < number.integer < 100000000000`,
})

/**
 * The `rate_limit_event` Claude Code writes to the stream: the account's windows, utilization a
 * fraction (1 is the limit), `resetsAt` in unix seconds. Either window may be missing.
 */
const RateLimitEvent = type({
  type: `'rate_limit_event'`,
  "timestamp?": `unknown`,
  "written_at?": `unknown`,
  rate_limit_info: {
    "unifiedWindows?": { "five_hour?": Window, "seven_day?": Window },
  },
})

const window = (value: typeof Window.infer | undefined): UsageWindow | null =>
  value
    ? { percent: Math.round(value.utilization * 100), resetsAt: new Date(value.resetsAt * 1000) }
    : null

/** The lines of the stream the tool-input reader knows. */
const Envelope = type({ type: `'assistant' | 'user' | 'system' | 'result'` })
const OwnMessage = type({ type: `'assistant'`, message: { content: `unknown[]` } })
const OwnCall = type({ type: `'tool_use'`, input: `unknown` })

/**
 * `Agent.ownToolInput` (agent.ts) for Claude Code: the `input` of its `tool_use` items. Text, user
 * messages, tool results and system lines are left out: they can quote any path on the machine,
 * such as the output of `git worktree list`, without the run having worked there.
 */
export function claudeToolInput(events: string): string | null {
  return collectToolInput(events, (value) => {
    if (Envelope(value) instanceof type.errors) return null
    const own = OwnMessage(value)
    if (own instanceof type.errors) return []
    return own.message.content.flatMap((item) => {
      const call = OwnCall(item)
      return call instanceof type.errors ? [] : strings(call.input)
    })
  })
}

/** What a batch of lines shows. */
export interface StreamFacts {
  /** One line per tool call: the tool's name and its own description, never its command. */
  tools: string[]
  /** The last non-empty text the model wrote, at most {@link ACTIVITY_MAX} characters. */
  activity: string | null
  /**
   * What to add to the cost estimate, in order: every API call line with a message id, one call
   * repeating over its blocks, and Claude Code's estimates of each line's output, with no id.
   */
  calls: Call[]
  /** The last result event, or null. */
  outcome: RunOutcome | null
  /** The account's usage in the newest (or last undated) `rate_limit_event` with a window, or null. */
  limits: UsageReading | null
  /** The chosen event's parsed timestamp, or `null` when undated. */
  limitsAt?: Date | null
  /** What the reader carries to the run's next batch; absent when it carries nothing. */
  state?: StreamState
}

/**
 * What a stream's earlier batches leave for its next one. Each `ingest` call reads a batch, maybe in
 * another process, so the state is saved with the run's offset (`runs.stream_state`).
 */
export interface StreamState {
  /** Claude Code's thinking tokens whose message has not come yet. */
  thinking?: number
  /** The model the `init` line named, Claude Code's or Antigravity's. */
  model?: string
  /** Whether Codex's last message so far was prose or the answer. */
  lastMessage?: `prose` | `answer`
}

const StreamStateJson = type({
  "thinking?": `number.integer >= 0`,
  "model?": `0 < string <= 200`,
  "lastMessage?": `'prose' | 'answer'`,
})

/** A saved state read back from the database; anything not of its shape is no state. */
export function toStreamState(value: unknown): StreamState | null {
  const state = StreamStateJson(value)
  // arktype takes an array for an object with only optional keys.
  return state instanceof type.errors || Array.isArray(state) ? null : state
}

/** The facts of `lines`, in order. `state` is what the run's earlier batches left. */
export function readEvents(
  lines: readonly string[],
  state: StreamState | null = null,
): StreamFacts {
  const facts: StreamFacts = { tools: [], activity: null, calls: [], outcome: null, limits: null }
  let bestLimits: ObservedUsage | null = null
  let thinking = state?.thinking ?? 0
  let runModel = state?.model
  for (const line of lines) {
    if (!line.trim()) continue
    const value = parse(line)
    if (value === undefined) continue
    const outcome = toOutcome(value)
    if (outcome) {
      facts.outcome = outcome
      continue
    }
    const limits = RateLimitEvent(value)
    if (!(limits instanceof type.errors)) {
      const windows = limits.rate_limit_info.unifiedWindows ?? {}
      const reading = { session: window(windows.five_hour), weekly: window(windows.seven_day) }
      if (reading.session || reading.weekly) {
        const observedAt = parseObservedAt(limits.timestamp) ?? parseObservedAt(limits.written_at)
        bestLimits = newerObservedUsage(bestLimits, { reading, observedAt })
        facts.limits = bestLimits.reading
        facts.limitsAt = bestLimits.observedAt
      }
      continue
    }
    const init = Init(value)
    if (!(init instanceof type.errors)) {
      runModel = init.model
      continue
    }
    const thought = ThinkingTokens(value)
    if (!(thought instanceof type.errors)) {
      thinking += thought.estimated_tokens_delta
      continue
    }
    const event = Assistant(value)
    if (event instanceof type.errors) continue
    const { id, model, usage, content } = event.message
    if (id && usage) {
      facts.calls.push({ id, model: model ?? ``, usage: { ...usage, output_tokens: 0 } })
    }
    let chars = 0
    for (const item of content ?? []) {
      const text = TextBlock(item)
      if (!(text instanceof type.errors)) chars += text.text.length
      if (!(text instanceof type.errors) && text.text.trim()) {
        facts.activity = text.text.trim().slice(0, ACTIVITY_MAX)
      }
      const tool = ToolBlock(item)
      if (tool instanceof type.errors) continue
      chars += tool.name.length + (JSON.stringify(tool.input)?.length ?? 0)
      // The tool's own description, never its command: a command can carry a secret.
      const input = tool.input ?? {}
      const what = [input.description, input.subagent_type, input.skill, input.file_path]
        .find((value) => typeof value === `string` && value.length > 0) as string | undefined
      facts.tools.push(what ? `${tool.name}: ${what.slice(0, TOOL_DETAIL_MAX)}` : tool.name)
    }
    if (!model) continue
    const parent = event.parent_tool_use_id
    let output: number
    if (typeof parent === `string` && parent) {
      output = Math.round(chars / SUBAGENT_CHARS_PER_TOKEN)
    } else {
      output = Math.round(chars / OWN_CHARS_PER_TOKEN) + thinking
      thinking = 0
    }
    if (!output) continue
    const call: Call = { model, usage: { output_tokens: output } }
    // The message's prompt sets the output's rate too.
    if (usage) call.prompt = callTokens(usage).prompt
    facts.calls.push(call)
  }
  const carried: StreamState = {}
  if (thinking) carried.thinking = thinking
  if (runModel) carried.model = runModel
  if (thinking || runModel) facts.state = carried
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
