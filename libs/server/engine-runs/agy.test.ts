import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { RunMode } from "@domain/engine"
import {
  AGY_HOOKS,
  agyArgs,
  agyHookScript,
  agyModel,
  agyStdin,
  agyTranscriptFile,
  agyUsage,
  readAgyChildCost,
  readAgyEvents,
  readAgyRefusal,
  readAgySignIn,
} from "./agy.ts"
import type { AccountFilesPort } from "./account-token.ts"
import { agyAgent } from "./agent.ts"
import { childEnv, GH_SHIM_DIR } from "./lifecycle.ts"
import { callCost } from "./cost.ts"
import { LINE_MAX } from "./lines.ts"
import { fakeFiles } from "./testing/fake-files.ts"
import { RESULT_JSON_SCHEMA } from "./answer.ts"
import { finalStatus } from "./final-status.ts"
import { RunStatus } from "./run.ts"
import { accountHost } from "./testing/account-host.ts"
import { ACTIVITY_MAX } from "./stream.ts"
import {
  AGY_CHILD_ID,
  AGY_CHILD_TRANSCRIPT,
  AGY_QUOTA_ERROR,
  AGY_SUBAGENT_ACTIVE,
  AGY_SUBAGENT_DONE,
  AGY_TOOL_STEP,
  AGY_TRANSCRIPT,
  AGY_UNAVAILABLE_ERROR,
  agyResultLine,
} from "./testing/agy-stream.ts"
import { ANSWER, RUN } from "./testing/sample.ts"

const PATHS = { dir: `/runs/x`, stopFlag: `/runs/x/stop`, messages: `/runs/x/messages` }
const WRITE_RUN = { ...RUN, mode: RunMode.Write, model: `opus`, effort: `high` }
/** The model the `opus` tier runs on. */
const OPUS = `gemini-4-neon-medium`
/** A model a run names itself, priced as it is: the stream tests read their costs at it. */
const CARBON = `gemini-4-carbon-high`

Deno.test(`agyArgs starts agy headless with the answer schema and permissions skipped`, () => {
  const args = agyArgs(WRITE_RUN, PATHS)
  expect(args).toEqual([
    `agy`,
    `--input-format`,
    `stream-json`,
    `--output-format`,
    `stream-json`,
    `--json-schema`,
    JSON.stringify(RESULT_JSON_SCHEMA),
    `--model`,
    OPUS,
    `--dangerously-skip-permissions`,
  ])
  expect(JSON.parse(args[6]).type).toBe(`object`)
})

Deno.test(`agyArgs starts a planning run sandboxed, with every file, command, page and MCP action denied`, () => {
  const args = agyArgs({ ...WRITE_RUN, mode: RunMode.Plan }, PATHS)
  expect(args.slice(0, -1)).toEqual([
    `agy`,
    `--input-format`,
    `stream-json`,
    `--output-format`,
    `stream-json`,
    `--json-schema`,
    JSON.stringify(RESULT_JSON_SCHEMA),
    `--model`,
    OPUS,
    `--mode`,
    `plan`,
    `--sandbox`,
    `--settings`,
  ])
  expect(JSON.parse(args.at(-1)!)).toEqual({
    toolPermission: `strict`,
    allowNonWorkspaceAccess: false,
    permissions: {
      allow: [],
      ask: [],
      deny: [
        `read_file(*)`,
        `write_file(*)`,
        `command(*)`,
        `read_url(*)`,
        `execute_url(*)`,
        `mcp(*)`,
      ],
    },
  })
})

Deno.test(`agyArgs gives a lead run the same command line as a write run`, () => {
  expect(agyArgs({ ...WRITE_RUN, mode: RunMode.Lead }, PATHS)).toEqual(agyArgs(WRITE_RUN, PATHS))
})

Deno.test(`agyArgs passes the run's effort only for a model whose slug names none`, () => {
  const effortOf = (model: string, mode = RunMode.Write) => {
    const args = agyArgs({ ...WRITE_RUN, mode, model, effort: `medium` }, PATHS)
    const at = args.indexOf(`--effort`)
    return at === -1 ? null : args[at + 1]
  }
  expect(effortOf(`opus`)).toBeNull()
  expect(effortOf(`gemini-4-neon-xhigh`)).toBeNull()
  expect(effortOf(`gemini-4-hydrogen-low`)).toBeNull()
  expect(effortOf(`gemini-4-carbon`)).toBe(`medium`)
  expect(effortOf(`gemini-pro-orchestrator`)).toBe(`medium`)
  expect(effortOf(`gemini-4-carbon`, RunMode.Plan)).toBe(`medium`)
})

