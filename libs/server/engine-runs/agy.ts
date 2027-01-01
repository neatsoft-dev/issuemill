/**
 * The Antigravity CLI (`agy`) adapter (spy4x/ringmaster#698): its command line, its sign-in on the
 * host, its hook, its `stream-json` reader and its refusal reader. Its prices are in `cost.ts`. Each `stream-json` line has the
 * shape `{"event":"<type>","<type>":{...}}` (https://antigravity.google/docs/cli/headless/); every
 * line is checked with arktype, and a line that is not JSON, or not a shape read here, is skipped.
 *
 * @module
 */
import { type } from "arktype"
import { AccountName, RunMode } from "@domain/engine"
import type { AccountFilesPort } from "./account-token.ts"
import type { AgentPaths } from "./agent.ts"
import { RESULT_JSON_SCHEMA, type RunOutcome, toOutcome } from "./answer.ts"
import { quoted } from "./claude-args.ts"
import { type Call, callCost, type Usage } from "./cost.ts"
import type { LimitRefusal } from "./limit-refusal.ts"
import { collectToolInput, type LineFiles, parse, readLines, strings, tokens } from "./lines.ts"
import type { Run } from "./run.ts"
import { ACTIVITY_MAX, type StreamFacts, type StreamState } from "./stream.ts"

/**
 * The Antigravity model a Claude tier runs on. Neon at medium effort for `opus`, since a blind
 * benchmark found it 4.2x cheaper than Carbon, the pro tier, with better quality (issue #1287);
 * Helium at medium for `sonnet` and `haiku`, replacing Hydrogen after a 10-task cross-vendor blind
 * benchmark found Helium 15–5 ahead on comparative votes, 15% cheaper, and 37% faster at the same
 * list price. A `gemini-` name passes through unchanged, so a run that asks for
 * `gemini-4-carbon-high` gets Carbon.
 */
export const AGY_MODELS: Record<string, string> = {
  opus: `gemini-4-neon-medium`,
  sonnet: `gemini-helium-medium`,
  haiku: `gemini-helium-medium`,
}

/**
 * The `agy` model of `model`: a `gemini-` name as it is, else the slug of the Claude tier it names
 * (`opus`, `claude-sonnet-5-5`), else `model` unchanged, which `agy` refuses at startup with exit 1
 * rather than fall back to another model.
 */
export function agyModel(model: string): string {
  if (model.startsWith(`gemini-`)) return model
  const tier = Object.keys(AGY_MODELS).find((name) => model.includes(name))
  return tier ? AGY_MODELS[tier] : model
}

/**
 * The settings a planning run gets as `--settings`. `--mode plan --sandbox` alone is not enough: on
 * a host whose settings approve every tool, such a run still wrote files, read a `.env` and had
 * network. Every action is denied by name, because one left to ask ends a headless run without an
 * answer. No action covers web search or starting a subagent, so both stay
 * possible; a subagent runs under the same denials.
 */
export const AGY_PLAN_SETTINGS = {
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
}

/**
 * The `agy` command line of `run`; the brief comes on standard input as one stream-json `user`
 * message ({@link agyStdin}). Since `agy` 1.5.27 `-p` takes the prompt as its value, so a brief
 * there would hit the 128 KiB limit on one argument; `--input-format stream-json` reads it from
 * standard input instead. `--json-schema` takes the
 * schema inline, and its root is an object, as `agy` requires. Budget and turns have no flag: the
 * supervisor stops the run on its estimate. The owner's messages and the stop flag reach the model
 * through the `PreInvocation` hook ({@link AGY_HOOKS}), not through a flag, so `paths` is unused
 * here. A planning run is sandboxed under {@link AGY_PLAN_SETTINGS}; any other skips permissions.
 *
 * Throws for a read run, which keeps running on Claude Code because `agy` has no per-command allow
 * list, and for a resumed run, which Antigravity cannot fork under a new id.
 */
