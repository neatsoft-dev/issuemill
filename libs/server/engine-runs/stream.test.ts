import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { addCall } from "./cost.ts"
import {
  ACTIVITY_MAX,
  CHUNK_BYTES,
  readEvents,
  splitChunk,
  type StreamFacts,
  toStreamState,
} from "./stream.ts"
import {
  RATE_LIMIT_LINE,
  rateLimitLine,
  resultLine,
  SESSION_RESETS_AT,
  spendLine,
  WEEKLY_ONLY_LINE,
  WEEKLY_RESETS_AT,
} from "./testing/sample.ts"
import { parseObservedAt } from "./usage.ts"

const assistant = (content: unknown[]) =>
  JSON.stringify({ type: `assistant`, message: { content } })

Deno.test(`readEvents logs tool descriptions, never commands`, () => {
  const facts = readEvents([
    assistant([
      { type: `text`, text: `Reading the issue.` },
      {
        type: `tool_use`,
        name: `Bash`,
        input: { command: `curl -H "Authorization: secret"`, description: `Fetch issue` },
      },
      { type: `tool_use`, name: `Read`, input: { file_path: `/work/a.ts` } },
      { type: `tool_use`, name: `Bash`, input: { command: `cat ~/.env` } },
    ]),
    `not json`,
  ])
  expect(facts.tools).toEqual([`Bash: Fetch issue`, `Read: /work/a.ts`, `Bash`])
  expect(facts.activity).toBe(`Reading the issue.`)
  expect(JSON.stringify(facts)).not.toContain(`secret`)
})

Deno.test(`readEvents keeps the last words, cut to their limit`, () => {
  const long = `x`.repeat(ACTIVITY_MAX + 50)
  const facts = readEvents([
    assistant([{ type: `text`, text: `first` }]),
    assistant([
      { type: `text`, text: long },
      { type: `text`, text: `   ` },
    ]),
  ])
  expect(facts.activity).toBe(`x`.repeat(ACTIVITY_MAX))
})

Deno.test(`readEvents takes the last result event and the API calls`, () => {
  const facts = readEvents([
    spendLine(`a`, 10),
    resultLine({ total_cost_usd: 1 }),
    resultLine({ total_cost_usd: 0.25, num_turns: 4 }),
  ])
  expect(facts.calls.map((call) => call.id)).toEqual([`a`])
  expect(facts.outcome?.costMicros).toBe(250_000)
  expect(facts.outcome?.turns).toBe(4)
})

Deno.test(`readEvents skips lines of a shape it does not read`, () => {
  const facts = readEvents([
    `{"type":"result"}`,
    `{"type":"result","subtype":"success","total_cost_usd":-1}`,
    `{"type":"assistant","message":{"id":"a","usage":{"output_tokens":-5}}}`,
    `{"type":"assistant","message":{"content":[{"type":"tool_use","name":""}]}}`,
    `[1,2]`,
    `{"type":`,
    `null`,
    ``,
  ])
  expect(facts).toEqual({ tools: [], activity: null, calls: [], outcome: null, limits: null })
})

Deno.test(`a real rate_limit_event reads as the session and weekly percent with their resets`, () => {
  expect(readEvents([RATE_LIMIT_LINE]).limits).toEqual({
    session: { percent: 5, resetsAt: SESSION_RESETS_AT },
    weekly: { percent: 27, resetsAt: WEEKLY_RESETS_AT },
  })
})

Deno.test(`a rate_limit_event without the five-hour window reads the week alone`, () => {
  expect(readEvents([WEEKLY_ONLY_LINE]).limits).toEqual({
    session: null,
    weekly: { percent: 27, resetsAt: WEEKLY_RESETS_AT },
  })
})

Deno.test(`the last rate_limit_event of a read wins, rounded to whole percent`, () => {
  // 0.29 * 100 is 28.999…: rounded, not cut.
  const facts = readEvents([RATE_LIMIT_LINE, spendLine(`a`, 1), rateLimitLine(0.29)])
  expect(facts.limits?.session?.percent).toBe(29)
  expect(facts.calls).toHaveLength(1)
})

