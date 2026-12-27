import "@server/engine-settings/testing.ts"
import { parseMerges } from "@server/engine-queue/settle.ts"
import { expect } from "@std/expect"
import { Provider, RunMode } from "@domain/engine"
import type { AccountFilesPort } from "./account-token.ts"
import { codexAgent } from "./agent.ts"
import { RESULT_JSON_SCHEMA } from "./answer.ts"
import {
  CODEX_ANSWER_SCHEMA,
  codexArgs,
  codexModel,
  findSessionFile,
  readCodexChildCost,
  readCodexEvents,
  readCodexLimits,
  readCodexRefusal,
  readCodexSignIn,
  readTokenCount,
  reviewCatalog,
  ROLLOUT_HEAD_BYTES,
  SESSION_TAIL_BYTES,
  toml,
} from "./codex.ts"
import { callCost } from "./cost.ts"
import { LINE_CHUNK_BYTES, LINE_MAX } from "./lines.ts"
import { childEnv, GH_SHIM_DIR } from "./lifecycle.ts"
import { toStreamState } from "./stream.ts"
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

const REVIEW = {
  ...CODEX_RUN,
  mode: RunMode.Read,
  model: `opus`,
  effort: `medium`,
  noTools: true,
  allow: [],
}
const START = SAMPLE.slice(0, 2)
const VERDICT = message(JSON.stringify({ ...ANSWER, merge: null }))
const END = turn(120, 10, 20)

Deno.test(`a Codex review keeps only bundled Astra without code mode or extra tools`, () => {
  const astra = {
    slug: `gpt-6.3-astra`,
    tool_mode: `code_mode_only`,
    experimental_supported_tools: [`clock`, `multi_agent_v2_in_code_mode`],
    supports_search_tool: true,
    apply_patch_tool_type: `freeform`,
    base_instructions: `original instructions`,
  }
  const other = { slug: `gpt-5.4` }
  const catalog = reviewCatalog(JSON.stringify({ models: [other, astra] }))
  expect(JSON.parse(catalog)).toEqual({
    models: [{
      slug: astra.slug,
      experimental_supported_tools: [],
      supports_search_tool: false,
      apply_patch_tool_type: null,
      base_instructions: astra.base_instructions,
    }],
  })
  for (const models of [[other], [astra, astra], [{ ...astra, tool_mode: `unknown` }]]) {
    expect(() => reviewCatalog(JSON.stringify({ models }))).toThrow()
  }
})

Deno.test(`a Codex review uses the checked file login without tools, hooks or bypass flags`, () => {
  expect(codexAgent.args(REVIEW, PATHS, null)).toEqual([
    `codex`,
    `exec`,
    `--json`,
    `-m`,
    `gpt-6.3-astra`,
    `-c`,
    `model_reasoning_effort="medium"`,
    `--strict-config`,
    `--cd`,
    `/state/runs/id/review`,
    `-c`,
    `model_catalog_json="/state/runs/id/review-models.json"`,
    `--ignore-user-config`,
    `-c`,
    `cli_auth_credentials_store="file"`,
    `--ignore-rules`,
    `--ephemeral`,
    `--sandbox`,
    `read-only`,
    `--skip-git-repo-check`,
    `--no-subagents`,
    `--disable`,
    `hooks`,
    `--disable`,
    `shell_tool`,
    `--disable`,
    `apps`,
    `--disable`,
    `plugins`,
    `--disable`,
    `view_image`,
    `--disable`,
    `image_generation`,
    `--disable`,
    `goals`,
    `-c`,
    `web_search="disabled"`,
    `-c`,
    `tools.experimental_request_user_input.enabled=false`,
    `-c`,
    `tools.update_plan.enabled=false`,
    `-c`,
    `skills.include_instructions=false`,
    `-c`,
    `mcp_servers={}`,
    `--output-schema`,
    `/state/runs/id/answer-schema.json`,
    `-`,
  ])
})