export function agyArgs(run: Run, _paths: AgentPaths): string[] {
  if (run.mode === RunMode.Read) throw new Error(`a read run never starts agy`)
  if (run.resumeId) throw new Error(`an agy run cannot resume another run`)
  const model = agyModel(run.model)
  // `agy` refuses `--effort` beside a slug that names an effort of its own (`gemini-4-carbon-high`).
  const effort = /-(low|medium|high|xhigh|max)$/.test(model) ? [] : [`--effort`, run.effort]
  return [
    `agy`,
    `--input-format`,
    `stream-json`,
    `--output-format`,
    `stream-json`,
    `--json-schema`,
    JSON.stringify(RESULT_JSON_SCHEMA),
    `--model`,
    model,
    ...effort,
    ...(run.mode === RunMode.Plan
      ? [`--mode`, `plan`, `--sandbox`, `--settings`, JSON.stringify(AGY_PLAN_SETTINGS)]
      : [`--dangerously-skip-permissions`]),
  ]
}

/**
 * What `agy --input-format stream-json` reads on standard input for the prompt `text`: one NDJSON
 * line holding one `user` message, on which it runs one turn.
 */
export function agyStdin(text: string): string {
  return `${JSON.stringify({ event: `user`, message: { role: `user`, content: text } })}\n`
}

/** The token counts `agy` writes on each step and, as a running total, on its result. */
const AgyUsage = type({
  "input_tokens?": tokens,
  "output_tokens?": tokens,
  "thinking_tokens?": tokens,
  "cache_read_tokens?": tokens,
})

/**
 * `agy`'s usage in the shape the engine prices. `total_tokens` is `input_tokens` plus
 * `output_tokens`: `input_tokens` counts only the uncached input, the cache reads come apart in
 * `cache_read_tokens`, and `output_tokens` already counts the thinking, so it is not added again.
 */
export function agyUsage(usage: typeof AgyUsage.infer): Usage {
  return {
    input_tokens: usage.input_tokens ?? 0,
    output_tokens: usage.output_tokens ?? 0,
    cache_read_input_tokens: usage.cache_read_tokens ?? 0,
  }
}

const Init = type({ event: `'init'`, init: { "model?": `0 < string <= 200` } })

/** Only the tool's name is declared: its parameters and output can carry a secret. */
const StepUpdate = type({
  event: `'step_update'`,
  step_update: {
    "conversation_id?": `string <= 200`,
    step_index: `0 <= number.integer <= 100000000`,
    "state?": `string <= 32`,
    "step_type?": `string <= 64`,
    "tool_name?": `0 < string <= 200`,
    "text_delta?": `string`,
    "usage?": AgyUsage,
    "tool_info?": { "name?": `0 < string <= 200` },
  },
})

const Result = type({
  event: `'result'`,
  result: {
    status: `0 < string <= 32`,
    "finished_reason?": `0 < string <= 32`,
    "num_turns?": `0 <= number.integer <= 1000000`,
    "structured_output?": `unknown`,
    "usage?": AgyUsage,
  },
})

/**
 * The outcome of a `result` event: the answer checked by `toOutcome`, the subtype `success` for
 * status `SUCCESS` and `error_<reason>` otherwise (so `finalStatus` ends it failed), and the cost
 * of the result's running total at `model`'s price, since `agy` reports no dollars.
 */
function outcomeOf(result: (typeof Result.infer)[`result`], model: string): RunOutcome | null {
  const reason = (result.finished_reason ?? result.status).toLowerCase()
  const outcome = toOutcome({
    type: `result`,
    subtype: result.status === `SUCCESS` ? `success` : `error_${reason}`,
    num_turns: result.num_turns,
    structured_output: result.structured_output,
  })
  if (!outcome) return null
  const costMicros = result.usage ? callCost(model, agyUsage(result.usage)) : null
  return { ...outcome, costMicros }
}