Deno.test(`a rate_limit_event with no window or a bad one is no reading`, () => {
  const facts = readEvents([
    `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}`,
    rateLimitLine(-0.1),
    `{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.1}}}}`,
  ])
  expect(facts.limits).toBeNull()
})

const datedRateLimit = (fraction: number, extra: Record<string, unknown>) =>
  JSON.stringify({
    ...extra,
    type: `rate_limit_event`,
    rate_limit_info: {
      unifiedWindows: {
        five_hour: { utilization: fraction, resetsAt: SESSION_RESETS_AT.getTime() / 1000 },
      },
    },
  })

Deno.test(`parseObservedAt accepts ISO-8601 with timezone and rejects invalid timestamps`, () => {
  expect(parseObservedAt(`2026-12-06T16:13:07.773Z`))
    .toEqual(new Date(`2026-12-06T16:13:07.773Z`))
  expect(parseObservedAt(`2026-12-06T23:13:07+07:00`))
    .toEqual(new Date(`2026-12-06T16:13:07.000Z`))
  expect(parseObservedAt(`2024-02-29T00:00:00Z`))
    .toEqual(new Date(`2024-02-29T00:00:00.000Z`))
  for (
    const bad of [
      undefined,
      null,
      123456,
      ``,
      `2026-12-06`,
      `2026-12-06T16:13:07`,
      `2026-02-30T00:00:00Z`,
      `2026-02-29T00:00:00Z`,
      `2026-13-01T00:00:00Z`,
      `2026-12-06T25:00:00Z`,
      `2026-12-06T16:13:07+24:00`,
      `garbage`,
      `2026-12-06T16:13:07.` + `0`.repeat(100_000) + `Z`,
    ]
  ) {
    expect(parseObservedAt(bad)).toBeNull()
  }
})

Deno.test(`readEvents prefers timestamp over written_at and picks newest dated over undated`, () => {
  const older = datedRateLimit(0.1, { timestamp: `2026-12-06T10:00:00Z` })
  const newer = datedRateLimit(0.4, {
    timestamp: `bad`,
    written_at: `2026-12-06T12:00:00Z`,
  })
  const undated = datedRateLimit(0.9, {})
  const both = datedRateLimit(0.55, {
    timestamp: `2026-12-06T13:00:00Z`,
    written_at: `2026-12-06T11:00:00Z`,
  })
  const delayedAfterNewer = readEvents([newer, older, undated])
  expect(delayedAfterNewer.limits?.session?.percent).toBe(40)
  expect(delayedAfterNewer.limitsAt).toEqual(new Date(`2026-12-06T12:00:00.000Z`))

  const datedAfterUndated = readEvents([undated, both])
  expect(datedAfterUndated.limits?.session?.percent).toBe(55)
  expect(datedAfterUndated.limitsAt).toEqual(new Date(`2026-12-06T13:00:00.000Z`))

  const bothUndated = readEvents([datedRateLimit(0.2, {}), undated])
  expect(bothUndated.limits?.session?.percent).toBe(90)
  expect(bothUndated.limitsAt).toBeNull()
})

/** One assistant line of an API call, its usage holding the stream's placeholder output. */
const callLine = (content: unknown[], parent: string | null = null, id = `msg_1`) =>
  JSON.stringify({
    type: `assistant`,
    parent_tool_use_id: parent,
    message: {
      id,
      model: `claude-opus-5-5`,
      usage: { input_tokens: 100, output_tokens: 2 },
      content,
    },
  })

const thinkingLine = (delta: unknown) =>
  JSON.stringify({ type: `system`, subtype: `thinking_tokens`, estimated_tokens_delta: delta })

/** The output tokens of each estimate, the calls with no message id. */
const estimated = (facts: StreamFacts) =>
  facts.calls.filter((call) => call.id === undefined).map((call) => call.usage.output_tokens)

const text = (length: number) => ({ type: `text`, text: `x`.repeat(length) })