Deno.test(`agyStdin sends the text as one stream-json user message that round-trips exactly`, () => {
  const text = `# Brief\n\nRun \`echo "hi"\` and reply 'done'.\n\\n stays literal\n`
  const line = agyStdin(text)
  expect(line.endsWith(`\n`)).toBe(true)
  expect(line.slice(0, -1)).not.toContain(`\n`)
  expect(JSON.parse(line)).toEqual({ event: `user`, message: { role: `user`, content: text } })
  expect(agyAgent.stdin?.(text)).toBe(line)
})

Deno.test(`agyArgs refuses a read run and a resumed run`, () => {
  expect(() => agyArgs({ ...WRITE_RUN, mode: RunMode.Read }, PATHS)).toThrow(`read run`)
  for (const mode of [RunMode.Write, RunMode.Plan]) {
    expect(() => agyArgs({ ...WRITE_RUN, mode, resumeId: RUN.id }, PATHS)).toThrow(`resume`)
  }
})

Deno.test(`agyModel maps Claude tiers to Gemini and passes a gemini name through`, () => {
  expect(agyModel(`opus`)).toBe(OPUS)
  expect(agyModel(`claude-opus-5-5`)).toBe(OPUS)
  expect(agyModel(CARBON)).toBe(CARBON)
  expect(agyModel(`sonnet`)).toBe(`gemini-helium-medium`)
  expect(agyModel(`claude-sonnet-5-5`)).toBe(`gemini-helium-medium`)
  expect(agyModel(`haiku`)).toBe(`gemini-helium-medium`)
  expect(agyModel(`gemini-4-neon-low`)).toBe(`gemini-4-neon-low`)
  expect(agyModel(`gemini-helium-high`)).toBe(`gemini-helium-high`)
})

Deno.test(`agyUsage keeps the input as agy reports it, without the cache reads`, () => {
  // A live gemini-4 step: total_tokens 2,124 is input plus output, so the 15,862 cache reads are
  // not inside the input.
  const live = { input_tokens: 2122, output_tokens: 2, cache_read_tokens: 15862 }
  expect(agyUsage(live)).toEqual({
    input_tokens: 2122,
    output_tokens: 2,
    cache_read_input_tokens: 15862,
  })
  expect(agyUsage({ input_tokens: 10, cache_read_tokens: 500 }).input_tokens).toBe(10)
})

Deno.test(`readAgyEvents reads the recorded transcript's activity, calls and outcome`, () => {
  const facts = readAgyEvents(AGY_TRANSCRIPT, CARBON)
  expect(facts.activity).toBe(`Git rebase ...`)
  expect(facts.tools).toEqual([])
  expect(facts.limits).toBeNull()
  expect(facts.calls.map((call) => call.id)).toEqual([`c3b66b04-...:3`, `c3b66b04-...:4`])
  expect(facts.calls[0]).toEqual({
    id: `c3b66b04-...:3`,
    model: CARBON,
    usage: { input_tokens: 10302, output_tokens: 582, cache_read_input_tokens: 8113 },
  })
  // No schema in the recorded run, so no answer: it ends failed, with its cost kept. 10,418
  // uncached, 8,113 cached and 589 output tokens at Carbon's rates: $0.0550746.
  expect(facts.outcome).toEqual({ costMicros: 55075, turns: 1, result: { subtype: `success` } })
})

Deno.test(`readAgyEvents never counts the result's running total as a call`, () => {
  const facts = readAgyEvents(AGY_TRANSCRIPT, CARBON)
  const steps = facts.calls.reduce((sum, call) => sum + (callCost(CARBON, call.usage) ?? 0), 0)
  expect(facts.calls).toHaveLength(2)
  // The two step calls sum to the result's total, give or take one micro of rounding each.
  expect(Math.abs(steps - (facts.outcome?.costMicros ?? 0))).toBeLessThanOrEqual(1)
})

Deno.test(`readAgyEvents logs a tool's name, never its parameters or output`, () => {
  const facts = readAgyEvents([AGY_TOOL_STEP, `not json`])
  expect(facts.tools).toEqual([`run_command`])
  const kept = JSON.stringify(facts)
  expect(kept).not.toContain(`hello_headless_demo`)
  expect(kept).not.toContain(`CommandLine`)
})