/**
 * The facts of `lines`, in order. The model of the `init` line, which comes once, prices the calls
 * and the result; `state` carries it from the batch that read it to the later ones. `model`, the
 * run's `agy` model, prices them while no batch has named one.
 *
 * - An `agent_response` step's text is the activity, at most {@link ACTIVITY_MAX} characters.
 * - A finished `tool` step is a tool line with the tool's name only, never its parameters or
 *   output, which can carry a secret.
 * - Each step's `usage` is a call whose id is `<conversation_id>:<step_index>`. The `result`'s
 *   usage is the running total of those steps, so it is never a call: counting it too would count
 *   every token twice. A step written again (`ACTIVE`, then `DONE`) keeps its id, so the estimate
 *   replaces it instead of adding it.
 * - The `result` is the outcome; `limits` stays null, because Antigravity reports none.
 */
export function readAgyEvents(
  lines: readonly string[],
  model = ``,
  state?: StreamState | null,
): StreamFacts {
  const facts: StreamFacts = { tools: [], activity: null, calls: [], outcome: null, limits: null }
  let initModel = state?.model
  let callModel = initModel ?? model
  for (const line of lines) {
    if (!line.trim()) continue
    const value = parse(line)
    if (value === undefined) continue
    const init = Init(value)
    if (!(init instanceof type.errors)) {
      initModel = init.init.model ?? initModel
      callModel = initModel ?? callModel
      continue
    }
    const result = Result(value)
    if (!(result instanceof type.errors)) {
      facts.outcome = outcomeOf(result.result, callModel) ?? facts.outcome
      continue
    }
    const step = StepUpdate(value)
    if (step instanceof type.errors) continue
    const s = step.step_update
    if (s.usage) {
      const id = `${s.conversation_id ?? ``}:${s.step_index}`
      facts.calls.push({ id, model: callModel, usage: agyUsage(s.usage) } satisfies Call)
    }
    if (s.step_type === `agent_response` && s.text_delta?.trim()) {
      facts.activity = s.text_delta.trim().slice(0, ACTIVITY_MAX)
    }
    if (s.step_type === `tool` && (s.state ?? `DONE`) === `DONE`) {
      facts.tools.push(s.tool_info?.name ?? s.tool_name ?? `tool`)
    }
  }
  if (initModel) facts.state = { model: initModel }
  return facts
}

/**
 * Words that name a quota or usage limit. Loose on purpose: the text of a refusal at the limit is
 * unconfirmed (no refused `agy` run was recorded), so any of Google's usual words counts.
 */
const QUOTA_TEXT = /quota|usage limit|rate limit|RESOURCE_EXHAUSTED/i

const ErrorResult = type({ event: `'result'`, result: { status: `string`, error: `string` } })

/**
 * The refusal at the account's quota that a run's last stream `lines` and `stderr` lines show,
 * or `null`. The exact text is unconfirmed: the changelog says only that an agent or model API
 * failure exits 3 with an `AGY_ERROR: {...}` line on stderr carrying a canonical status, a code,
 * retryability and an error id. So the match is loose: an `AGY_ERROR` line of stderr, or a failed
 * stream `result`'s `error`, whose text names a quota, a usage or rate limit, or
 * `RESOURCE_EXHAUSTED`. An `AGY_ERROR` line in the stream is the run's own output, such as a reply
 * that quotes one, and no refusal. Antigravity names no reset in any documented shape, so both
 * resets are null and the hold falls back to the engine's default (`limitHoldUntil`).
 */
export function readAgyRefusal(
  lines: readonly string[],
  stderr: readonly string[] = [],
): LimitRefusal | null {
  const failed = lines.some((line) => {
    const result = ErrorResult(parse(line))
    return !(result instanceof type.errors) && result.result.status !== `SUCCESS` &&
      QUOTA_TEXT.test(result.result.error)
  })
  const refused = failed ||
    stderr.some((line) => line.includes(`AGY_ERROR`) && QUOTA_TEXT.test(line))
  return refused ? { resetsAt: null, weeklyReset: null, signIn: false } : null
}

