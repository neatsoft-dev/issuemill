import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { readDenialReasons } from "./denial-reasons.ts"
import { CHUNK_BYTES } from "./stream.ts"
import { fakeFiles } from "./testing/fake-files.ts"

const EVENTS = `/runs/r1/events.jsonl`

const DONT_ASK =
  `Permission to use Bash has been denied because Claude Code is running in don't ask ` +
  `mode. IMPORTANT: You *may* attempt to accomplish this action using other tools.`

/** A `user` event holding one tool result, as Claude Code writes it. */
const toolResult = (id: string, content: unknown, isError = true) =>
  JSON.stringify({
    type: `user`,
    message: {
      role: `user`,
      content: [{ type: `tool_result`, content, is_error: isError, tool_use_id: id }],
    },
  })

async function reasons(lines: string[], ids: string[]) {
  const files = fakeFiles()
  files.append(EVENTS, `${lines.join(`\n`)}\n`)
  const size = files.files.get(EVENTS)!.length
  return { found: await readDenialReasons(files, EVENTS, size, new Set(ids)), files }
}

Deno.test(`a refused call's reason is its error result's text before the CLI's advice`, async () => {
  const { found } = await reasons([
    `not json`,
    toolResult(`toolu_1`, DONT_ASK),
    toolResult(`toolu_2`, [{
      type: `text`,
      text: `PreToolUse:Bash hook error: blocked GH_TOKEN=s1`,
    }]),
    toolResult(`toolu_3`, `fine`, false),
    toolResult(`toolu_other`, `not asked for`),
  ], [`toolu_1`, `toolu_2`, `toolu_3`])
  expect(Object.fromEntries(found)).toEqual({
    toolu_1:
      `Permission to use Bash has been denied because Claude Code is running in don't ask mode.`,
    toolu_2: `PreToolUse:Bash hook error: blocked GH_TOKEN=<REDACTED>`,
  })
})

Deno.test(`a call with two error results keeps the first one's reason`, async () => {
  const { found } = await reasons([
    toolResult(`toolu_1`, `PreToolUse:Bash hook error: first`),
    toolResult(`toolu_1`, `PreToolUse:Bash hook error: second`),
  ], [`toolu_1`])
  expect(found.get(`toolu_1`)).toBe(`PreToolUse:Bash hook error: first`)
})

const filler = JSON.stringify({ type: `assistant`, message: { content: [`x`.repeat(1000)] } })
const moreThanAChunk = Array.from(
  { length: Math.ceil(CHUNK_BYTES / filler.length) + 1 },
  () => filler,
)

Deno.test(`a refusal reason is found in a later chunk of a large events file`, async () => {
  const { found, files } = await reasons(
    [...moreThanAChunk, toolResult(`toolu_1`, DONT_ASK)],
    [`toolu_1`],
  )
  expect(found.get(`toolu_1`)).toContain(`don't ask mode`)
  expect(files.reads.length).toBeGreaterThan(1)
})

Deno.test(`reading stops once every refused call has its reason`, async () => {
  const { found, files } = await reasons(
    [toolResult(`toolu_1`, DONT_ASK), ...moreThanAChunk],
    [`toolu_1`],
  )
  expect(found.size).toBe(1)
  expect(files.reads).toHaveLength(1)
})

Deno.test(`a failed read keeps the reasons found before it`, async () => {
  for (const goodReads of [0, 1]) {
    const lines = [
      toolResult(`toolu_1`, DONT_ASK),
      ...moreThanAChunk,
      toolResult(`toolu_2`, DONT_ASK),
    ]
    const files = fakeFiles()
    files.append(EVENTS, `${lines.join(`\n`)}\n`)
    const size = files.files.get(EVENTS)!.length
    const readFrom = files.readFrom
    files.readFrom = (path, offset, length) =>
      files.reads.length < goodReads
        ? readFrom(path, offset, length)
        : Promise.reject(new Error(`EIO`))
    const found = await readDenialReasons(files, EVENTS, size, new Set([`toolu_1`, `toolu_2`]))
    expect([...found.keys()]).toEqual(goodReads ? [`toolu_1`] : [])
  }
})

Deno.test(`a missing events file gives no reasons`, async () => {
  const files = fakeFiles()
  expect((await readDenialReasons(files, EVENTS, 100, new Set([`toolu_1`]))).size).toBe(0)
})
