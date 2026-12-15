import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { Provider, RunMode } from "@domain/engine"
import { codexAgent } from "./agent.ts"
import { RESULT_JSON_SCHEMA } from "./answer.ts"
import {
  CODEX_ANSWER_SCHEMA,
  codexArgs,
  codexModel,
  findSessionFile,
  readCodexEvents,
  readCodexLimits,
  readCodexRefusal,
  readCodexSignIn,
  readTokenCount,
  SESSION_TAIL_BYTES,
  toml,
} from "./codex.ts"
import { callCost } from "./cost.ts"
import { childEnv, GH_SHIM_DIR } from "./lifecycle.ts"
import { accountHost as host } from "./testing/account-host.ts"
import { fakeFiles } from "./testing/fake-files.ts"
import { ANSWER, RUN } from "./testing/sample.ts"

const CODEX_RUN = { ...RUN, provider: Provider.Codex, mode: RunMode.Write }
const PATHS = {
  dir: `/state/runs/id`,
  stopFlag: `/state/runs/id/stop`,
  messages: `/state/runs/id/messages`,
}
const HOME = `/home/owner`
const THREAD = `0199a213-81c0-7800-8aa1-bbab2a035a53`

/** The `codex exec --json` sample of Codex's docs, its lines as they print. */
const SAMPLE = [
  `{"type":"thread.started","thread_id":"${THREAD}"}`,
  `{"type":"turn.started"}`,
  `{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","status":"in_progress"}}`,
  `{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"Repo contains docs, sdk, and examples directories."}}`,
  `{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122,"reasoning_output_tokens":0}}`,
]

const completed = (item: Record<string, unknown>) =>
  JSON.stringify({ type: `item.completed`, item: { id: `item_9`, ...item } })
const message = (text: string) => completed({ type: `agent_message`, text })
const turn = (input: number, cached: number, output: number) =>
  JSON.stringify({
    type: `turn.completed`,
    usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output },
  })

Deno.test(`the docs' sample reads as one priced call under the run's id and its message`, () => {
  const facts = readCodexEvents(SAMPLE, CODEX_RUN)
  expect(facts.activity).toBe(`Repo contains docs, sdk, and examples directories.`)
  expect(facts.tools).toEqual([])
  const usage = { input_tokens: 315, cache_read_input_tokens: 24448, output_tokens: 122 }
  expect(facts.calls).toEqual([{ id: RUN.id, model: `gpt-6.1-terra`, usage }])
  // 315 × $1 + 24,448 × $0.05 + 122 × $5 per million tokens.
  expect(callCost(`gpt-6.1-terra`, usage)).toBe(2147)
  expect(facts.limits).toBeNull()
  expect(facts.outcome?.result).toEqual({
    subtype: `success`,
    answer_error: `the last message is no JSON answer`,
  })
})

Deno.test(`a tool line names the tool and a path, never a command or an argument`, () => {
  const facts = readCodexEvents([
    completed({
      type: `command_execution`,
      command: `echo fake-secret`,
    }),
    completed({ type: `file_change`, changes: [{ path: `/work/a.ts`, kind: `update` }] }),
    completed({ type: `mcp_tool_call`, server: `github`, tool: `create_issue`, arguments: `fake` }),
    completed({ type: `collab_tool_call`, tool: `spawn_agent`, prompt: `fake-secret` }),
    completed({ type: `collab_tool_call`, tool: `send_input`, prompt: `fake-secret` }),
    completed({ type: `web_search`, query: `fake-secret` }),
    completed({ type: `reasoning`, text: `fake-secret` }),
  ], CODEX_RUN)
  expect(facts.tools).toEqual([
    `Shell`,
    `Edit: /work/a.ts`,
    `MCP: github/create_issue`,
    `Agent`,
    `Web search`,
  ])
  expect(JSON.stringify(facts)).not.toContain(`fake-secret`)
})

Deno.test(`a JSON message is the run's answer at once, and its summary the activity`, () => {
  const facts = readCodexEvents([message(JSON.stringify(ANSWER))], CODEX_RUN)
  expect(facts.outcome?.result).toEqual({ ...ANSWER, subtype: `success` })
  expect(facts.outcome?.costMicros).toBeNull()
  expect(facts.activity).toBe(ANSWER.summary)
  // Its turn's end in the next batch keeps it: only a turn that ended on prose has no answer.
  expect(readCodexEvents([turn(10, 0, 5)], CODEX_RUN).outcome).toBeNull()
  const after = readCodexEvents([message(JSON.stringify(ANSWER)), turn(10, 0, 5)], CODEX_RUN)
  expect(after.outcome?.result).toEqual({ ...ANSWER, subtype: `success` })
})

