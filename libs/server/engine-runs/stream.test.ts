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