Deno.test(`a call's placeholder output_tokens is not priced`, () => {
  const facts = readEvents([callLine([])])
  expect(facts.calls).toEqual([{
    id: `msg_1`,
    model: `claude-opus-5-5`,
    usage: { input_tokens: 100, output_tokens: 0 },
  }])
})

Deno.test(`text and tool input are estimated at one token per two characters`, () => {
  const input = { command: `ls` }
  const chars = 100 + `Bash`.length + JSON.stringify(input).length
  const facts = readEvents([callLine([text(100), { type: `tool_use`, name: `Bash`, input }])])
  expect(chars).toBe(120)
  expect(estimated(facts)).toEqual([60])
})

Deno.test(`a subagent's line counts one token per character and leaves the pending thinking`, () => {
  const facts = readEvents([thinkingLine(50), callLine([text(100)], `toolu_1`)])
  expect(estimated(facts)).toEqual([100])
  expect(facts.state).toEqual({ thinking: 50 })
})

Deno.test(`lines that share an id add their output and count the usage once`, () => {
  const facts = readEvents([callLine([text(100)]), callLine([text(300)])])
  expect(estimated(facts)).toEqual([50, 150])
  const estimate = facts.calls.reduce(addCall, { micros: 0, recent: [] })
  // 100 input tokens at $4 per million and 200 output tokens at $20 per million.
  expect(estimate.micros).toBe(400 + 4000)
})

Deno.test(`thinking read in one batch is counted once, with its message in the next`, () => {
  const first = readEvents([thinkingLine(50), thinkingLine(30)])
  expect(first.calls).toEqual([])
  expect(first.state).toEqual({ thinking: 80 })
  const saved = toStreamState(JSON.parse(JSON.stringify(first.state)))
  const second = readEvents([callLine([text(100)]), callLine([text(100)])], saved)
  expect(estimated(second)).toEqual([130, 50])
  expect(second.state).toBeUndefined()
})

Deno.test(`a malformed thinking line is skipped`, () => {
  const facts = readEvents([thinkingLine(-5), thinkingLine(`9`), thinkingLine(1.5)])
  expect(facts).toEqual({ tools: [], activity: null, calls: [], outcome: null, limits: null })
})

Deno.test(`toStreamState keeps the pending thinking and refuses a negative count`, () => {
  expect(toStreamState({ thinking: 80 })).toEqual({ thinking: 80 })
  expect(toStreamState({ thinking: -1 })).toBeNull()
  expect(toStreamState({ thinking: 0.5 })).toBeNull()
})

/** One line of a Haiku 5.5 call, whose rates rise over a 100,000-token prompt. */
const haikuLine = (usage: object | undefined, chars: number, parent: string | null = null) =>
  JSON.stringify({
    type: `assistant`,
    parent_tool_use_id: parent,
    message: { id: `msg_1`, model: `claude-haiku-5-5`, usage, content: [text(chars)] },
  })

/** What `lines` add to a run's cost estimate, in micro-dollars. */
const micros = (lines: string[]) =>
  readEvents(lines).calls.reduce(addCall, { micros: 0, recent: [] }).micros

Deno.test(`output is priced at the long rate only over a 100,000-token prompt`, () => {
  // 10,000 output tokens: $0.50 a million up to the limit, $2.50 over it.
  const read = (tokens: number) => haikuLine({ cache_read_input_tokens: tokens }, 20_000)
  expect(micros([read(150_000)])).toBe(7_500 + 25_000)
  expect(micros([read(100_001)])).toBe(5_000 + 25_000)
  expect(micros([read(100_000)])).toBe(1_000 + 5_000)
})

Deno.test(`cache reads and writes count toward the prompt that sets the output rate`, () => {
  const usage = {
    input_tokens: 2,
    cache_read_input_tokens: 40_000,
    cache_creation: { ephemeral_5m_input_tokens: 30_000, ephemeral_1h_input_tokens: 30_000 },
  }
  // Long rates: input $0.50, cache read $0.05, writes $0.625 and $1, output $2.50 a million.
  expect(micros([haikuLine(usage, 20_000)])).toBe(50_751 + 25_000)
})