/** The lines of the stream the tool-input reader knows. */
const Envelope = type({ event: `'init' | 'step_update' | 'result'` })
const OwnParameters = type({
  event: `'step_update'`,
  step_update: { tool_info: { parameters: `unknown` } },
})
const OwnSubagents = type({
  event: `'step_update'`,
  step_update: {
    subagent_info: {
      subagents: type({ "initial_prompt?": `unknown`, "workspace_uris?": `unknown` }).array(),
    },
  },
})

/**
 * `Agent.ownToolInput` (agent.ts) for Antigravity: a tool's parameters and a subagent's prompt and
 * workspaces, in any state of the step. Tool output, errors, the model's text and `init`'s working
 * folder are left out.
 */
export function agyToolInput(events: string): string | null {
  return collectToolInput(events, (value) => {
    if (Envelope(value) instanceof type.errors) return null
    const own: string[] = []
    const tool = OwnParameters(value)
    if (!(tool instanceof type.errors)) own.push(...strings(tool.step_update.tool_info.parameters))
    const step = OwnSubagents(value)
    if (!(step instanceof type.errors)) {
      for (const { initial_prompt, workspace_uris } of step.step_update.subagent_info.subagents) {
        own.push(...strings([initial_prompt, workspace_uris]))
      }
    }
    return own
  })
}

/** The account identifier used to locate child transcripts. Plain agy needs no folder. */
export const agyFolder = (home: string, account: string): string => `${home}/.config/agy-${account}`

/** Antigravity's own settings file, read only to check that it names no API provider. */
export const agySettingsFile = (home: string): string =>
  `${home}/.gemini/antigravity-cli/settings.json`

/** The longest settings file read; a real one is a few hundred bytes. */
const SETTINGS_MAX_BYTES = 64 * 1024

/**
 * Whether the settings file's `bytes` may move billing off the subscription: it names a
 * `modelProvider` (`"gemini"` bills an API key), or it cannot be read as a JSON object, so nothing
 * can be told.
 */
function namesProvider(bytes: Uint8Array): boolean {
  try {
    const settings = JSON.parse(new TextDecoder().decode(bytes))
    return typeof settings !== `object` || settings === null || Array.isArray(settings) ||
      `modelProvider` in settings
  } catch {
    return true
  }
}

/** Neither discovery nor launch may resolve a binary relative to the project. */
export const agyPath = (path: string): string =>
  path.split(`:`).filter((part) => part.startsWith(`/`)).join(`:`)

/** Only the default keyring login can have group aliases. A named login still overrides PATH. */
export async function agyAccounts(
  files: AccountFilesPort,
  home: string,
  requested?: string,
): Promise<string[]> {
  const folders = (await files.list(`${home}/.config`)).filter((name) => name.startsWith(`agy-`))
  if (folders.length > 1) return []
  const account = folders.length ? folders[0].slice(4) : `agy`
  if (AccountName(account) instanceof type.errors) return []
  if (!folders.length && !await files.agyOnPath?.()) return []
  try {
    const accounts = [account]
    if (account === `agy`) {
      for (const name of await files.list(`${home}/.config/issuemill/agy-aliases`)) {
        if (
          name.startsWith(`agy-`) && AccountName.allows(name.slice(4)) && AccountName.allows(name)
        ) {
          accounts.push(name)
        }
      }
    }
    if (requested !== undefined && !accounts.includes(requested)) return []
    const settings = await files.readFrom(agySettingsFile(home), 0, SETTINGS_MAX_BYTES + 1)
    if (settings && (settings.length > SETTINGS_MAX_BYTES || namesProvider(settings))) return []
    return accounts
  } catch {
    // An unreadable provider setting could bill an API key.
    return []
  }
}