Deno.test(`readAgyEvents logs a tool step written twice once, when it is done`, () => {
  const active = AGY_TOOL_STEP.replace(`"state":"DONE"`, `"state":"ACTIVE"`)
  expect(readAgyEvents([active, AGY_TOOL_STEP]).tools).toEqual([`run_command`])
})

Deno.test(`readAgyEvents keeps the last words, cut to their limit`, () => {
  const step = (text: string) =>
    JSON.stringify({
      event: `step_update`,
      step_update: { step_index: 1, state: `DONE`, step_type: `agent_response`, text_delta: text },
    })
  const facts = readAgyEvents([step(`first`), step(`x`.repeat(ACTIVITY_MAX + 50)), step(`  `)])
  expect(facts.activity).toBe(`x`.repeat(ACTIVITY_MAX))
})

Deno.test(`readAgyEvents takes the structured output of a successful result as the answer`, () => {
  const facts = readAgyEvents([agyResultLine(`SUCCESS`, ANSWER)], CARBON)
  expect(facts.outcome?.result).toEqual({ ...ANSWER, subtype: `success` })
  expect(facts.outcome?.turns).toBe(2)
  // 1M uncached input, 500k cache reads and 100k output at Carbon's rates: $4 + $0.10 + $2.
  expect(facts.outcome?.costMicros).toBe(6_100_000)
  expect(finalStatus(`success`, facts.outcome?.result ?? null, false)).toBe(RunStatus.Done)
})

Deno.test(`readAgyEvents ends a result that did not succeed failed, whatever its answer`, () => {
  const error = readAgyEvents([agyResultLine(`ERROR`, ANSWER)]).outcome?.result ?? null
  expect(error?.subtype).toBe(`error_error`)
  expect(finalStatus(`success`, error, false)).toBe(RunStatus.Failed)
  const cut = JSON.parse(agyResultLine(`ERROR`))
  cut.result.finished_reason = `print_timeout`
  expect(readAgyEvents([JSON.stringify(cut)]).outcome?.result.subtype).toBe(`error_print_timeout`)
})

Deno.test(`readAgyEvents notes an answer that does not match the schema`, () => {
  const result = readAgyEvents([agyResultLine(`SUCCESS`, { status: `done` })]).outcome?.result
  expect(result?.subtype).toBe(`success`)
  expect(typeof result?.answer_error).toBe(`string`)
  expect(finalStatus(`success`, result ?? null, false)).toBe(RunStatus.Failed)
})

Deno.test(`readAgyEvents prices at the init line's model, and leaves an unknown model unpriced`, () => {
  // Hydrogen: 1M input at $1.50, 500k cache reads at $0.075 and 100k output at $7.50.
  const init = JSON.stringify({ event: `init`, init: { model: `gemini-4-hydrogen-medium` } })
  expect(readAgyEvents([init, agyResultLine(`SUCCESS`)], CARBON).outcome?.costMicros).toBe(
    2_287_500,
  )
  expect(readAgyEvents([agyResultLine(`SUCCESS`)], `gemini-4-neon-high`).outcome?.costMicros)
    .toBe(4_575_000)
  expect(readAgyEvents([agyResultLine(`SUCCESS`)], `gemini-unknown`).outcome?.costMicros)
    .toBeNull()
  expect(readAgyEvents(AGY_TRANSCRIPT).calls[0].model).toBe(``)
})

const HYDROGEN = `gemini-4-hydrogen-medium`
const initLine = (model: string) => JSON.stringify({ event: `init`, init: { model } })
const [STEP_A, STEP_B] = AGY_TRANSCRIPT.filter((line) => line.includes(`"usage"`))

Deno.test(`readAgyEvents prices a later batch at the init model an earlier batch named`, () => {
  const first = readAgyEvents([initLine(HYDROGEN), STEP_A], CARBON)
  const second = readAgyEvents([STEP_B, agyResultLine(`SUCCESS`)], CARBON, first.state)
  expect(second.calls[0].model).toBe(HYDROGEN)
  expect(second.outcome?.costMicros).toBe(2_287_500)
})

Deno.test(`readAgyEvents prices at the run's model while no batch named one`, () => {
  const first = readAgyEvents([STEP_A], CARBON)
  expect(readAgyEvents([STEP_B], CARBON, first.state).calls[0].model).toBe(CARBON)
})