Deno.test(`a subagent's output over a long prompt is priced at the long rate`, () => {
  const line = haikuLine({ cache_read_input_tokens: 150_000 }, 10_000, `toolu_1`)
  expect(micros([line])).toBe(7_500 + 25_000)
})

Deno.test(`thinking folded into a long-prompt message's output is priced at the long rate`, () => {
  const line = haikuLine({ cache_read_input_tokens: 150_000 }, 10_000)
  expect(micros([thinkingLine(5_000), line])).toBe(7_500 + 25_000)
})

Deno.test(`two lines of one long-prompt message count its usage once and both outputs long`, () => {
  const line = haikuLine({ cache_read_input_tokens: 150_000 }, 10_000)
  expect(micros([line, line])).toBe(7_500 + 2 * 12_500)
})

Deno.test(`output of a line with no usage, or of a model with one rate, keeps its price`, () => {
  expect(micros([haikuLine(undefined, 20_000)])).toBe(5_000)
  // Opus 5.5 has no long rate: 200,000 cache-read tokens and 50 output tokens.
  const usage = { cache_read_input_tokens: 200_000 }
  const message = { id: `msg_1`, model: `claude-opus-5-5`, usage, content: [text(100)] }
  expect(micros([JSON.stringify({ type: `assistant`, message })])).toBe(40_000 + 1_000)
})

/** The stream's first line, which names the run's model. */
const initLine = (model: unknown) => JSON.stringify({ type: `system`, subtype: `init`, model })

Deno.test(`the init line's model is carried with the pending thinking across batches`, () => {
  const saved = (facts: StreamFacts) => toStreamState(JSON.parse(JSON.stringify(facts.state)))
  const first = readEvents([initLine(`claude-opus-5-6`)])
  expect(first.state).toEqual({ model: `claude-opus-5-6` })
  const second = readEvents([thinkingLine(50)], saved(first))
  expect(second.state).toEqual({ model: `claude-opus-5-6`, thinking: 50 })
  const third = readEvents([callLine([text(100)])], saved(second))
  expect(estimated(third)).toEqual([100])
  expect(third.state).toEqual({ model: `claude-opus-5-6` })
})

Deno.test(`an init line with a bad or missing model is skipped`, () => {
  for (const model of [undefined, null, 7, ``, `x`.repeat(201)]) {
    expect(readEvents([initLine(model)]).state).toBeUndefined()
  }
})

const bytes = (text: string) => new TextEncoder().encode(text)

Deno.test(`splitChunk leaves a line still being written for the next read`, () => {
  expect(splitChunk(bytes(`a\nb\nhalf`), false)).toEqual({ lines: [`a`, `b`], consumed: 4 })
  expect(splitChunk(bytes(`half`), false)).toEqual({ lines: [], consumed: 0 })
})

Deno.test(`splitChunk takes the last line too at the end of a run`, () => {
  expect(splitChunk(bytes(`a\nlast`), true)).toEqual({ lines: [`a`, `last`], consumed: 6 })
})

Deno.test(`splitChunk counts the bytes it consumed, not characters`, () => {
  const chunk = splitChunk(bytes(`é\n${`ü`}`), false)
  expect(chunk).toEqual({ lines: [`é`], consumed: 3 })
})

Deno.test(`splitChunk consumes a full chunk with no newline as one line too long to keep`, () => {
  const chunk = splitChunk(new Uint8Array(CHUNK_BYTES).fill(0x61), false)
  expect(chunk).toEqual({ lines: [], consumed: CHUNK_BYTES })
})

Deno.test(`toStreamState reads a saved state and a malformed one as none`, () => {
  const saved = { model: `gemini-4-hydrogen-medium`, lastMessage: `prose` }
  expect(toStreamState(saved)).toEqual(saved)
  expect(toStreamState({})).toEqual({})
  for (const bad of [null, `prose`, 3, [], { lastMessage: `shout` }, { model: 7 }]) {
    expect(toStreamState(bad)).toBeNull()
  }
})
