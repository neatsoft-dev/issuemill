/**
 * A run's cost so far at API list prices, for a run that ended without the CLI's result event (a
 * timeout or a stop): the estimate keeps it in the day's spending.
 *
 * One API call appears as several stream lines that share a message id, one per content block.
 * The estimate counts each id once: {@link addCall} replaces a call it saw among the last
 * {@link RECENT_CALLS} instead of adding it again, so it never holds more than that many ids.
 * A call with no id, such as the estimate of one line's output (`stream.ts`), is only added.
 *
 * @module
 */

/** Dollars per million tokens. */
interface Rates {
  input: number
  output: number
  cacheRead: number
}

/** One model's prices; `longPrompt` replaces every rate for a call whose prompt is over `over`. */
interface Price extends Rates {
  longPrompt?: Rates & { over: number }
}

/** API list prices as of 2026-10, keyed by model-id prefix; the longest matching key wins. */
export const PRICES: Record<string, Price> = {
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.20 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.20 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.20 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.50 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.10 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.10 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.20 },
  "claude-haiku-5-5": {
    input: 0.10,
    output: 0.50,
    cacheRead: 0.01,
    longPrompt: { over: 100_000, input: 0.50, output: 2.50, cacheRead: 0.05 },
  },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.10 },
  // OpenAI's API list prices as of 2026-12-01, for a Codex run's estimate (docs/engine-providers.md):
  // a ChatGPT plan bills none of it, as a Claude plan bills none of Claude's.
  // GPT-6.3 Astra's, checked 2026-12-15: its long-context rates apply over 272K prompt tokens.
  "gpt-6.3-astra": {
    input: 8,
    output: 40,
    cacheRead: 0.40,
    longPrompt: { over: 272_000, input: 16, output: 60, cacheRead: 0.80 },
  },
  "gpt-6.2-astra": { input: 8, output: 40, cacheRead: 0.40 },
  "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.10 },
  "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.10 },
  "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05 },
  "gpt-6-astra": { input: 10, output: 50, cacheRead: 1 },
  "gpt-6-sol": { input: 2, output: 10, cacheRead: 0.20 },
  "gpt-6-luna": { input: 0.10, output: 0.50, cacheRead: 0.01 },
  "gpt-5.6-sol": { input: 5, output: 30, cacheRead: 0.50 },
  "gpt-5.5": { input: 5, output: 30, cacheRead: 0.50 },
  "gpt-5.4": { input: 2.50, output: 15, cacheRead: 0.25 },
  // Gemini API list prices as of 2026-12-10 (paid tier, standard), for an Antigravity run's
  // estimate: a Google AI plan bills none of it. Argon is deprecated and runs on Carbon from
  // 2026-12-15.
  "gemini-4-carbon": { input: 4, output: 20, cacheRead: 0.20 },
  "gemini-4-argon": { input: 4, output: 20, cacheRead: 0.20 },
  "gemini-4-neon": { input: 3, output: 15, cacheRead: 0.15 },
  "gemini-helium": { input: 1.50, output: 7.50, cacheRead: 0.075 },
  "gemini-4-hydrogen": { input: 1.50, output: 7.50, cacheRead: 0.075 },
  // Gemini 3 list prices as of 2026-12-01, kept for older runs that ran on them. Flash's price
  // doubles on 2026-12-31 (to $1.50, $0.15 and $7.50).
  "gemini-3.1-pro": {
    input: 2,
    output: 12,
    cacheRead: 0.20,
    longPrompt: { over: 200_000, input: 4, output: 18, cacheRead: 0.40 },
  },
  "gemini-3.8-flash": { input: 0.75, output: 3.75, cacheRead: 0.075 },
}

/** A 5-minute cache write costs 1.25 times the input price; a 1-hour write costs twice. */
const CACHE_WRITE_5M = 1.25
const CACHE_WRITE_1H = 2

/** How many recent message ids the estimate remembers. */
export const RECENT_CALLS = 32

/**
 * The token counts of one API call, as the stream's `message.usage` has them. A transcript may
 * hold `null` for a count, which reads as 0.
 */
export interface Usage {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_creation?: {
    ephemeral_5m_input_tokens?: number | null
    ephemeral_1h_input_tokens?: number | null
  } | null
}

/** One API call of a run, or a part of one: its message id, model and usage. */
export interface Call {
  /** The message id; absent: counted once, never replaced. */
  id?: string
  model: string
  usage: Usage
  /** The prompt tokens of the message this part belongs to, when `usage` holds none of them. */
  prompt?: number
}

/** The running estimate: its total and the last calls it counted. */
export interface Estimate {
  micros: number
  recent: { id: string; micros: number }[]
}

/** The price entry for `model`, or undefined when no key is a prefix of it. */
function priceFor(model: string): Price | undefined {
  const key = Object.keys(PRICES).filter((prefix) => model.startsWith(prefix))
    .sort((a, b) => b.length - a.length)[0]
  return key === undefined ? undefined : PRICES[key]
}

/** The token counts of a call, read as the old engine's `session-cost.ts` read them. */
export function callTokens(usage: Usage) {
  const split = usage.cache_creation
  const input = usage.input_tokens ?? 0
  const read = usage.cache_read_input_tokens ?? 0
  const write5m = split
    ? split.ephemeral_5m_input_tokens ?? 0
    : usage.cache_creation_input_tokens ?? 0
  const write1h = split ? split.ephemeral_1h_input_tokens ?? 0 : 0
  return {
    input,
    output: usage.output_tokens ?? 0,
    read,
    write5m,
    write1h,
    prompt: input + read + write5m + write1h,
  }
}

/**
 * One call's cost in whole micro-dollars, or null for a model with no price: an unknown model is
 * unpriced, never free. The arithmetic is the old engine's step for step (each part in dollars,
 * summed, then rounded), so a transcript import stores the same `cost_micros` it did: summing
 * micro-dollars first ends one micro apart on some calls.
 */
export function callCost(model: string, usage: Usage, prompt?: number): number | null {
  const listed = priceFor(model)
  if (!listed) return null
  const t = callTokens(usage)
  prompt ??= t.prompt
  const rates: Rates = listed.longPrompt && prompt > listed.longPrompt.over
    ? listed.longPrompt
    : listed
  const dollars = (t.read * rates.cacheRead) / 1_000_000 +
    (t.write5m * rates.input * CACHE_WRITE_5M + t.write1h * rates.input * CACHE_WRITE_1H) /
      1_000_000 +
    (t.output * rates.output) / 1_000_000 +
    (t.input * rates.input) / 1_000_000
  return Math.round(dollars * 1_000_000)
}

/** One call's cost in whole micro-dollars; 0 for a model with no price, as a run's estimate. */
export function callMicros(model: string, usage: Usage, prompt?: number): number {
  return callCost(model, usage, prompt) ?? 0
}

/** The estimate after one more stream line of a call: a repeated id replaces its earlier cost. */
export function addCall(estimate: Estimate, call: Call): Estimate {
  const micros = callMicros(call.model, call.usage, call.prompt)
  if (call.id === undefined) return { ...estimate, micros: estimate.micros + micros }
  const seen = estimate.recent.find((entry) => entry.id === call.id)
  const others = estimate.recent.filter((entry) => entry.id !== call.id)
  return {
    micros: estimate.micros - (seen?.micros ?? 0) + micros,
    recent: [...others, { id: call.id, micros }].slice(-RECENT_CALLS),
  }
}