Deno.test(`readAgyEvents prices at a later batch's init model over an earlier one`, () => {
  const first = readAgyEvents([initLine(`gemini-4-neon-high`)], CARBON)
  const second = readAgyEvents([initLine(HYDROGEN), STEP_A], CARBON, first.state)
  expect(second.calls[0].model).toBe(HYDROGEN)
})

Deno.test(`readAgyRefusal reads an AGY_ERROR naming the quota as a refusal without a reset`, () => {
  expect(readAgyRefusal(AGY_TRANSCRIPT, [`[agy] something`, AGY_QUOTA_ERROR]))
    .toEqual({ resetsAt: null, weeklyReset: null, signIn: false })
  const result = JSON.stringify({
    event: `result`,
    result: { status: `ERROR`, error: `Quota exceeded for this model` },
  })
  expect(readAgyRefusal([result])).toEqual({ resetsAt: null, weeklyReset: null, signIn: false })
})

Deno.test(`readAgyRefusal ignores a failure that names no quota`, () => {
  expect(readAgyRefusal(AGY_TRANSCRIPT, [AGY_UNAVAILABLE_ERROR])).toBeNull()
  expect(readAgyRefusal(AGY_TRANSCRIPT)).toBeNull()
  // The model's own words about a quota are no refusal.
  const words = JSON.stringify({
    event: `step_update`,
    step_update: { step_index: 2, step_type: `agent_response`, text_delta: `The quota is fine.` },
  })
  expect(readAgyRefusal([words])).toBeNull()
})

Deno.test(`readAgyRefusal ignores an AGY_ERROR quota line the run's own output quotes`, () => {
  // The model quoting such an error in its reply, or a stream line carrying it.
  const quoted = JSON.stringify({
    event: `step_update`,
    step_update: { step_index: 2, step_type: `agent_response`, text_delta: AGY_QUOTA_ERROR },
  })
  expect(readAgyRefusal([...AGY_TRANSCRIPT, quoted, AGY_QUOTA_ERROR])).toBeNull()
  expect(readAgyRefusal([quoted], [AGY_QUOTA_ERROR])).toEqual({
    resetsAt: null,
    weeklyReset: null,
    signIn: false,
  })
})

const HOME = `/home/owner`
const SETTINGS = `${HOME}/.gemini/antigravity-cli/settings.json`

Deno.test(`the one agy- folder offers its Antigravity account, and only settings are read`, async () => {
  const { port, reads } = accountHost({
    [`${HOME}/.config/agy-google/.keep`]: ``,
    [`${HOME}/.config/claude-personal/token`]: `fake-token`,
    [SETTINGS]: `{"theme":"dark"}`,
  })
  expect(await readAgySignIn(port, HOME, `google`)).toBe(`${HOME}/.config/agy-google`)
  expect(await readAgySignIn(port, HOME, `personal`)).toBeNull()
  expect(reads).toEqual([SETTINGS])
  // Without a settings file the account is offered too.
  const bare = accountHost({ [`${HOME}/.config/agy-google/.keep`]: `` })
  expect(await readAgySignIn(bare.port, HOME, `google`)).toBe(`${HOME}/.config/agy-google`)
})

Deno.test(`an Antigravity account is refused when its settings name an API provider`, async () => {
  for (const settings of [`{"modelProvider":"gemini"}`, `not json`, `[]`]) {
    const { port } = accountHost({
      [`${HOME}/.config/agy-google/.keep`]: ``,
      [SETTINGS]: settings,
    })
    expect(await readAgySignIn(port, HOME, `google`)).toBeNull()
  }
})

const ALIASES = `${HOME}/.config/issuemill/agy-aliases`

