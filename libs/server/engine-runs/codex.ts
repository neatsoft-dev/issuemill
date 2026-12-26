/**
 * Everything the engine knows of OpenAI's Codex CLI (docs/engine-providers.md): the `codex exec`
 * command line, its sign-in folder, its `--json` event stream and the usage limits it keeps in its
 * session files. Built from Codex's documented output, not from a recorded run on the engine's
 * host: what the docs leave open is marked unconfirmed where it is used.
 *
 * @module
 */
import { type } from "arktype"
import { AccountName, RunMode, WEEKLY_MINUTES } from "@domain/engine"
import type { AccountFilesPort } from "./account-token.ts"
import { RESULT_JSON_SCHEMA, type RunOutcome, toOutcome } from "./answer.ts"
import { hookSettings } from "./claude-args.ts"
import { callCost } from "./cost.ts"
import type { RunFilesPort } from "./files.ts"
import type { LimitRefusal } from "./limit-refusal.ts"
import { collectToolInput, parse, readLines, strings, tokens } from "./lines.ts"
import type { Run } from "./run.ts"
import { ACTIVITY_MAX, type StreamFacts, type StreamState, TOOL_DETAIL_MAX } from "./stream.ts"
import type { UsageReading, UsageWindow } from "./usage.ts"

/**
 * The Codex model each Claude tier runs as; a model named `gpt-…` passes through as it is, and any
 * other name runs as the `sonnet` tier's. The default as of 2026-12-15: GPT-6.3 Astra is the model
 * the owner's rules name for leads and implementers, GPT-6.1 Terra the cheaper one.
 */
export const CODEX_MODELS = {
  opus: `gpt-6.3-astra`,
  sonnet: `gpt-6.3-astra`,
  haiku: `gpt-6.1-terra`,
} as const

/** The Codex model `model`, a Claude tier or a Codex model's own name, runs as. */
export function codexModel(model: string): string {
  if (model.startsWith(`gpt-`)) return model
  const tier = (Object.keys(CODEX_MODELS) as (keyof typeof CODEX_MODELS)[])
    .find((name) => model.includes(name))
  return CODEX_MODELS[tier ?? `sonnet`]
}

/** Codex's `model_reasoning_effort` for a run's effort: Codex has no `max`, so it runs `xhigh`. */
export const codexEffort = (effort: string): string => effort === `max` ? `xhigh` : effort

/** The answer's JSON schema, which the supervisor writes into the run's folder for Codex. */
export const answerSchemaFile = (runDir: string): string => `${runDir}/answer-schema.json`

const Catalog = type({ models: type({ slug: `string`, "+": `ignore` }).array() })
const Astra = type({
  tool_mode: `'code_mode_only'`,
  experimental_supported_tools: `string[]`,
  supports_search_tool: `boolean`,
  apply_patch_tool_type: `'freeform'`,
  "+": `ignore`,
})

/**
 * Keep the bundled model and instructions. Astra's code mode otherwise advertises exec and
 * messaging even with every standalone tool disabled. Reject a changed catalog before launch.
 */
export function reviewCatalog(text: string): string {
  const catalog = Catalog.assert(parse(text))
  const models = catalog.models.filter((model) => model.slug === CODEX_MODELS.opus)
  if (models.length !== 1) throw new Error(`expected one bundled Astra model`)
  const { tool_mode: _mode, ...model } = Astra.assert(models[0])
  return JSON.stringify({
    models: [{
      ...model,
      experimental_supported_tools: [],
      supports_search_tool: false,
      apply_patch_tool_type: null,
    }],
  })
}