/** The outcome of the second of two batches, read with the state the first one left. */
const secondOutcome = (first: string[], second: string[]) =>
  readCodexEvents(second, CODEX_RUN, readCodexEvents(first, CODEX_RUN).state).outcome

Deno.test(`a turn ending in the next batch after a prose message has no answer`, () => {
  expect(secondOutcome([message(`Done, I think.`)], [turn(10, 0, 5)])?.result).toEqual({
    subtype: `success`,
    answer_error: `the last message is no JSON answer`,
  })
})

Deno.test(`a turn ending in the next batch after the answer keeps that answer`, () => {
  expect(secondOutcome([message(JSON.stringify(ANSWER))], [turn(10, 0, 5)])).toBeNull()
})

Deno.test(`an answer in the next batch after prose is no missing answer`, () => {
  const outcome = secondOutcome([message(`Working.`)], [
    message(JSON.stringify(ANSWER)),
    turn(1, 0, 1),
  ])
  expect(outcome?.result).toEqual({ ...ANSWER, subtype: `success` })
})

Deno.test(`a turn ending in the next batch after no message at all has no outcome`, () => {
  expect(secondOutcome([], [turn(10, 0, 5)])).toBeNull()
})

Deno.test(`a failed turn or a stream error is a failed outcome with its message`, () => {
  const failed = readCodexEvents(
    [JSON.stringify({ type: `turn.failed`, error: { message: `model overloaded` } })],
    CODEX_RUN,
  )
  expect(failed.outcome?.result).toEqual({
    subtype: `error_during_execution`,
    error: `model overloaded`,
  })
  const error = readCodexEvents([JSON.stringify({ type: `error`, message: `stream lost` })], RUN)
  expect(error.outcome?.result?.subtype).toBe(`error_during_execution`)
})

Deno.test(`lines that are no JSON or no known event are skipped`, () => {
  const facts = readCodexEvents([`{not json`, ``, `{"type":"turn.started"}`, `[1]`], CODEX_RUN)
  expect(facts).toEqual({ tools: [], activity: null, calls: [], outcome: null, limits: null })
})

Deno.test(`a failure in the usage limit's words is a refusal until a turn completes`, () => {
  const limit = JSON.stringify({
    type: `turn.failed`,
    error: { message: `You've hit your usage limit. Try again later.` },
  })
  expect(readCodexRefusal([limit])).toEqual({ resetsAt: null, weeklyReset: null })
  expect(readCodexRefusal([JSON.stringify({ type: `error`, message: `usage limit reached` })]))
    .not.toBeNull()
  expect(readCodexRefusal([limit, turn(1, 0, 1)])).toBeNull()
  const other = JSON.stringify({ type: `turn.failed`, error: { message: `model overloaded` } })
  expect(readCodexRefusal([other])).toBeNull()
})

