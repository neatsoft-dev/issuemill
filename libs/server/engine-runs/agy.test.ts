import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { RunMode } from "@domain/engine"
import {
  agyArgs,
  agyHookScript,
  agyModel,
  agyStdin,
  agyUsage,
  readAgyEvents,
  readAgyRefusal,
  readAgySignIn,
} from "./agy.ts"
import { agyAgent } from "./agent.ts"
import { callCost } from "./cost.ts"
import { RESULT_JSON_SCHEMA } from "./answer.ts"
import { finalStatus } from "./final-status.ts"
import { RunStatus } from "./run.ts"
import { accountHost } from "./testing/account-host.ts"
import { ACTIVITY_MAX } from "./stream.ts"
import {
  AGY_QUOTA_ERROR,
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

Deno.test(`agyArgs passes the run's effort only for a model whose slug names none`, () => {
  const effortOf = (model: string) => {
    const args = agyArgs({ ...WRITE_RUN, model, effort: `medium` }, PATHS)
    const at = args.indexOf(`--effort`)
    return at === -1 ? null : args[at + 1]
  }
  expect(effortOf(`opus`)).toBeNull()
  expect(effortOf(`gemini-4-neon-xhigh`)).toBeNull()
  expect(effortOf(`gemini-4-hydrogen-low`)).toBeNull()
  expect(effortOf(`gemini-4-carbon`)).toBe(`medium`)
  expect(effortOf(`gemini-pro-orchestrator`)).toBe(`medium`)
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
  expect(() => agyArgs({ ...WRITE_RUN, resumeId: RUN.id }, PATHS)).toThrow(`resume`)
})

Deno.test(`agyModel maps Claude tiers to Gemini and passes a gemini name through`, () => {
  expect(agyModel(`opus`)).toBe(OPUS)
  expect(agyModel(`claude-opus-5-5`)).toBe(OPUS)
  expect(agyModel(CARBON)).toBe(CARBON)
  expect(agyModel(`sonnet`)).toBe(`gemini-4-neon-high`)
  expect(agyModel(`claude-sonnet-5-5`)).toBe(`gemini-4-neon-high`)
  expect(agyModel(`haiku`)).toBe(`gemini-4-hydrogen-medium`)
  expect(agyModel(`gemini-4-neon-low`)).toBe(`gemini-4-neon-low`)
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
    .toEqual({ resetsAt: null, weeklyReset: null })
  const result = JSON.stringify({
    event: `result`,
    result: { status: `ERROR`, error: `Quota exceeded for this model` },
  })
  expect(readAgyRefusal([result])).toEqual({ resetsAt: null, weeklyReset: null })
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
  expect(readAgyRefusal([quoted], [AGY_QUOTA_ERROR])).toEqual({ resetsAt: null, weeklyReset: null })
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

Deno.test(`two agy- folders offer no Antigravity account, as the keyring holds one`, async () => {
  const { port } = accountHost({
    [`${HOME}/.config/agy-google/.keep`]: ``,
    [`${HOME}/.config/agy-work/.keep`]: ``,
  })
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