/** `value` as a TOML value, for `-c key=value`: strings quoted as JSON quotes them, which TOML reads. */
export function toml(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(toml).join(`, `)}]`
  if (value !== null && typeof value === `object`) {
    return `{${Object.entries(value).map(([key, item]) => `${key} = ${toml(item)}`).join(`, `)}}`
  }
  return JSON.stringify(value)
}

/**
 * The `codex exec` command line of a run; the brief comes on standard input (`-`). The account's
 * sign-in comes as `CODEX_HOME` in the environment, never here. A review has no tools and ignores
 * user configuration. For ordinary runs the sandbox and approvals are off,
 * as Claude Code's `bypassPermissions` is: the unit is the run's boundary. Unlike Claude Code,
 * Codex loads none of the owner's settings or `harness-rules` guards. Only the gh shim reaches it
 * (`childEnv` in `lifecycle.ts`); the rest waits on spy4x/ringmaster#700. The stop flag's and the
 * owner's messages' `PostToolUse` hooks are Claude Code's own commands (`hookSettings`), passed as
 * an inline `[hooks]` table with `-c`; Codex's docs name inline hooks in its config and `-c` for
 * any config key, but no page shows the two together, so this shape is unconfirmed.
 * `--dangerously-bypass-hook-trust` runs them without the interactive trust step.
 */
export function codexArgs(
  run: Run,
  paths: { dir: string; stopFlag: string; messages: string },
): string[] {
  const args = [
    `codex`,
    `exec`,
    `--json`,
    `-m`,
    codexModel(run.model),
    `-c`,
    `model_reasoning_effort=${toml(codexEffort(run.effort))}`,
  ]
  if (run.mode === RunMode.Read || run.noTools) {
    if (
      run.mode !== RunMode.Read || !run.noTools || run.allow.length || run.resumeId !== null ||
      codexModel(run.model) !== CODEX_MODELS.opus || run.effort !== `medium`
    ) throw new Error(`invalid Codex review settings`)
    return [
      ...args,
      `--strict-config`,
      `--cd`,
      `${paths.dir}/review`,
      `-c`,
      `model_catalog_json=${toml(`${paths.dir}/review-models.json`)}`,
      `--ignore-user-config`,
      `-c`,
      `cli_auth_credentials_store="file"`,
      `--ignore-rules`,
      `--ephemeral`,
      `--sandbox`,
      `read-only`,
      `--skip-git-repo-check`,
      `--no-subagents`,
      ...[`hooks`, `shell_tool`, `apps`, `plugins`, `view_image`, `image_generation`, `goals`]
        .flatMap((feature) => [`--disable`, feature]),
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
      answerSchemaFile(paths.dir),
      `-`,
    ]
  }
  return [
    ...args,
    `-c`,
    `features.hooks=true`,
    `-c`,
    `hooks=${toml(hookSettings(paths.stopFlag, paths.messages).hooks)}`,
    `--dangerously-bypass-hook-trust`,
    `--output-schema`,
    answerSchemaFile(paths.dir),
    `--dangerously-bypass-approvals-and-sandbox`,
    `-`,
  ]
}

/** A JSON Schema node, as `RunAnswer.toJsonSchema()` writes it. */
type SchemaNode = Record<string, unknown>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === `object` && !Array.isArray(value)

/** Whether `node` itself accepts null: a null type or a null branch, never a nested field's. */
const acceptsNull = (node: SchemaNode): boolean =>
  node.type === `null` || (Array.isArray(node.type) && node.type.includes(`null`)) ||
  (Array.isArray(node.anyOf) && node.anyOf.some((branch) => acceptsNull(branch)))

/**
 * `schema` in the shape OpenAI's strict structured outputs accept, which `codex exec
 * --output-schema` sends: every object has `additionalProperties: false` and lists all its
 * properties in `required`, so a field that was optional becomes "or null", and a value of any
 * type (`{}`) becomes a string or null.
 */
function strictSchema(schema: SchemaNode): SchemaNode {
  if (Object.keys(schema).length === 0) return { type: [`string`, `null`] }
  const node: SchemaNode = { ...schema }
  if (isRecord(node.items)) node.items = strictSchema(node.items)
  if (Array.isArray(node.anyOf)) node.anyOf = node.anyOf.map((branch) => strictSchema(branch))
  if (isRecord(node.properties)) {
    const required = new Set((node.required ?? []) as string[])
    const properties = Object.fromEntries(
      Object.entries(node.properties).map(([key, value]) => {
        const strict = strictSchema(value as SchemaNode)
        const nullable = required.has(key) || acceptsNull(strict)
        return [key, nullable ? strict : { anyOf: [strict, { type: `null` }] }]
      }),
    )
    node.properties = properties
    node.required = Object.keys(properties)
    node.additionalProperties = false
  }
  return node
}

/**
 * The answer schema Codex gets: {@link RESULT_JSON_SCHEMA} made strict, since OpenAI refuses an
 * object without `additionalProperties: false` (spy4x/issuemill#936). Claude Code keeps the
 * original, whose optional fields stay optional.
 */
export const CODEX_ANSWER_SCHEMA = strictSchema(RESULT_JSON_SCHEMA as SchemaNode)
const ANSWER_FIELDS = new Set(CODEX_ANSWER_SCHEMA.required as string[])

/**
 * `value` without the nulls strict mode made Codex write for fields `schema` has as optional, so
 * `RunAnswer` reads them as absent. A null in a required field stays: it is the answer's own.
 */
function dropOptionalNulls(value: unknown, schema: SchemaNode): unknown {
  if (Array.isArray(value)) {
    return isRecord(schema.items)
      ? value.map((item) => dropOptionalNulls(item, schema.items as SchemaNode))
      : value
  }
  if (!isRecord(value)) return value
  const object = Array.isArray(schema.anyOf)
    ? (schema.anyOf as SchemaNode[]).find((branch) => isRecord(branch.properties))
    : schema
  if (!object || !isRecord(object.properties)) return value
  const properties = object.properties as Record<string, SchemaNode>
  const required = new Set((object.required ?? []) as string[])
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, item]) => item !== null || required.has(key))
      .map((
        [key, item],
      ) => [key, Object.hasOwn(properties, key) ? dropOptionalNulls(item, properties[key]) : item]),
  )
}

/** The files `codexArgs` names, which the supervisor writes before `codex` starts. */
export const codexRunFiles = (dir: string) => [
  { path: answerSchemaFile(dir), text: JSON.stringify(CODEX_ANSWER_SCHEMA) },
]

/** The sign-in folder of Codex account `account`, used as its `CODEX_HOME`. */
export const codexHome = (home: string, account: string): string =>
  `${home}/.config/codex-${account}`

/**
 * The `CODEX_HOME` of `account` when it is signed in, else `null`: an `AccountName` whose folder
 * holds an `auth.json`. The file is only listed, never read: Codex reads and refreshes it itself.
 */
export async function readCodexSignIn(
  files: AccountFilesPort,
  home: string,
  account: string,
): Promise<string | null> {
  if (AccountName(account) instanceof type.errors) return null
  const dir = codexHome(home, account)
  return (await files.list(dir)).includes(`auth.json`) ? dir : null
}

/**
 * `turn.completed`'s usage: the thread's total so far, not the turn's (from Codex's source; its docs
 * do not say). `cached_input_tokens` is part of `input_tokens`, and reasoning is part of
 * `output_tokens`, as in OpenAI's API usage; unconfirmed for Codex.
 */
const TurnCompleted = type({
  type: `'turn.completed'`,
  usage: {
    "input_tokens?": tokens,
    "cached_input_tokens?": tokens,
    "output_tokens?": tokens,
  },
})

/** A failed turn, or the stream's own unrecoverable error. */
const Failure = type({ type: `'turn.failed'`, error: { message: `string` } })
  .or({ type: `'error'`, message: `string` })

const ItemCompleted = type({
  type: `'item.completed'`,
  item: { type: `0 < string <= 64`, "+": `ignore` },
})

const AgentMessage = type({ type: `'agent_message'`, text: `string` })
const ReviewMessage = type({
  "+": `reject`,
  type: `'item.completed'`,
  item: AgentMessage.merge({ id: `string`, "phase?": `'final_answer'` }).onUndeclaredKey(`reject`),
})
const ReviewEnd = TurnCompleted.onUndeclaredKey(`reject`)
const FileChange = type({ type: `'file_change'`, changes: type({ path: `string` }).array() })
const McpCall = type({ type: `'mcp_tool_call'`, server: `string`, tool: `string` })
const Collab = type({ type: `'collab_tool_call'`, tool: `string` })

/** The lines of the stream the tool-input reader knows. */
const Envelope = type({
  type: `'thread.started' | 'turn.started' | 'turn.completed' | 'turn.failed' | 'error' |
    'item.started' | 'item.updated' | 'item.completed'`,
})
const ItemEvent = type({
  type: `'item.started' | 'item.updated' | 'item.completed'`,
  item: `unknown`,
})
const OwnCommand = type({ type: `'command_execution'`, command: `string` })
const OwnMcpCall = type({ type: `'mcp_tool_call'`, arguments: `unknown` })
const OwnPrompt = type({ type: `'collab_tool_call'`, prompt: `string` })

/** The paths, command or prompt `item` names as the run's own input. */
function itemInput(item: unknown): string[] {
  const command = OwnCommand(item)
  if (!(command instanceof type.errors)) return [command.command]
  const change = FileChange(item)
  if (!(change instanceof type.errors)) return change.changes.map(({ path }) => path)
  const mcp = OwnMcpCall(item)
  if (!(mcp instanceof type.errors)) return strings(mcp.arguments)
  const collab = OwnPrompt(item)
  return collab instanceof type.errors ? [] : [collab.prompt]
}

/**
 * `Agent.ownToolInput` (agent.ts) for Codex: commands, changed files, MCP arguments and subagent
 * prompts, also of an item only started, so a command still running protects its worktree. Command
 * output, results, errors and the model's messages are left out: they can quote any path.
 */
export function codexToolInput(events: string): string | null {
  return collectToolInput(events, (value) => {
    if (Envelope(value) instanceof type.errors) return null
    const event = ItemEvent(value)
    return event instanceof type.errors ? [] : itemInput(event.item)
  })
}

/** JSON.parse silently keeps only the last duplicate key. A verdict must be unambiguous. */
function reviewValue(line: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(line)
    if (!isRecord(value)) return undefined
    // Count object separators outside quoted strings before and after the round trip.
    const keys = (json: string) => json.replace(/"(?:[^"\\]|\\.)*"/g, ``).split(`:`).length
    return keys(line) === keys(JSON.stringify(value)) ? value : undefined
  } catch {
    return undefined
  }
}

const answerOutcome = (answer: Record<string, unknown>) =>
  toOutcome({
    type: `result`,
    subtype: `success`,
    structured_output: dropOptionalNulls(answer, RESULT_JSON_SCHEMA as SchemaNode),
  })

/** The message's text as a JSON object, or `undefined` when it is prose. */
function jsonObject(text: string): Record<string, unknown> | undefined {
  if (!text.trim().startsWith(`{`)) return undefined
  const value = parse(text)
  return value !== null && typeof value === `object` && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** The outcome of a run whose turn failed: the `subtype` Claude Code's own failures carry. */
const failedOutcome = (message: string): RunOutcome => ({
  costMicros: null,
  turns: null,
  result: { subtype: `error_during_execution`, error: message.slice(0, 500) },
})

/** The outcome of a turn that ended on prose rather than the answer. */
const NO_ANSWER: RunOutcome = {
  costMicros: null,
  turns: null,
  result: { subtype: `success`, answer_error: `the last message is no JSON answer` },
}

/**
 * The tool line of a completed item, naming the kind of tool and a path, never a command or an
 * argument: either can carry a secret. Only a subagent's start counts, not its later messages.
 */
function toolLines(item: unknown): string[] {
  const kind = (item as { type: string }).type
  if (kind === `command_execution`) return [`Shell`]
  if (kind === `web_search`) return [`Web search`]
  const change = FileChange(item)
  if (!(change instanceof type.errors)) {
    return change.changes.map((file) => `Edit: ${file.path.slice(0, TOOL_DETAIL_MAX)}`)
  }
  const mcp = McpCall(item)
  if (!(mcp instanceof type.errors)) {
    return [`MCP: ${`${mcp.server}/${mcp.tool}`.slice(0, TOOL_DETAIL_MAX)}`]
  }
  const collab = Collab(item)
  if (!(collab instanceof type.errors) && collab.tool === `spawn_agent`) return [`Agent`]
  return []
}

/**
 * What a batch of `codex exec --json` lines shows, for `run`, whose model prices the usage.
 * `state` is what the run's earlier batches left: whether the last message was prose or the
 * answer, so a turn that ends a batch after its last message still knows it.
 *
 * A tool-free review accepts exactly one completed turn, with just one structured message.
 * Its pending answer and any failure survive a restart. For regular runs:
 *
 * - A completed `agent_message` is the activity. One whose text is a JSON object is the answer
 *   (`--output-schema` makes the last message one): it becomes the outcome at once, with
 *   `subtype` `success`, so an answer read a minute before its `turn.completed` is never lost.
 * - A `turn.completed` is one call whose id is the run's id, since one run is one thread and its
 *   usage is the thread's total: `addCall` replaces it. A turn that ended on prose has no answer.
 * - A `turn.failed` or a top-level `error` is a failed outcome.
 * - Every other completed item is a tool line ({@link toolLines}). Codex reports no limits in
 *   the stream; `readCodexLimits` reads them from its session file.
 */
export function readCodexEvents(
  lines: readonly string[],
  run: Run,
  state?: StreamState | null,
): StreamFacts {
  const facts: StreamFacts = { tools: [], activity: null, calls: [], outcome: null, limits: null }
  const review = run.mode === RunMode.Read
  // An empty batch is a line longer than splitChunk's byte limit.
  let phase = lines.length ? state?.review : `failed` as const
  let lastMessage = state?.lastMessage
  for (const line of lines) {
    if (!line.trim()) continue
    const value = review ? reviewValue(line) : parse(line)
    const turn = TurnCompleted(value)
    if (!(turn instanceof type.errors)) {
      const { input_tokens = 0, cached_input_tokens = 0, output_tokens = 0 } = turn.usage
      facts.calls.push({
        id: run.id,
        model: codexModel(run.model),
        usage: {
          input_tokens: Math.max(0, input_tokens - cached_input_tokens),
          cache_read_input_tokens: cached_input_tokens,
          output_tokens,
        },
      })
      if (!review && lastMessage === `prose`) facts.outcome = NO_ANSWER
    }
    if (review) {
      if (phase === undefined && ReviewThread.allows(value)) phase = `thread`
      else if (phase === `thread` && TurnStarted.allows(value)) phase = `turn`
      else if (phase === `turn` && ReviewMessage.allows(value)) {
        phase = { answer: value.item.text }
      } else if (
        typeof phase === `object` && ReviewEnd.allows(value) &&
        value.usage.input_tokens !== undefined && value.usage.cached_input_tokens !== undefined &&
        value.usage.output_tokens !== undefined &&
        value.usage.cached_input_tokens <= value.usage.input_tokens
      ) {
        const answer = reviewValue(phase.answer)
        if (answer && Object.keys(answer).every((key) => ANSWER_FIELDS.has(key))) {
          facts.outcome = answerOutcome(answer)
        }
        phase = facts.outcome && !facts.outcome.result.answer_error ? `complete` : `failed`
      } else phase = `failed`
      continue
    }
    if (!(turn instanceof type.errors) || value === undefined) continue
    const failure = Failure(value)
    if (!(failure instanceof type.errors)) {
      facts.outcome = failedOutcome(`error` in failure ? failure.error.message : failure.message)
      continue
    }
    const completed = ItemCompleted(value)
    if (completed instanceof type.errors) continue
    const message = AgentMessage(completed.item)
    if (message instanceof type.errors) {
      facts.tools.push(...toolLines(completed.item))
      continue
    }
    const answer = jsonObject(message.text)
    if (answer === undefined) {
      if (message.text.trim()) facts.activity = message.text.trim().slice(0, ACTIVITY_MAX)
      lastMessage = `prose`
      continue
    }
    facts.outcome = answerOutcome(answer)
    if (typeof answer.summary === `string` && answer.summary.trim()) {
      facts.activity = answer.summary.trim().slice(0, ACTIVITY_MAX)
    }
    lastMessage = `answer`
  }
  if (review) {
    facts.state = { review: phase }
    if (phase === `failed`) facts.outcome = failedOutcome(`invalid Codex review stream`)
  } else if (lastMessage) facts.state = { lastMessage }
  return facts
}

/**
 * The words of Codex's error when the plan's usage limit refused a request. Unconfirmed: no page
 * quotes the message, so this matches the phrase its source and help pages use.
 */
const LIMIT_TEXT = /usage limit|hit your (?:[\w-]+ )?limit/i

/**
 * The refusal at the account's usage limit `lines` show, or `null`: a `turn.failed` or `error`
 * in the limit's words that no later `turn.completed` followed. Codex names no reset there, so the
 * hold comes from the account's last reading (`holdAccount`), which `readCodexLimits` keeps.
 */
export function readCodexRefusal(lines: readonly string[]): LimitRefusal | null {
  let refused = false
  for (const line of lines) {
    if (!line.trim()) continue
    const value = parse(line)
    if (!(TurnCompleted(value) instanceof type.errors)) {
      refused = false
      continue
    }
    const failure = Failure(value)
    if (failure instanceof type.errors) continue
    if (LIMIT_TEXT.test(`error` in failure ? failure.error.message : failure.message)) {
      refused = true
    }
  }
  return refused ? { resetsAt: null, weeklyReset: null, signIn: false } : null
}

/** How many bytes of the start of `events.jsonl` are read for the thread's id. */
const HEAD_BYTES = 64 * 1024

/** How many bytes from the end of a session file are read for its latest `token_count`. */
export const SESSION_TAIL_BYTES = 256 * 1024

/** How many of the newest day folders of `sessions/` are searched for a run's session file. */
export const SESSION_DAYS = 3

const ThreadStarted = type({ type: `'thread.started'`, thread_id: /^[0-9a-f-]{8,64}$/ })
const ReviewThread = ThreadStarted.onUndeclaredKey(`reject`)
const TurnStarted = type({ type: `'turn.started'`, "+": `reject` })

/** The thread id the first lines of `events` name, or `null` before `thread.started`. */
export async function readThreadId(files: RunFilesPort, events: string): Promise<string | null> {
  const bytes = await files.readFrom(events, 0, HEAD_BYTES)
  if (!bytes) return null
  for (const line of new TextDecoder().decode(bytes).split(`\n`)) {
    const started = ThreadStarted(parse(line))
    if (!(started instanceof type.errors)) return started.thread_id
  }
  return null
}

/** `names` that match `pattern`, newest (largest) first. */
const newest = (names: string[], pattern: RegExp) =>
  names.filter((n) => pattern.test(n)).sort().reverse()

/** The {@link SESSION_DAYS} newest `sessions/YYYY/MM/DD` folders under `codexHomeDir`. */
export async function sessionDays(
  files: AccountFilesPort,
  codexHomeDir: string,
): Promise<string[]> {
  const root = `${codexHomeDir}/sessions`
  const days: string[] = []
  for (const year of newest(await files.list(root), /^\d{4}$/)) {
    for (const month of newest(await files.list(`${root}/${year}`), /^\d{2}$/)) {
      for (const day of newest(await files.list(`${root}/${year}/${month}`), /^\d{2}$/)) {
        days.push(`${root}/${year}/${month}/${day}`)
        if (days.length === SESSION_DAYS) return days
      }
    }
  }
  return days
}

/**
 * The session file of `threadId` under `codexHomeDir`: `sessions/YYYY/MM/DD/rollout-…-<id>.jsonl`,
 * searched in the {@link SESSION_DAYS} newest day folders, or `null`.
 */
export async function findSessionFile(
  files: AccountFilesPort,
  codexHomeDir: string,
  threadId: string,
): Promise<string | null> {
  for (const dir of await sessionDays(files, codexHomeDir)) {
    const name = (await files.list(dir))
      .find((entry) => entry.startsWith(`rollout-`) && entry.endsWith(`-${threadId}.jsonl`))
    if (name) return `${dir}/${name}`
  }
  return null
}

/**
 * How many bytes of a rollout file's start are read for its first line, the `session_meta` that
 * says which thread spawned it; a first line longer than this is no child's.
 */
export const ROLLOUT_HEAD_BYTES = 256 * 1024

/**
 * A rollout's first line when a subagent wrote it: its thread and the thread that spawned it. Only
 * the first line names the file's own thread: a forked child copies its parent's meta after it.
 */
const ChildMeta = type({
  type: `'session_meta'`,
  payload: {
    id: `0 < string <= 64`,
    source: { subagent: { thread_spawn: { parent_thread_id: `0 < string <= 64` } } },
  },
})

/** The model the turns after a rollout's `turn_context` run on. */
const TurnContext = type({ type: `'turn_context'`, payload: { model: `0 < string <= 128` } })

const RolloutUsage = type({
  "input_tokens?": tokens,
  "cached_input_tokens?": tokens,
  "output_tokens?": tokens,
})

/**
 * A rollout's usage after a call: the thread's total so far and the last call's. `info` is null on
 * an event that carries only the limits.
 */
const RolloutTokens = type({
  type: `'event_msg'`,
  payload: {
    type: `'token_count'`,
    info: type({ total_token_usage: RolloutUsage, last_token_usage: RolloutUsage }).or(`null`),
  },
})

/**
 * The thread that wrote rollout `path` and the one that spawned it, read from the file's first line
 * within {@link ROLLOUT_HEAD_BYTES}; `null` for a file that is gone, unreadable, or not a child's.
 */
async function readChildMeta(
  files: AccountFilesPort,
  path: string,
): Promise<{ id: string; parent: string } | null> {
  const bytes = await files.readFrom(path, 0, ROLLOUT_HEAD_BYTES).catch(() => null)
  if (!bytes) return null
  const text = new TextDecoder().decode(bytes)
  const end = text.indexOf(`\n`)
  if (end < 0 && bytes.length === ROLLOUT_HEAD_BYTES) return null
  const meta = ChildMeta(parse(end < 0 ? text : text.slice(0, end)))
  if (meta instanceof type.errors) return null
  return { id: meta.payload.id, parent: meta.payload.source.subagent.thread_spawn.parent_thread_id }
}

/**
 * The cost in micros of the calls in child rollout `path`, read with the bounded `readLines`, each
 * priced alone with `callCost` (a long prompt's rate applies per call). A call is a `token_count` whose thread total differs from
 * the one before it, priced from its last call's usage at the model of the latest `turn_context`,
 * or `model` before one; an unpriced model counts 0.
 */
async function childMicros(files: AccountFilesPort, path: string, model: string): Promise<number> {
  let micros = 0
  let current = model
  let previous = ``
  for await (const line of readLines(files, path)) {
    // Most lines are messages and tool output: only these two kinds are worth parsing.
    if (!line.includes(`"turn_context"`) && !line.includes(`"token_count"`)) continue
    const value = parse(line)
    const turn = TurnContext(value)
    if (!(turn instanceof type.errors)) {
      current = turn.payload.model
      continue
    }
    const count = RolloutTokens(value)
    if (count instanceof type.errors || !count.payload.info) continue
    const total = JSON.stringify(count.payload.info.total_token_usage)
    if (total === previous) continue
    previous = total
    const { input_tokens = 0, cached_input_tokens = 0, output_tokens = 0 } =
      count.payload.info.last_token_usage
    micros += callCost(current, {
      input_tokens: Math.max(0, input_tokens - cached_input_tokens),
      cache_read_input_tokens: cached_input_tokens,
      output_tokens,
    }) ?? 0
  }
  return micros
}

/**
 * The cost in micros of the subagents Codex spawned itself during run `events`, which its stream
 * never counts: each writes its own rollout under `codexHomeDir`'s {@link SESSION_DAYS} newest day
 * folders. A child is a rollout whose first line names the run's thread, or another child, as the
 * thread that spawned it; each thread counts once, never the run's own. `model` is the run's Codex
 * model, which prices a child's calls until its `turn_context` names another. A child file that is
 * gone or unreadable counts 0, and the others still count. 0 before the run's thread started.
 */
export async function readCodexChildCost(
  files: { run: RunFilesPort; account: AccountFilesPort },
  codexHomeDir: string,
  events: string,
  model: string,
): Promise<number> {
  const thread = await readThreadId(files.run, events)
  if (!thread) return 0
  const spawned = new Map<string, { id: string; path: string }[]>()
  for (const dir of await sessionDays(files.account, codexHomeDir)) {
    for (const name of await files.account.list(dir)) {
      if (!name.startsWith(`rollout-`) || !name.endsWith(`.jsonl`)) continue
      const meta = await readChildMeta(files.account, `${dir}/${name}`)
      if (!meta) continue
      const siblings = spawned.get(meta.parent) ?? []
      siblings.push({ id: meta.id, path: `${dir}/${name}` })
      spawned.set(meta.parent, siblings)
    }
  }
  const seen = new Set([thread])
  const queue = [thread]
  let micros = 0
  for (let parent = queue.shift(); parent !== undefined; parent = queue.shift()) {
    for (const child of spawned.get(parent) ?? []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      queue.push(child.id)
      micros += await childMicros(files.account, child.path, model).catch(() => 0)
    }
  }
  return micros
}

const Window = type({
  used_percent: `number >= 0`,
  window_minutes: `number.integer > 0`,
  // Unix seconds, before the year 5100: a Date can hold it.
  "resets_at?": `0 < number.integer < 100000000000 | null`,
})

const TokenCount = type({
  type: `'event_msg'`,
  payload: {
    type: `'token_count'`,
    "rate_limits?": type({ "primary?": Window.or(`null`), "secondary?": Window.or(`null`) })
      .or(`null`),
  },
})

/** One window of a reading: its percent may pass 100 and is capped there; `seconds` is Unix time. */
export const usageWindow = (percent: number, seconds?: number | null): UsageWindow => ({
  percent: Math.min(100, Math.round(percent)),
  resetsAt: seconds ? new Date(seconds * 1000) : null,
})

/** The windows Codex's plans have, by length in minutes: five hours and one week. */
export const SESSION_MINUTES = 300

/**
 * The reading the newest `token_count` with limits in session-file `lines` holds, or `null`. A
 * window is placed by its `window_minutes`, never by being `primary` or `secondary`, since the
 * source does not promise the order; its percent may pass 100 and is capped there.
 */
export function readTokenCount(lines: readonly string[]): UsageReading | null {
  let reading: UsageReading | null = null
  for (const line of lines) {
    if (!line.trim()) continue
    const event = TokenCount(parse(line))
    if (event instanceof type.errors || !event.payload.rate_limits) continue
    const { primary, secondary } = event.payload.rate_limits
    const next: UsageReading = { session: null, weekly: null }
    for (const window of [primary, secondary]) {
      if (!window) continue
      const value = usageWindow(window.used_percent, window.resets_at)
      if (window.window_minutes === SESSION_MINUTES) next.session = value
      if (window.window_minutes === WEEKLY_MINUTES) next.weekly = value
    }
    if (next.session || next.weekly) reading = next
  }
  return reading
}

/**
 * The account's usage after run `events` started, read from Codex's own session file of the run's
 * thread under `codexHomeDir` (its last {@link SESSION_TAIL_BYTES}), or `null` when the thread,
 * its file or a `token_count` with limits is not there yet. Codex keeps the limits there only: its
 * `--json` stream carries none.
 */
export async function readCodexLimits(
  files: { run: RunFilesPort; account: AccountFilesPort },
  codexHomeDir: string,
  events: string,
): Promise<UsageReading | null> {
  const thread = await readThreadId(files.run, events)
  if (!thread) return null
  const path = await findSessionFile(files.account, codexHomeDir, thread)
  if (!path) return null
  const size = await files.account.size(path)
  if (!size) return null
  const from = Math.max(0, size - SESSION_TAIL_BYTES)
  const bytes = await files.account.readFrom(path, from, SESSION_TAIL_BYTES)
  if (!bytes) return null
  const lines = new TextDecoder().decode(bytes).split(`\n`)
  return readTokenCount(from === 0 ? lines : lines.slice(1))
}