Deno.test(`Codex refuses unsafe read runs and never ignores a no-tools request`, () => {
  for (
    const change of [
      { noTools: false },
      { mode: RunMode.Write },
      { allow: RUN.allow },
      { resumeId: THREAD },
      { model: `haiku` },
      { effort: `low` },
    ]
  ) {
    expect(() => codexArgs({ ...REVIEW, ...change }, PATHS)).toThrow()
  }
})

Deno.test(`a Codex final_answer review preserves both done and failed verdicts and usage`, () => {
  for (const status of [`done`, `failed`]) {
    const text = JSON.stringify({ ...ANSWER, status, merge: null })
    const verdict = completed({ type: `agent_message`, text, phase: `final_answer` })
    const end = JSON.stringify({
      type: `turn.completed`,
      usage: {
        input_tokens: 120,
        cached_input_tokens: 10,
        cache_write_input_tokens: 0,
        output_tokens: 20,
        reasoning_output_tokens: 5,
      },
    })
    const facts = readCodexEvents([...START, verdict, end], REVIEW)
    expect(facts.outcome?.result).toEqual({ ...ANSWER, status, subtype: `success` })
    expect(facts.calls[0]?.usage).toEqual({
      input_tokens: 110,
      cache_read_input_tokens: 10,
      output_tokens: 20,
    })
  }
})

Deno.test(`a Codex review rejects commentary, tools and extra messages with a final_answer`, () => {
  const item = { type: `agent_message`, text: JSON.stringify(ANSWER) }
  const final = completed({ ...item, phase: `final_answer` })
  for (
    const items of [
      [completed({ ...item, phase: `commentary` })],
      [completed({ ...item, phase: `final_answer`, tool: `Shell` })],
      [completed({ type: `command_execution` }), final],
      [final, final],
    ]
  ) {
    const facts = readCodexEvents([...START, ...items, END], REVIEW)
    expect(facts.outcome?.result.subtype).toBe(`error_during_execution`)
  }
})

Deno.test(`a Codex review needs a complete turn and keeps usage across saved batches`, () => {
  let state = null
  for (const line of [...START, VERDICT]) {
    const facts = codexAgent.readEvents([line], REVIEW, state)
    expect(facts.outcome).toBeNull()
    state = toStreamState(JSON.parse(JSON.stringify(facts.state ?? null)))
  }
  const facts = codexAgent.readEvents([END], { ...REVIEW, noTools: undefined }, state)
  expect(facts.outcome?.result).toEqual({ ...ANSWER, subtype: `success` })
  expect(facts.calls).toEqual([{
    id: RUN.id,
    model: `gpt-6.3-astra`,
    usage: { input_tokens: 110, cache_read_input_tokens: 10, output_tokens: 20 },
  }])
})

Deno.test(`a tool, error or ambiguous Codex review permanently fails even across batches`, () => {
  for (
    const invalid of [
      [SAMPLE[2]],
      [completed({ type: `mcp_tool_call` })],
      [completed({ type: `unknown_tool` })],
      [`{"type":"error","message":"failed"}`],
      [`{"type":"turn.failed","error":{"message":"failed"}}`],
      [`not JSON`],
      [], // splitChunk discarded a line longer than its byte limit.
      [message(`I found a problem`)],
      [VERDICT],
      [END],
    ]
  ) {
    const first = readCodexEvents(START, REVIEW)
    const bad = readCodexEvents(invalid, REVIEW, toStreamState(first.state))
    const last = readCodexEvents([VERDICT, END], REVIEW, toStreamState(bad.state))
    expect(last.outcome?.result.subtype).toBe(`error_during_execution`)
    expect(last.calls).toHaveLength(1)
    const together = readCodexEvents([...START, VERDICT, END, ...invalid], REVIEW)
    if (invalid.length) expect(together.outcome?.result.subtype).toBe(`error_during_execution`)
  }
})