Deno.test(`one agy login offers explicit aliases and rechecks them at launch`, async () => {
  const files: Record<string, string> = {
    [`${ALIASES}/agy-personal/.keep`]: ``,
    [`${ALIASES}/agy-work/.keep`]: ``,
  }
  const { port, reads } = accountHost(files)
  expect(await agyAgent.signedInAccounts(port, HOME)).toEqual([])
  expect(await readAgySignIn(port, HOME, `agy-personal`)).toBeNull()
  const installed = { ...port, agyOnPath: () => Promise.resolve(true) }
  expect(await agyAgent.signedInAccounts(installed, HOME)).toEqual([
    `agy`,
    `agy-personal`,
    `agy-work`,
  ])
  for (const account of [`agy`, `agy-personal`, `agy-work`]) {
    expect(await readAgySignIn(installed, HOME, account)).toBe(`${HOME}/.config/agy-${account}`)
  }
  expect(new Set(reads)).toEqual(new Set([SETTINGS]))
  delete files[`${ALIASES}/agy-work/.keep`]
  expect(await readAgySignIn(installed, HOME, `agy-work`)).toBeNull()
  files[SETTINGS] = `{"modelProvider":"gemini"}`
  expect(await agyAgent.signedInAccounts(installed, HOME)).toEqual([])
  expect(await readAgySignIn(installed, HOME, `agy-personal`)).toBeNull()
})

Deno.test(`agy aliases never follow a renamed login or offer malformed names`, async () => {
  const files: Record<string, string> = { [`${ALIASES}/agy-work/.keep`]: `` }
  const { port } = accountHost(files)
  files[`${HOME}/.config/agy-google/.keep`] = ``
  expect(await agyAgent.signedInAccounts(port, HOME)).toEqual([`google`])
  expect(await readAgySignIn(port, HOME, `agy-work`)).toBeNull()
  delete files[`${HOME}/.config/agy-google/.keep`]
  files[`${HOME}/.config/agy-agy/.keep`] = ``
  for (const name of [`work`, `agy-`, `agy--work`, `agy-Work`, `agy-${`a`.repeat(37)}`]) {
    files[`${ALIASES}/${name}/.keep`] = ``
  }
  expect(await agyAgent.signedInAccounts(port, HOME)).toEqual([`agy`, `agy-work`])
})

Deno.test(`two agy- folders offer no Antigravity account, as the keyring holds one`, async () => {
  const { port } = accountHost({
    [`${HOME}/.config/agy-google/.keep`]: ``,
    [`${HOME}/.config/agy-work/.keep`]: ``,
    [`${ALIASES}/agy-work/.keep`]: ``,
  })
  expect(await readAgySignIn(port, HOME, `agy-work`)).toBeNull()
  expect(await readAgySignIn(port, HOME, `google`)).toBeNull()
  expect(await agyAgent.signedInAccounts(port, HOME)).toEqual([])
})

Deno.test(`an Antigravity run gets its hook script, its path and no sign-in variable`, () => {
  expect(agyAgent.signInEnv(`${HOME}/.config/agy-google`)).toEqual({})
  expect(agyAgent.runEnv?.(PATHS)).toEqual({
    ENGINE_AGY_HOOK: `/runs/x/agy-hook.sh`,
    AGY_CLI_DISABLE_AUTO_UPDATE: `true`,
  })
  expect(agyAgent.runFiles(PATHS)).toEqual([
    { path: `/runs/x/agy-hook.sh`, text: agyHookScript(PATHS) },
  ])
  expect(agyAgent.reportsCost).toBe(false)
  expect(agyAgent.enforcesBudget).toBe(false)
})

const SIGN_IN = `${HOME}/.config/agy-google`
const EVENTS = `/runs/a/events.jsonl`
/** A second child, built: a version 7 id. */
const OTHER_CHILD = `0193d2f0-7c1a-7b3e-9a10-5c2f4e8b1d24`

/** One call's micros at `model`, with `input` uncached and `cached` read tokens. */
const priced = (model: string, input: number, cached: number, output: number) =>
  callCost(model, { input_tokens: input, cache_read_input_tokens: cached, output_tokens: output })!

/** The recorded child's two calls, each priced alone at Hydrogen. */
const RECORDED_CHILD = priced(HYDROGEN, 21_879, 0, 185) + priced(HYDROGEN, 2_298, 19_822, 11)

/** The recorded finished subagent step, naming the children `ids` instead. */
function doneStep(...ids: string[]): string {
  const line = JSON.parse(AGY_SUBAGENT_DONE)
  const [first] = line.step_update.subagent_info.subagents
  line.step_update.subagent_info.subagents = ids.map((id) => ({ ...first, conversation_id: id }))
  return JSON.stringify(line)
}

/** A built `PLANNER_RESPONSE` transcript line in the recorded shape, without `model` when null. */
function planner(model: string | null, input: number, cached: number, output: number): string {
  return JSON.stringify({
    source: `MODEL`,
    type: `PLANNER_RESPONSE`,
    ...(model === null ? {} : { model }),
    input_tokens: input,
    cache_read_tokens: cached,
    output_tokens: output,
  })
}

