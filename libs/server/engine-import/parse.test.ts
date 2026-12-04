/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { OUTPUT_LIMIT, parseLines, truncateBytes } from "./parse.ts"

const SINCE = `2026-11-01T00:00:00.000Z`
const AT = `2026-11-02T08:00:00.000Z`

const line = (entry: unknown) => JSON.stringify(entry)

function assistant(values: Record<string, unknown> = {}, message: Record<string, unknown> = {}) {
  return line({
    type: `assistant`,
    uuid: `a-1`,
    timestamp: AT,
    ...values,
    message: {
      role: `assistant`,
      id: `msg-1`,
      model: `claude-opus-5-5`,
      content: [],
      usage: { input_tokens: 1 },
      ...message,
    },
  })
}

Deno.test("broken, blank and non-object lines are skipped, not a reason to fail", () => {
  const batch = parseLines(
    [`{"type":"user"`, ``, `  `, `null`, `42`, `"text"`, `[]`, assistant()],
    SINCE,
  )
  expect(batch.messages.map((message) => message.uuid)).toEqual([`a-1`])
})

Deno.test("an entry whose message is not an object is skipped, where the old engine crashed", () => {
  const entry = (message: unknown) => line({ type: `user`, uuid: `u`, timestamp: AT, message })
  const batch = parseLines([entry(null), entry(`hi`), entry(undefined)], SINCE)
  expect(batch.messages).toEqual([])
  expect(batch.firstAt).toBeUndefined()
})

Deno.test("an entry before import_since, without a time or with a time Postgres would not store, is dropped", () => {
  const times = [
    `2026-10-31T23:59:59.999Z`,
    undefined,
    42,
    `2026-11-02T08:00:00+02:00`,
    `2026-11-02T08:00:00.0001Z`,
    `2026-11-31T08:00:00.000Z`,
    `9999-99-99`,
  ]
  const batch = parseLines(
    times.map((timestamp) => assistant({ timestamp })),
    SINCE,
  )
  expect(batch.messages).toEqual([])
  expect(parseLines([assistant({ timestamp: SINCE })], SINCE).messages).toHaveLength(1)
})

Deno.test("a custom title has no time and is kept, the last one winning", () => {
  const batch = parseLines([
    line({ type: `custom-title`, customTitle: `first` }),
    line({ type: `custom-title`, customTitle: `last` }),
    // Not text: the title before it stays.
    line({ type: `custom-title`, customTitle: 7 }),
  ], `9999`)
  expect(batch.title).toBe(`last`)
  expect(batch.firstAt).toBeUndefined()
})

Deno.test("a PR link keeps its repo and number, and a number out of INT4's range becomes none", () => {
  const pr = (prNumber: unknown, prUrl: unknown = `https://github.com/o/r/pull/1`) =>
    line({ type: `pr-link`, prUrl, prRepository: `o/r`, prNumber, timestamp: AT })
  const batch = parseLines([pr(1), pr(2_147_483_648), pr(1.5), pr(-3), pr(1, 5)], SINCE)
  expect(batch.prs.map((link) => link.number)).toEqual([1, undefined, undefined, -3])
  expect(batch.prs[0]).toEqual({
    url: `https://github.com/o/r/pull/1`,
    repo: `o/r`,
    number: 1,
    at: AT,
  })
  expect(batch.messages).toEqual([])
})

Deno.test("a field the entry can do without, of the wrong kind, reads as missing and keeps the entry", () => {
  const batch = parseLines([
    assistant({ cwd: 1, gitBranch: [], entrypoint: {}, toolUseResult: `x` }, {
      id: 7,
      model: null,
      role: true,
      content: [
        { type: `tool_use`, id: `t-1`, name: 5 },
        { type: `tool_result`, tool_use_id: `t-1`, content: 9 },
      ],
      usage: { input_tokens: 1 },
    }),
  ], SINCE)
  expect(batch.messages).toEqual([{ uuid: `a-1`, at: AT, role: `assistant` }])
  expect(batch).toMatchObject({ cwd: undefined, gitBranch: undefined, entrypoint: undefined })
  expect(batch.calls.size).toBe(0)
  expect(batch.toolUses).toEqual([{ id: `t-1`, name: ``, input: `null`, at: AT }])
  expect(batch.toolResults).toEqual([{ id: `t-1`, at: AT, isError: false, output: `` }])
})

Deno.test("a message takes the first place fields and spans its first and last time", () => {
  const user = (timestamp: string, values: Record<string, unknown>) =>
    line({ type: `user`, uuid: timestamp, timestamp, message: { content: `hi` }, ...values })
  const batch = parseLines([
    user(`2026-11-02T08:00:00.000Z`, { cwd: `/a`, gitBranch: 5 }),
    user(`2026-11-02T08:01:00.000Z`, { cwd: `/b`, gitBranch: `main`, entrypoint: `cli` }),
    line({ type: `system`, timestamp: `2026-11-02T09:00:00.000Z` }),
  ], SINCE)
  expect(batch).toMatchObject({
    cwd: `/a`,
    gitBranch: `main`,
    entrypoint: `cli`,
    firstAt: `2026-11-02T08:00:00.000Z`,
    lastAt: `2026-11-02T08:01:00.000Z`,
  })
  // No role in the message: the entry's type stands in.
  expect(batch.messages[0].role).toBe(`user`)
})