Deno.test(`the command line runs codex exec with the run's model, effort, schema and hooks`, () => {
  const args = codexArgs({ ...CODEX_RUN, model: `opus`, effort: `max` }, PATHS)
  expect(args.slice(0, 7)).toEqual([
    `codex`,
    `exec`,
    `--json`,
    `-m`,
    `gpt-6.3-astra`,
    `-c`,
    `model_reasoning_effort="xhigh"`,
  ])
  expect(args.slice(7, 9)).toEqual([`-c`, `features.hooks=true`])
  expect(args[9]).toBe(`-c`)
  expect(args[10]).toMatch(
    /^hooks=\{PostToolUse = \[\{matcher = "\*", hooks = \[\{type = "command"/,
  )
  expect(args[10]).toContain(`f='/state/runs/id/stop'`)
  expect(args.slice(11)).toEqual([
    `--dangerously-bypass-hook-trust`,
    `--output-schema`,
    `/state/runs/id/answer-schema.json`,
    `--dangerously-bypass-approvals-and-sandbox`,
    `-`,
  ])
  expect(codexAgent.runFiles(PATHS)).toEqual([
    { path: `/state/runs/id/answer-schema.json`, text: JSON.stringify(CODEX_ANSWER_SCHEMA) },
  ])
})

/** Every object schema inside `schema`, the root included, with its path. */
function objects(schema: unknown, path = `$`): [string, Record<string, unknown>][] {
  if (schema === null || typeof schema !== `object`) return []
  const node = schema as Record<string, unknown>
  const own: [string, Record<string, unknown>][] = node.type === `object` ? [[path, node]] : []
  const props = Object.entries((node.properties ?? {}) as Record<string, unknown>)
  return [
    ...own,
    ...props.flatMap(([key, value]) => objects(value, `${path}.${key}`)),
    ...objects(node.items, `${path}[]`),
    ...((node.anyOf ?? []) as unknown[]).flatMap((branch, i) => objects(branch, `${path}|${i}`)),
  ]
}

Deno.test(`every object in Codex's schema lists all its properties as required and no others`, () => {
  const found = objects(CODEX_ANSWER_SCHEMA)
  expect(found.length).toBeGreaterThan(5)
  for (const [path, node] of found) {
    expect({ path, extra: node.additionalProperties }).toEqual({ path, extra: false })
    expect({ path, required: node.required }).toEqual({
      path,
      required: Object.keys(node.properties as object),
    })
  }
})

Deno.test(`Codex's schema gives every value a type and keeps an optional field as or-null`, () => {
  const text = JSON.stringify(CODEX_ANSWER_SCHEMA)
  expect(text).not.toContain(`{}`)
  const props = (CODEX_ANSWER_SCHEMA as { properties: Record<string, { anyOf?: unknown[] }> })
    .properties
  for (const key of [`merge`, `order`, `relations`, `waits_on`, `watch`]) {
    expect(props[key].anyOf).toContainEqual({ type: `null` })
  }
  // A field that was required already keeps its shape.
  expect(props.summary).toEqual({ type: `string` })
})

Deno.test(`the schema Claude Code gets keeps its optional fields optional`, () => {
  const schema = RESULT_JSON_SCHEMA as { required: string[]; additionalProperties?: unknown }
  expect(schema.required).not.toContain(`merge`)
  expect(schema.additionalProperties).toBeUndefined()
})

Deno.test(`an answer with a __proto__ key is read as an outcome, never a throw`, () => {
  const text = `{"__proto__":{"a":1},${JSON.stringify(ANSWER).slice(1)}`
  const facts = readCodexEvents([message(text)], CODEX_RUN)
  expect(facts.outcome?.result).toMatchObject({ ...ANSWER, subtype: `success` })
})

Deno.test(`a null Codex writes for an optional field is dropped before the answer is checked`, () => {
  const answer = {
    ...ANSWER,
    status: `parked`,
    merge: [{ pr: `o/r#1`, head: `abc`, after: null }],
    watch: null,
    order: null,
    relations: [{ from: `a`, to: `b`, kind: `blocked_by`, reason: null }],
    waits_on: null,
  }
  const facts = readCodexEvents([message(JSON.stringify(answer))], CODEX_RUN)
  expect(facts.outcome?.result).toEqual({
    ...ANSWER,
    status: `parked`,
    merge: [{ pr: `o/r#1`, head: `abc` }],
    relations: [{ from: `a`, to: `b`, kind: `blocked_by` }],
    subtype: `success`,
  })
})

Deno.test(`each Claude tier runs as its Codex model, and a gpt- model as itself`, () => {
  expect([`opus`, `sonnet`, `haiku`, `claude-haiku-5-5`, `gpt-5.4`, `other`].map(codexModel))
    .toEqual([
      `gpt-6.3-astra`,
      `gpt-6.3-astra`,
      `gpt-6.1-terra`,
      `gpt-6.1-terra`,
      `gpt-5.4`,
      `gpt-6.3-astra`,
    ])
})

Deno.test(`a TOML value quotes its strings as JSON does, which TOML reads`, () => {
  expect(toml({ a: [`x"y`, 2, true], b: { c: `\n` } })).toBe(
    `{a = ["x\\"y", 2, true], b = {c = "\\n"}}`,
  )
})

Deno.test(`a Codex account is signed in by its folder's auth.json, which is never read`, async () => {
  const { port, reads } = host({
    [`${HOME}/.config/codex-work/auth.json`]: `{"fake":"secret"}`,
    [`${HOME}/.config/codex-empty/config.toml`]: ``,
  })
  expect(await readCodexSignIn(port, HOME, `work`)).toBe(`${HOME}/.config/codex-work`)
  expect(await readCodexSignIn(port, HOME, `empty`)).toBeNull()
  expect(await readCodexSignIn(port, HOME, `../work`)).toBeNull()
  expect(await codexAgent.signedInAccounts(port, HOME)).toEqual([`work`])
  expect(reads).toEqual([])
})

Deno.test(`a run's environment holds its CODEX_HOME and the gh shim, and no host variable outside the kept set`, () => {
  const host = new Map([
    [`PATH`, `/usr/bin`],
    [`HOME`, HOME],
    [`OPENAI_API_KEY`, `fake-openai`],
    [`CODEX_API_KEY`, `fake-codex`],
    [`CODEX_ACCESS_TOKEN`, `fake-access`],
    [`ANTHROPIC_API_KEY`, `fake-anthropic`],
    [`CODEX_HOME`, `/elsewhere`],
    [`SOME_NEW_SECRET`, `fake-new-secret`],
  ])
  const env = childEnv(
    { get: (name) => host.get(name) },
    CODEX_RUN,
    codexAgent,
    `${HOME}/.config/codex-work`,
    { dir: `/runs/x`, stopFlag: `/runs/x/stop`, messages: `/runs/x/messages` },
  )
  expect(env.CODEX_HOME).toBe(`${HOME}/.config/codex-work`)
  // Codex loads no harness-rules mod, so the engine puts the gh shim first on PATH itself.
  expect(env.PATH).toBe(`${HOME}/${GH_SHIM_DIR}:/usr/bin`)
  // Only the kept set reaches codex: no other host variable, whatever its name.
  expect(Object.keys(env).sort()).toEqual([
    `AGENT_RUN_ID`,
    `CODEX_HOME`,
    `ENGINE_RUN_ID`,
    `HOME`,
    `LANG`,
    `LC_ALL`,
    `PATH`,
  ])
  expect(JSON.stringify(env)).not.toContain(`fake-`)
})

const tokenCount = (primary: unknown, secondary: unknown) =>
  JSON.stringify({
    timestamp: `2026-12-01T10:00:00.000Z`,
    type: `event_msg`,
    payload: { type: `token_count`, info: null, rate_limits: { primary, secondary } },
  })

Deno.test(`a token count's windows are placed by their length, capped at 100 percent`, () => {
  const reading = readTokenCount([
    tokenCount({ used_percent: 1, window_minutes: 300, resets_at: 1796000000 }, null),
    tokenCount(
      { used_percent: 3.5, window_minutes: 10080, resets_at: 1796500000 },
      { used_percent: 112.4, window_minutes: 300, resets_at: 1796100000 },
    ),
    `{"type":"event_msg","payload":{"type":"agent_message","message":"x"}}`,
  ])
  expect(reading).toEqual({
    session: { percent: 100, resetsAt: new Date(1796100000 * 1000) },
    weekly: { percent: 4, resetsAt: new Date(1796500000 * 1000) },
  })
  expect(readTokenCount([tokenCount(null, null)])).toBeNull()
})

Deno.test(`the limits come from the newest token count of the run's own session file`, async () => {
  const sessions = `${HOME}/.config/codex-work/sessions`
  const line = tokenCount({ used_percent: 40, window_minutes: 300, resets_at: 1796100000 }, null)
  const { port } = host({
    [`${sessions}/2026/12/01/rollout-2026-12-01T10-00-00-${THREAD}.jsonl`]: `${
      `x`.repeat(SESSION_TAIL_BYTES)
    }\n${line}\n`,
    [`${sessions}/2026/12/01/rollout-2026-12-01T09-00-00-other.jsonl`]: tokenCount(null, null),
    [`${sessions}/2026/11/30/rollout-old-${THREAD}.jsonl`]: ``,
  })
  const files = fakeFiles()
  files.append(`/runs/a/events.jsonl`, `${SAMPLE.join(`\n`)}\n`)
  const reading = await readCodexLimits(
    { run: files, account: port },
    `${HOME}/.config/codex-work`,
    `/runs/a/events.jsonl`,
  )
  expect(reading).toEqual({
    session: { percent: 40, resetsAt: new Date(1796100000 * 1000) },
    weekly: null,
  })
  // No thread started yet: nothing is searched.
  const empty = fakeFiles()
  expect(await readCodexLimits({ run: empty, account: port }, `${HOME}/x`, `/runs/b/events.jsonl`))
    .toBeNull()
})

Deno.test(`a session file older than the newest three day folders is not searched`, async () => {
  const sessions = `/codex/sessions`
  const { port } = host({
    [`${sessions}/2026/11/28/rollout-a-${THREAD}.jsonl`]: `x`,
    [`${sessions}/2026/11/29/rollout-b.jsonl`]: `x`,
    [`${sessions}/2026/11/30/rollout-c.jsonl`]: `x`,
    [`${sessions}/2026/12/01/rollout-d.jsonl`]: `x`,
  })
  expect(await findSessionFile(port, `/codex`, THREAD)).toBeNull()
  expect(await findSessionFile(port, `/codex`, `other`)).toBeNull()
})