const transcriptText = (lines: readonly string[]) => `${lines.join(`\n`)}\n`

/** The child cost of a run on the `opus` tier (Neon) whose stream is `events`. */
function childCost(account: AccountFilesPort, events: readonly string[], signIn = SIGN_IN) {
  const run = fakeFiles()
  run.append(EVENTS, transcriptText(events))
  return readAgyChildCost({ run, account }, signIn, EVENTS, OPUS)
}

Deno.test(`a run that invoked no subagent has no child cost and reads no account file`, async () => {
  const { port, reads } = accountHost({})
  expect(await childCost(port, AGY_TRANSCRIPT)).toBe(0)
  expect(reads).toEqual([])
})

Deno.test(`a finished subagent costs its transcript's calls, each priced at the model it names`, async () => {
  const path = agyTranscriptFile(HOME, AGY_CHILD_ID)
  expect(path).toBe(
    `${HOME}/.gemini/antigravity-cli/brain/${AGY_CHILD_ID}/.system_generated/logs/transcript.jsonl`,
  )
  const { port } = accountHost({ [path]: transcriptText(AGY_CHILD_TRANSCRIPT) })
  const events = [AGY_TRANSCRIPT[0], AGY_SUBAGENT_ACTIVE, AGY_SUBAGENT_DONE, AGY_TRANSCRIPT[4]]
  expect(await childCost(port, events)).toBe(RECORDED_CHILD)
})

Deno.test(`a subagent step still active names no child and costs nothing`, async () => {
  const { port, reads } = accountHost({
    [agyTranscriptFile(HOME, AGY_CHILD_ID)]: transcriptText(AGY_CHILD_TRANSCRIPT),
  })
  expect(await childCost(port, [AGY_SUBAGENT_ACTIVE])).toBe(0)
  expect(reads).toEqual([])
})

Deno.test(`a child named by two finished steps is counted once`, async () => {
  const { port } = accountHost({
    [agyTranscriptFile(HOME, AGY_CHILD_ID)]: transcriptText(AGY_CHILD_TRANSCRIPT),
  })
  expect(await childCost(port, [AGY_SUBAGENT_DONE, doneStep(AGY_CHILD_ID)])).toBe(RECORDED_CHILD)
})

Deno.test(`a child whose transcript is gone costs nothing`, async () => {
  const { port } = accountHost({})
  expect(await childCost(port, [AGY_SUBAGENT_DONE])).toBe(0)
})

Deno.test(`a child whose transcript read throws costs nothing, and another child still counts`, async () => {
  const broken = agyTranscriptFile(HOME, AGY_CHILD_ID)
  const { port } = accountHost({
    [agyTranscriptFile(HOME, OTHER_CHILD)]: transcriptText(AGY_CHILD_TRANSCRIPT),
  })
  const failing: AccountFilesPort = {
    ...port,
    size: (path) => path === broken ? Promise.reject(new Error(`gone`)) : port.size(path),
  }
  expect(await childCost(failing, [doneStep(AGY_CHILD_ID, OTHER_CHILD)])).toBe(RECORDED_CHILD)
})

Deno.test(`a conversation id that is no UUID is ignored, so no file outside the brain folder is read`, async () => {
  // The path the id would build, kept unresolved: the fake host serves it, as a disk would resolve
  // it to `antigravity-cli/x`.
  const outside = agyTranscriptFile(HOME, `../../x`)
  const { port, reads } = accountHost({ [outside]: transcriptText(AGY_CHILD_TRANSCRIPT) })
  expect(await childCost(port, [doneStep(`../../x`)])).toBe(0)
  expect(reads).toEqual([])
})

Deno.test(`a child's call that names no model is priced at the run's model`, async () => {
  const { port } = accountHost({
    [agyTranscriptFile(HOME, AGY_CHILD_ID)]: transcriptText([planner(null, 10_000, 5_000, 100)]),
  })
  expect(await childCost(port, [AGY_SUBAGENT_DONE])).toBe(priced(OPUS, 10_000, 5_000, 100))
})