Deno.test(`a malformed or contradictory Codex review cannot become a successful answer`, () => {
  for (
    const answer of [
      `{}`,
      JSON.stringify({ ...ANSWER, denied: [`Shell`] }),
      `{"status":"blocked",${JSON.stringify(ANSWER).slice(1)}`,
    ]
  ) {
    const facts = readCodexEvents([...START, message(answer), END], REVIEW)
    expect(facts.outcome?.result.subtype).toBe(`error_during_execution`)
  }
})

Deno.test(`a Codex review rejects conflicting events and incomplete usage`, () => {
  for (
    const events of [
      [...START, VERDICT, `{"type":"turn.completed","usage":{}}`],
      [...START, VERDICT, turn(2, 3, 1)],
      [...START, VERDICT, END.replace(`{`, `{"type":"error",`)],
      [...START, VERDICT, END.replace(`{`, `{"error":"interrupted",`)],
      [...START, VERDICT.replace(`{`, `{"error":"failed",`), END],
    ]
  ) {
    expect(readCodexEvents(events, REVIEW).outcome?.result.subtype).toBe(`error_during_execution`)
  }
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
  expect(readCodexRefusal([limit])).toEqual({ resetsAt: null, weeklyReset: null, signIn: false })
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

Deno.test(`a Codex park can ask for a release with its merge`, () => {
  const merges = objects(CODEX_ANSWER_SCHEMA).filter(([path]) => path.startsWith(`$.merge`))
  expect(merges.map(([, node]) => (node.properties as Record<string, unknown>).release))
    .toEqual([{ anyOf: [{ type: `string` }, { type: `null` }] }])

  const head = `a`.repeat(40)
  const merge = [{ pr: `acme/seed#1`, head, after: null, release: `minor` }, {
    pr: `acme/seed#2`,
    head,
    after: null,
    release: null,
  }]
  const answer = { ...ANSWER, status: `parked`, merge }
  const facts = readCodexEvents([message(JSON.stringify(answer))], CODEX_RUN)
  expect(parseMerges(facts.outcome?.result.merge)).toEqual([
    { pr: `acme/seed#1`, head, release: `minor` },
    { pr: `acme/seed#2`, head },
  ])
  expect(facts.outcome?.result.merge).toEqual([
    { pr: `acme/seed#1`, head, release: `minor` },
    { pr: `acme/seed#2`, head },
  ])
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

Deno.test(`a run caps Deno workers at four and keeps a stricter limit`, () => {
  for (const [jobs, expected] of [[`2`, `2`], [`16`, `4`], [`invalid`, `4`], [`0`, `4`]]) {
    const env = childEnv(new Map([[`DENO_JOBS`, jobs]]), CODEX_RUN, codexAgent, HOME, PATHS)
    expect(env.DENO_JOBS).toBe(expected)
  }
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
  expect(env.DENO_JOBS).toBe(`4`)
  // Codex loads no harness-rules mod, so the engine puts the gh shim first on PATH itself.
  expect(env.PATH).toBe(`${HOME}/${GH_SHIM_DIR}:/usr/bin`)
  // Only the kept set reaches codex: no other host variable, whatever its name.
  expect(Object.keys(env).sort()).toEqual([
    `AGENT_RUN_ID`,
    `AGENT_RUN_NOTES`,
    `CODEX_HOME`,
    `DENO_JOBS`,
    `ENGINE_RUN_ID`,
    `HOME`,
    `LANG`,
    `LC_ALL`,
    `PATH`,
  ])
  expect(JSON.stringify(env)).not.toContain(`fake-`)
})

Deno.test(`a Codex read run gets no HOME, where infra/bin/gh would find the GitHub token`, () => {
  const host = new Map([[`PATH`, `/usr/bin`], [`HOME`, HOME]])
  const env = childEnv(host, REVIEW, codexAgent, `${HOME}/.config/codex-work`, PATHS)
  expect(Object.keys(env).sort()).toEqual([`CODEX_HOME`, `LANG`, `LC_ALL`, `PATH`])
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

const CODEX_DIR = `${HOME}/.config/codex-work`
const DAY = `${CODEX_DIR}/sessions/2026/12/12`
const CHILD = `0199a214-0000-7000-8000-00000000c001`
const GRANDCHILD = `0199a214-0000-7000-8000-00000000c002`
const STRANGER = `0199a214-0000-7000-8000-00000000c003`

/** A rollout file's first line: the `session_meta` of thread `id`, spawned by `parent` if any. */
const meta = (id: string, parent?: string) =>
  JSON.stringify({
    type: `session_meta`,
    payload: {
      id,
      source: parent
        ? { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1 } } }
        : `exec`,
      base_instructions: { text: `You are Codex.` },
    },
  })

/** Token counts of one call or a thread's total, as a rollout's `token_count` writes them. */
const tokenUsage = (input: number, cached: number, output: number) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  cache_write_input_tokens: 0,
  output_tokens: output,
  reasoning_output_tokens: 0,
  total_tokens: input + output,
})
type TokenUsage = ReturnType<typeof tokenUsage>

/** A `token_count` event with the thread's `total` so far and the `last` call's usage. */
const counted = (total: TokenUsage, last: TokenUsage) =>
  JSON.stringify({
    type: `event_msg`,
    payload: {
      type: `token_count`,
      info: { total_token_usage: total, last_token_usage: last },
      rate_limits: null,
    },
  })

/** A rollout's `turn_context`, which names the model of the turns after it. */
const context = (model: string) =>
  JSON.stringify({ type: `turn_context`, payload: { model, cwd: `/repo` } })

const rollout = (...lines: string[]) => `${lines.join(`\n`)}\n`

/** One call's cost as the child reader prices it: cached input apart from the uncached. */
const priced = (model: string, input: number, cached: number, output: number) =>
  callCost(model, {
    input_tokens: input - cached,
    cache_read_input_tokens: cached,
    output_tokens: output,
  })!

/** A child's rollout with the calls `calls`, each counted once, on the parent's model. */
function childRollout(id: string, parent: string, calls: TokenUsage[]): string {
  const total = tokenUsage(0, 0, 0)
  const lines = [meta(id, parent)]
  for (const call of calls) {
    total.input_tokens += call.input_tokens
    total.cached_input_tokens += call.cached_input_tokens
    total.output_tokens += call.output_tokens
    lines.push(counted({ ...total }, call))
  }
  return rollout(...lines)
}

/** The child cost of the run whose stream is `events` (the docs' sample), on gpt-6.3-astra. */
function childCost(account: AccountFilesPort, events = SAMPLE) {
  const run = fakeFiles()
  run.append(`/runs/a/events.jsonl`, `${events.join(`\n`)}\n`)
  return readCodexChildCost(
    { run, account },
    CODEX_DIR,
    `/runs/a/events.jsonl`,
    `gpt-6.3-astra`,
  )
}

Deno.test(`a run whose stream started no thread has no child cost`, async () => {
  const { port, reads } = host({
    [`${DAY}/rollout-a-${CHILD}.jsonl`]: childRollout(CHILD, THREAD, [tokenUsage(1000, 0, 10)]),
  })
  expect(await childCost(port, [SAMPLE[1]])).toBe(0)
  expect(reads).toEqual([])
})

Deno.test(`a child spawned by the run's thread costs the sum of its calls, each priced alone`, async () => {
  const first = tokenUsage(20_000, 15_000, 300)
  const second = tokenUsage(30_000, 20_000, 500)
  const { port } = host({
    [`${DAY}/rollout-a-${THREAD}_${CHILD}.jsonl`]: childRollout(CHILD, THREAD, [first, second]),
  })
  const expected = priced(`gpt-6.3-astra`, 20_000, 15_000, 300) +
    priced(`gpt-6.3-astra`, 30_000, 20_000, 500)
  expect(expected).toBeGreaterThan(0)
  expect(await childCost(port)).toBe(expected)
})

Deno.test(`a token count repeating the thread's last total is counted once`, async () => {
  const call = tokenUsage(10_000, 0, 100)
  const { port } = host({
    [`${DAY}/rollout-a-${CHILD}.jsonl`]: rollout(
      meta(CHILD, THREAD),
      counted(call, call),
      counted(call, call),
    ),
  })
  expect(await childCost(port)).toBe(priced(`gpt-6.3-astra`, 10_000, 0, 100))
})

Deno.test(`a child's calls are priced at the model its turn context names`, async () => {
  const call = tokenUsage(100_000, 0, 1000)
  const { port } = host({
    [`${DAY}/rollout-a-${CHILD}.jsonl`]: rollout(
      meta(CHILD, THREAD),
      context(`gpt-6.2-sol`),
      counted(call, call),
    ),
  })
  const sol = priced(`gpt-6.2-sol`, 100_000, 0, 1000)
  expect(sol).not.toBe(priced(`gpt-6.3-astra`, 100_000, 0, 1000))
  expect(await childCost(port)).toBe(sol)
})

Deno.test(`only a child's call over 272K prompt tokens on GPT-6.3 Astra takes the long-context rate`, async () => {
  const long = tokenUsage(300_000, 0, 1000)
  const short = tokenUsage(1000, 0, 1000)
  const { port } = host({
    [`${DAY}/rollout-a-${CHILD}.jsonl`]: childRollout(CHILD, THREAD, [long, short]),
  })
  const expected = priced(`gpt-6.3-astra`, 300_000, 0, 1000) +
    priced(`gpt-6.3-astra`, 1000, 0, 1000)
  // At the long-context rate the short call would cost twice its price.
  expect(expected).toBe(4_860_000 + 48_000)
  expect(await childCost(port)).toBe(expected)
})

Deno.test(`rollouts of another thread, the run's own and one naming the run only on its second line are not counted`, async () => {
  const call = tokenUsage(10_000, 0, 100)
  const { port } = host({
    [`${DAY}/rollout-a-${CHILD}.jsonl`]: childRollout(CHILD, THREAD, [call]),
    [`${DAY}/rollout-b-${STRANGER}.jsonl`]: childRollout(STRANGER, `0199a214-ffff`, [call]),
    // The run's own rollout, even one that names its own thread as its parent.
    [`${DAY}/rollout-c-${THREAD}.jsonl`]: childRollout(THREAD, THREAD, [call]),
    // A child of another thread whose copied history holds the run's meta on its second line.
    [`${DAY}/rollout-d-${GRANDCHILD}.jsonl`]: rollout(
      meta(GRANDCHILD, STRANGER),
      meta(`0199a214-eeee`, THREAD),
      counted(call, call),
    ),
  })
  expect(await childCost(port)).toBe(priced(`gpt-6.3-astra`, 10_000, 0, 100))
})

Deno.test(`a grandchild spawned by the run's child is counted, and a cycle ends`, async () => {
  const call = tokenUsage(10_000, 0, 100)
  const { port } = host({
    [`${DAY}/rollout-a-${CHILD}.jsonl`]: childRollout(CHILD, THREAD, [call]),
    [`${DAY}/rollout-b-${GRANDCHILD}.jsonl`]: childRollout(GRANDCHILD, CHILD, [call]),
    // A second file of the child that names the grandchild as its parent: a cycle, read once.
    [`${DAY}/rollout-c-${CHILD}.jsonl`]: childRollout(CHILD, GRANDCHILD, [call]),
  })
  expect(await childCost(port)).toBe(2 * priced(`gpt-6.3-astra`, 10_000, 0, 100))
})

Deno.test(`a child file gone or unreadable after its first line costs nothing, and the others still count`, async () => {
  const call = tokenUsage(10_000, 0, 100)
  const gone = `${DAY}/rollout-a-${STRANGER}.jsonl`
  const broken = `${DAY}/rollout-b-${GRANDCHILD}.jsonl`
  const missing = `${DAY}/rollout-c-0199a214-dddd.jsonl`
  const { port } = host({
    [`${DAY}/rollout-d-${CHILD}.jsonl`]: childRollout(CHILD, THREAD, [call]),
    [gone]: childRollout(STRANGER, THREAD, [call]),
    [broken]: childRollout(GRANDCHILD, THREAD, [call]),
    [missing]: childRollout(`0199a214-dddd`, THREAD, [call]),
  })
  const heads = new Set<string>()
  const flaky: AccountFilesPort = {
    list: port.list,
    size: (path) => path === gone && heads.has(path) ? Promise.resolve(null) : port.size(path),
    readFrom(path, offset, length) {
      if (path === missing) return Promise.resolve(null)
      if (!heads.has(path)) {
        heads.add(path)
        return port.readFrom(path, offset, length)
      }
      if (path === gone) return Promise.resolve(null)
      if (path === broken) return Promise.reject(new Error(`the disk is away`))
      return port.readFrom(path, offset, length)
    },
  }
  expect(await childCost(flaky)).toBe(priced(`gpt-6.3-astra`, 10_000, 0, 100))
})

Deno.test(`a token count with no usage info is ignored`, async () => {
  const call = tokenUsage(10_000, 0, 100)
  const limitsOnly = JSON.stringify({
    type: `event_msg`,
    payload: { type: `token_count`, info: null, rate_limits: null },
  })
  const { port } = host({
    [`${DAY}/rollout-a-${CHILD}.jsonl`]: rollout(
      meta(CHILD, THREAD),
      limitsOnly,
      counted(call, call),
      limitsOnly,
    ),
  })
  expect(await childCost(port)).toBe(priced(`gpt-6.3-astra`, 10_000, 0, 100))
})

Deno.test(`a rollout whose first line is no JSON, has no source or is longer than the head read is no child`, async () => {
  const call = tokenUsage(10_000, 0, 100)
  const child = childRollout(CHILD, THREAD, [call])
  const { port } = host({
    [`${DAY}/rollout-a-${CHILD}.jsonl`]: `{not json\n${child}`,
    [`${DAY}/rollout-b-${CHILD}.jsonl`]: rollout(
      JSON.stringify({ type: `session_meta`, payload: { id: CHILD } }),
      counted(call, call),
    ),
    [`${DAY}/rollout-c-${CHILD}.jsonl`]: `${`x`.repeat(ROLLOUT_HEAD_BYTES)}\n${child}`,
    [`${DAY}/rollout-d-${CHILD}.jsonl`]: rollout(
      meta(CHILD, THREAD).replace(
        `"base_instructions"`,
        `"pad":"${`x`.repeat(ROLLOUT_HEAD_BYTES)}","base_instructions"`,
      ),
      counted(call, call),
    ),
  })
  expect(await childCost(port)).toBe(0)
})

Deno.test(`a child's file is read in bounded chunks, and a line over the bound is skipped`, async () => {
  const first = tokenUsage(10_000, 0, 100)
  const second = tokenUsage(20_000, 0, 200)
  const total = tokenUsage(30_000, 0, 300)
  const path = `${DAY}/rollout-a-${CHILD}.jsonl`
  const huge = counted(tokenUsage(1, 0, 1), tokenUsage(9_000_000, 0, 0))
    .replace(`"rate_limits"`, `"pad":"${`x`.repeat(LINE_MAX)}","rate_limits"`)
  const { port } = host({
    [path]: rollout(
      meta(CHILD, THREAD),
      counted(first, first),
      `{"type":"response_item","payload":{"output":"${`y`.repeat(LINE_CHUNK_BYTES)}"}}`,
      huge,
      counted(total, second),
    ),
  })
  const lengths: number[] = []
  const counting: AccountFilesPort = {
    ...port,
    readFrom(file, offset, length) {
      if (file === path) lengths.push(length)
      return port.readFrom(file, offset, length)
    },
  }
  expect(await childCost(counting)).toBe(
    priced(`gpt-6.3-astra`, 10_000, 0, 100) + priced(`gpt-6.3-astra`, 20_000, 0, 200),
  )
  expect(Math.max(...lengths)).toBeLessThanOrEqual(LINE_CHUNK_BYTES)
})
