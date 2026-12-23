import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { addCall, callCost, callMicros, type Estimate, RECENT_CALLS } from "./cost.ts"

const empty: Estimate = { micros: 0, recent: [] }
const opus = (id: string, output: number) => ({
  id,
  model: `claude-opus-5-5`,
  usage: { output_tokens: output },
})

Deno.test(`an API call written over two lines counts once`, () => {
  const once = [opus(`a`, 1_000_000), opus(`a`, 1_000_000)].reduce(addCall, empty)
  expect(once.micros).toBe(20_000_000)
  const two = [opus(`a`, 1_000_000), opus(`b`, 500_000)].reduce(addCall, empty)
  expect(two.micros).toBe(30_000_000)
})

Deno.test(`a repeated call takes its latest usage, not the sum`, () => {
  const grown = [opus(`a`, 100), opus(`a`, 1_000_000)].reduce(addCall, empty)
  expect(grown.micros).toBe(20_000_000)
})

Deno.test(`a call with no id is added each time and leaves the remembered calls alone`, () => {
  const known = [opus(`a`, 100)].reduce(addCall, empty)
  const estimate = { model: `claude-opus-5-5`, usage: { output_tokens: 50 } }
  const added = [estimate, estimate].reduce(addCall, known)
  expect(added.micros).toBe(2000 + 2 * 1000)
  expect(added.recent).toEqual(known.recent)
})

Deno.test(`the estimate remembers at most the last calls`, () => {
  const many = Array.from({ length: RECENT_CALLS * 3 }, (_, i) => opus(`m${i}`, 1)).reduce(
    addCall,
    empty,
  )
  expect(many.recent.length).toBe(RECENT_CALLS)
  expect(many.micros).toBe(RECENT_CALLS * 3 * 20)
})

Deno.test(`the longest price prefix wins and an unknown model costs nothing`, () => {
  // Opus 5.5 is $20 per million output tokens, Opus 5 is $25.
  expect(callMicros(`claude-opus-5-5-20261001`, { output_tokens: 1_000_000 })).toBe(20_000_000)
  expect(callMicros(`claude-opus-5`, { output_tokens: 1_000_000 })).toBe(25_000_000)
  expect(callMicros(`gpt-x`, { output_tokens: 1_000_000 })).toBe(0)
})

Deno.test(`Opus 5.6 and Sonnet 5.6 have their own prices, not those of Opus 5 and Sonnet 5`, () => {
  const million = { input_tokens: 1_000_000, output_tokens: 1_000_000 }
  const cached = { cache_read_input_tokens: 1_000_000 }
  expect(callMicros(`claude-opus-5-6`, million)).toBe(24_000_000)
  expect(callMicros(`claude-opus-5-6`, cached)).toBe(200_000)
  expect(callMicros(`claude-sonnet-5-6`, million)).toBe(12_000_000)
  expect(callMicros(`claude-sonnet-5-6`, cached)).toBe(100_000)
})

Deno.test(`Fable 5.2 has its own price, and Fable 5.1 keeps its own`, () => {
  const million = { input_tokens: 1_000_000, output_tokens: 1_000_000 }
  const cached = { cache_read_input_tokens: 1_000_000 }
  // Fable 5.2 is $8 in, $40 out and $0.20 a cache read; Fable 5.1 is $10, $50 and $0.25.
  expect(callMicros(`claude-fable-5-2-20261201`, million)).toBe(48_000_000)
  expect(callMicros(`claude-fable-5-2`, cached)).toBe(200_000)
  expect(callMicros(`claude-fable-5-1`, million)).toBe(60_000_000)
  expect(callMicros(`claude-fable-5-1`, cached)).toBe(250_000)
})

Deno.test(`each Gemini 4 tier is priced, whatever its effort suffix`, () => {
  const call = {
    input_tokens: 1_000_000,
    output_tokens: 1_000_000,
    cache_read_input_tokens: 1_000_000,
  }
  // Carbon $4 + $20 + $0.20, Neon $3 + $15 + $0.15, Helium/Hydrogen $1.50 + $7.50 + $0.075.
  expect(callCost(`gemini-4-carbon-medium`, call)).toBe(24_200_000)
  expect(callCost(`gemini-4-neon-high`, call)).toBe(18_150_000)
  expect(callCost(`gemini-helium-medium`, call)).toBe(9_075_000)
  expect(callCost(`gemini-4-hydrogen-low`, call)).toBe(9_075_000)
})

Deno.test(`cache writes and a long Haiku prompt use their own rates`, () => {
  // 1M input at $4, 1M 5-minute cache writes at 1.25 x $4, 1M 1-hour writes at 2 x $4.
  expect(callMicros(`claude-opus-5-5`, {
    input_tokens: 1_000_000,
    cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 1_000_000 },
  })).toBe(17_000_000)
  // Over 100K prompt tokens, Haiku 5.5's input costs $0.50 per million instead of $0.10.
  expect(callMicros(`claude-haiku-5-5`, { input_tokens: 200_000 })).toBe(100_000)
  expect(callMicros(`claude-haiku-5-5`, { input_tokens: 100_000 })).toBe(10_000)
})

Deno.test(`GPT-6.3 Astra has its own price, and its long-context rates over 272K`, () => {
  const call = (input: number) => ({
    input_tokens: input,
    output_tokens: 100_000,
    cache_read_input_tokens: 100_000,
  })
  // A 272,000-token prompt (input plus cache reads): 172K x $8 + 100K x $40 + 100K x $0.40.
  expect(callMicros(`gpt-6.3-astra`, call(172_000))).toBe(5_416_000)
  // One token more: 172,001 x $16 + 100K x $60 + 100K x $0.80.
  expect(callMicros(`gpt-6.3-astra`, call(172_001))).toBe(8_832_016)
})

Deno.test(`a call costs what the old engine stored, rounded after summing dollars`, () => {
  // Summing micro-dollars first gives 154,410 for this call; the old engine stored 154,409.
  expect(callCost(`claude-opus-5`, {
    input_tokens: 25,
    output_tokens: 1564,
    cache_read_input_tokens: 181_754,
    cache_creation: { ephemeral_5m_input_tokens: 2110, ephemeral_1h_input_tokens: 1112 },
  })).toBe(154_409)
  // Without the split, every cache write is a 5-minute one.
  expect(callCost(`claude-opus-5-5`, { cache_creation_input_tokens: 1_000_000 })).toBe(5_000_000)
})

Deno.test(`an unknown model's call has no cost at all, not a zero one`, () => {
  expect(callCost(`gpt-x`, { output_tokens: 1_000_000 })).toBe(null)
  expect(callCost(`claude-opus-5-5`, {})).toBe(0)
})