Deno.test(`a child's calls are priced one at a time, so two of 150K prompt tokens on Gemini 3.1 Pro keep the base rate`, async () => {
  const pro = `gemini-3.1-pro`
  const { port } = accountHost({
    [agyTranscriptFile(HOME, AGY_CHILD_ID)]: transcriptText([
      planner(pro, 150_000, 0, 100),
      planner(pro, 150_000, 0, 100),
    ]),
  })
  expect(await childCost(port, [AGY_SUBAGENT_DONE])).toBe(2 * priced(pro, 150_000, 0, 100))
})

Deno.test(`a transcript line over the reader's bound is skipped, and the rest counts`, async () => {
  const huge = planner(HYDROGEN, 9_000_000, 0, 0).replace(`{`, `{"pad":"${`x`.repeat(LINE_MAX)}",`)
  const { port } = accountHost({
    [agyTranscriptFile(HOME, AGY_CHILD_ID)]: transcriptText([huge, ...AGY_CHILD_TRANSCRIPT]),
  })
  expect(await childCost(port, [AGY_SUBAGENT_DONE])).toBe(RECORDED_CHILD)
})

Deno.test(`a sign-in that is no agy- folder has no child cost`, async () => {
  const { port, reads } = accountHost({
    [agyTranscriptFile(HOME, AGY_CHILD_ID)]: transcriptText(AGY_CHILD_TRANSCRIPT),
  })
  expect(await childCost(port, [AGY_SUBAGENT_DONE], `${HOME}/.config/codex-work`)).toBe(0)
  expect(await childCost(port, [AGY_SUBAGENT_DONE], `agy-google`)).toBe(0)
  expect(reads).toEqual([])
})

Deno.test(`the Antigravity agent reads the children at the run's own agy model`, async () => {
  const { port } = accountHost({
    [agyTranscriptFile(HOME, AGY_CHILD_ID)]: transcriptText([planner(null, 10_000, 0, 100)]),
  })
  const run = fakeFiles()
  run.append(EVENTS, transcriptText([AGY_SUBAGENT_DONE]))
  const cost = await agyAgent.readChildCost!({ run, account: port }, SIGN_IN, EVENTS, {
    ...WRITE_RUN,
    model: `haiku`,
  })
  expect(cost).toBe(priced(HYDROGEN, 10_000, 0, 100))
})

Deno.test(`plain agy needs PATH, respects marker precedence and rejects API billing`, async () => {
  const { port } = accountHost({})
  const installed = { ...port, agyOnPath: () => Promise.resolve(true) }
  expect(await agyAgent.signedInAccounts(port, HOME)).toEqual([])
  expect(await agyAgent.signedInAccounts(installed, HOME)).toEqual([`agy`])
  expect(await readAgySignIn(installed, HOME, `other`)).toBeNull()
  for (const text of [`{"modelProvider":"gemini"}`, `null`, `{`, ` `.repeat(65537)]) {
    const unsafe = { ...installed, ...accountHost({ [SETTINGS]: text }).port }
    expect(await agyAgent.signedInAccounts(unsafe, HOME)).toEqual([])
    expect(await readAgySignIn(unsafe, HOME, `agy`)).toBeNull()
  }
  const named = { ...installed, ...accountHost({ [`${HOME}/.config/agy-work/.keep`]: `` }).port }
  expect(await agyAgent.signedInAccounts(named, HOME)).toEqual([`work`])
  expect(await readAgySignIn(named, HOME, `agy`)).toBeNull()
})

Deno.test(`agy warns about an absent or broken hook without refusing the keyring login`, async () => {
  for (const hooks of [undefined, `{`, `{}`, JSON.stringify(AGY_HOOKS)]) {
    const { port } = accountHost(hooks ? { [`${HOME}/.gemini/config/hooks.json`]: hooks } : {})
    const warnings: string[] = []
    const host = {
      ...port,
      agyOnPath: () => Promise.resolve(true),
      warn: (message: string) => warnings.push(message),
    }
    expect((await agyAgent.readSignIn(host, HOME, `agy`)).signIn).not.toBeNull()
    expect(warnings).toHaveLength(hooks === JSON.stringify(AGY_HOOKS) ? 0 : 1)
  }
})

Deno.test(`agy cannot launch a project executable through a relative PATH entry`, () => {
  const host = new Map([[`HOME`, HOME], [`PATH`, `.::tools:/usr/bin`]])
  const env = childEnv(host, WRITE_RUN, agyAgent, SIGN_IN, PATHS)
  expect(env.PATH).toBe(`${HOME}/${GH_SHIM_DIR}:/usr/bin`)
})