Deno.test("a message's text joins its text blocks, and has none without them", () => {
  const texts = [
    [{ type: `text`, text: `a` }, { type: `tool_use`, id: `t` }, { type: `text`, text: `b` }],
    [{ type: `thinking`, thinking: `x` }],
    ``,
    `plain`,
    [null, { type: `text`, text: 3 }],
  ].map((content) => parseLines([assistant({}, { content })], SINCE).messages[0].text)
  expect(texts).toEqual([`a\nb`, undefined, undefined, `plain`, undefined])
})

Deno.test("an API call is counted once per message id, the last line's usage winning", () => {
  const batch = parseLines([
    assistant({ uuid: `a-1` }, { usage: { output_tokens: 1 } }),
    assistant({ uuid: `a-2`, timestamp: `2026-11-02T08:00:01.000Z` }, {
      usage: { output_tokens: 9 },
    }),
  ], SINCE)
  expect(batch.messages).toHaveLength(2)
  expect([...batch.calls]).toEqual([[`msg-1`, {
    at: `2026-11-02T08:00:01.000Z`,
    model: `claude-opus-5-5`,
    usage: { output_tokens: 9 },
  }]])
})

Deno.test("messages, calls and tool uses carry their line's sessionId", () => {
  const batch = parseLines([
    assistant({ uuid: `a-1`, sessionId: `s-1` }, {
      id: `msg-1`,
      content: [{ type: `tool_use`, id: `t-1`, name: `Bash` }],
    }),
    assistant({ uuid: `a-2`, sessionId: 7 }, { id: `msg-2` }),
  ], SINCE)
  expect(batch.messages.map((message) => message.sessionId)).toEqual([`s-1`, undefined])
  expect([...batch.calls].map(([id, call]) => [id, call.sessionId])).toEqual([
    [`msg-1`, `s-1`],
    [`msg-2`, undefined],
  ])
  expect(batch.toolUses.map((use) => use.sessionId)).toEqual([`s-1`])
})

Deno.test("a call without an id, a model, or with a synthetic model or bad usage is not a call", () => {
  const usages = [
    { input_tokens: -1 },
    { input_tokens: 1.5 },
    { input_tokens: `1` },
    { output_tokens: 2 ** 53 },
    { cache_creation: { ephemeral_5m_input_tokens: -2 } },
    null,
    `usage`,
  ]
  const lines = [
    ...usages.map((usage) => assistant({}, { usage })),
    assistant({}, { id: undefined }),
    assistant({}, { model: undefined }),
    assistant({}, { model: `<synthetic>` }),
  ]
  const batch = parseLines(lines, SINCE)
  expect(batch.calls.size).toBe(0)
  expect(batch.messages).toHaveLength(lines.length)
  const fine = parseLines([assistant({}, {
    usage: { input_tokens: null, cache_creation: null, server_tool_use: { web: 1 } },
  })], SINCE)
  expect(fine.calls.size).toBe(1)
})

Deno.test("tool uses keep their input as JSON, and results their error, output and resumed agent", () => {
  const batch = parseLines([
    assistant({}, {
      content: [
        { type: `tool_use`, id: `t-1`, name: `Bash`, input: { command: `ls` } },
        { type: `tool_use`, id: `t-2` },
        { type: `tool_use`, name: `no id` },
      ],
    }),
    line({
      type: `user`,
      uuid: `u-1`,
      timestamp: AT,
      message: {
        content: [
          {
            type: `tool_result`,
            tool_use_id: `t-1`,
            is_error: true,
            content: [{ type: `text`, text: `x` }],
          },
          { type: `tool_result`, tool_use_id: `t-2`, is_error: `yes`, content: `ok` },
          { type: `tool_result`, content: `no id` },
        ],
      },
      toolUseResult: { resumedAgentId: `a7` },
    }),
  ], SINCE)
  expect(batch.toolUses).toEqual([
    { id: `t-1`, name: `Bash`, input: `{"command":"ls"}`, at: AT },
    { id: `t-2`, name: ``, input: `null`, at: AT },
  ])
  expect(batch.toolResults).toEqual([
    { id: `t-1`, at: AT, isError: true, output: `x`, resumedAgentId: `a7` },
    { id: `t-2`, at: AT, isError: false, output: `ok`, resumedAgentId: `a7` },
  ])
})

Deno.test("tool output is cut to 16 KiB of UTF-8, a character cut in half becoming U+FFFD", () => {
  expect(truncateBytes(`abc`, 2)).toBe(`ab`)
  expect(truncateBytes(`aé`, 2)).toBe(`a�`)
  const long = `a${`é`.repeat(OUTPUT_LIMIT)}`
  const cut = truncateBytes(long)
  expect(new TextEncoder().encode(cut).length).toBeLessThanOrEqual(OUTPUT_LIMIT + 2)
  expect(cut.endsWith(`é�`)).toBe(true)
  expect(cut.length).toBe(1 + (OUTPUT_LIMIT - 1 - 1) / 2 + 1)
})