/** Recheck subscription billing at launch, without reading the OS keyring. */
export async function readAgySignIn(
  files: AccountFilesPort,
  home: string,
  account: string,
): Promise<string | null> {
  if (!(await agyAccounts(files, home, account)).includes(account)) return null
  return agyFolder(home, account)
}

const Hooks = type({
  ringmaster: { PreInvocation: type({ type: `'command'`, command: `string` }).array() },
})

/** A missing or unreadable optional hook disables delivery of messages and stop requests. */
export async function checkAgyHook(files: AccountFilesPort, home: string): Promise<void> {
  try {
    const bytes = await files.readFrom(
      `${home}/.gemini/config/hooks.json`,
      0,
      SETTINGS_MAX_BYTES + 1,
    )
    if (bytes && bytes.length <= SETTINGS_MAX_BYTES) {
      const hooks = Hooks(JSON.parse(new TextDecoder().decode(bytes)))
      if (
        !(hooks instanceof type.errors) &&
        hooks.ringmaster.PreInvocation.some((hook) => hook.command.includes(`ENGINE_AGY_HOOK`))
      ) return
    }
  } catch {
    // A broken hook has the same effect as no hook.
  }
  files.warn?.(
    `agy: no ringmaster PreInvocation hook. Messages and stop requests may not reach the agent.`,
  )
}

/** The transcript Antigravity writes for conversation `id`, a subagent's among them. */
export const agyTranscriptFile = (home: string, id: string): string =>
  `${home}/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl`

/** The home folder of a sign-in folder `<home>/.config/agy-<name>`, else nothing. */
const SIGN_IN_FOLDER = /^(\/.*)\/\.config\/agy-[^/]+$/

/**
 * A finished `invoke_subagent` step: each child it started names its conversation. A child's
 * `log_uri` is never read, so a path never comes from the stream.
 */
const SubagentStep = type({
  event: `'step_update'`,
  step_update: {
    state: `'DONE'`,
    step_type: `'subagent'`,
    subagent_info: { subagents: type({ "conversation_id?": `string <= 200` }).array() },
  },
})

/** A child's id that is safe in a path: a UUID holds only hex digits and dashes. */
const ConversationId = type(`string.uuid`)

/** A model call in a transcript, with the model it ran on when the line names one. */
const PlannerResponse = AgyUsage.and({ type: `'PLANNER_RESPONSE'`, "model?": `0 < string <= 200` })

/** The distinct children the finished subagent steps of stream `events` name, in order. */
async function readChildIds(files: LineFiles, events: string): Promise<string[]> {
  const ids = new Set<string>()
  for await (const line of readLines(files, events)) {
    if (!line.includes(`"subagent_info"`)) continue
    const step = SubagentStep(parse(line))
    if (step instanceof type.errors) continue
    for (const { conversation_id: id } of step.step_update.subagent_info.subagents) {
      if (!(ConversationId(id) instanceof type.errors)) ids.add(id!)
    }
  }
  return [...ids]
}

/**
 * The cost in micros of transcript `path`'s model calls, each priced alone (a long prompt's rate
 * applies per call) at the model its line names, else `model`; an unpriced model counts 0.
 */
async function transcriptMicros(files: LineFiles, path: string, model: string): Promise<number> {
  let micros = 0
  for await (const line of readLines(files, path)) {
    // Most lines are messages and tool output: only model calls carry tokens.
    if (!line.includes(`"PLANNER_RESPONSE"`)) continue
    const call = PlannerResponse(parse(line))
    if (call instanceof type.errors) continue
    micros += callCost(call.model ?? model, agyUsage(call)) ?? 0
  }
  return micros
}

/**
 * The cost in micros of the subagents run `events` invoked, which its stream leaves out: each
 * child writes its own transcript ({@link agyTranscriptFile}) under the home of `signIn`, the
 * account's `~/.config/agy-<name>` folder. A child is a conversation a finished subagent step of
 * the stream names, counted once; its own children are not, as the stream never names them. `model`
 * is the run's `agy` model, which prices a call whose line names none. A child whose transcript is
 * gone or unreadable counts 0, and the others still count. 0 for a sign-in of another shape.
 */
export async function readAgyChildCost(
  files: { run: LineFiles; account: LineFiles },
  signIn: string,
  events: string,
  model: string,
): Promise<number> {
  const home = SIGN_IN_FOLDER.exec(signIn)?.[1]
  if (!home) return 0
  let micros = 0
  for (const id of await readChildIds(files.run, events)) {
    micros += await transcriptMicros(files.account, agyTranscriptFile(home, id), model)
      .catch(() => 0)
  }
  return micros
}

/** The run's hook script, which {@link agyRunFiles} writes into its folder. */
export const agyHookFile = (runDir: string): string => `${runDir}/agy-hook.sh`

/**
 * The run's `PreInvocation` hook, plain `sh`. Before each model call it hands the model the owner's
 * messages, each once, then the stop flag's text while the flag exists, as one system message.
 * A shown message's file is renamed to `.read`, as {@link messageHookCommand} does. A subagent's
 * call, whose `rootConversationId` differs from its `conversationId`, leaves the messages for the
 * lead; with either id missing they are shown.
 * Its output is JSON, so each text is put on one line with `\` and `"` escaped and other control
 * characters dropped. With nothing to say it prints `{}`.
 */
export function agyHookScript(paths: AgentPaths): string {
  return [
    `f=${quoted(paths.stopFlag)}; d=${quoted(paths.messages)}; t=""`,
    String.raw`esc() { tr '\n\t\r' '   ' | tr -d '\000-\037' | sed 's/\\/\\\\/g; s/"/\\"/g'; }`,
    `id() { printf %s "$in" |`,
    String.raw`  sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p"; }`,
    `set -- "$d"/*.msg`,
    `if [ -e "$1" ]; then in=$(cat); r=$(id rootConversationId); c=$(id conversationId)`,
    `  if [ -z "$r" ] || [ -z "$c" ] || [ "$r" = "$c" ]; then`,
    `    for m; do [ -e "$m" ] || continue; t="$t$(esc < "$m") "`,
    `      mv -f "$m" "\${m%.msg}.read" 2>/dev/null; done`,
    `  fi`,
    `fi`,
    `[ -e "$f" ] && t="$t$(esc < "$f")"`,
    `[ -n "$t" ] || { echo '{}'; exit 0; }`,
    String.raw`printf '{"injectSteps":[{"systemMessage":{"systemMessage":"%s"}}]}\n' "$t"`,
    ``,
  ].join(`\n`)
}

/** The files an Antigravity run needs in its folder before `agy` starts: its hook script. */
export const agyRunFiles = (paths: AgentPaths) => [
  { path: agyHookFile(paths.dir), text: agyHookScript(paths) },
]

/**
 * The variables an Antigravity run gets besides the sign-in: its hook script's path, which the
 * owner's one hook entry ({@link AGY_HOOKS}) runs, and no self-update while it runs.
 */
export const agyRunEnv = (paths: AgentPaths): Record<string, string> => ({
  ENGINE_AGY_HOOK: agyHookFile(paths.dir),
  AGY_CLI_DISABLE_AUTO_UPDATE: `true`,
})

/**
 * The one entry the owner adds to Antigravity's `~/.gemini/config/hooks.json`, once
 * (docs/engine-providers.md). It runs the hook script of the run whose `agy` starts it, and prints
 * `{}` for any other `agy`, such as the owner's own.
 */
export const AGY_HOOKS = {
  ringmaster: {
    PreInvocation: [{
      type: `command`,
      command: `if [ -n "$ENGINE_AGY_HOOK" ]; then sh "$ENGINE_AGY_HOOK"; else echo '{}'; fi`,
      timeout: 10,
    }],
  },
}
