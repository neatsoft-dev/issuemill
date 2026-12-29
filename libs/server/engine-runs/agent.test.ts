import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { Provider, RunMode } from "@domain/engine"
import type { AccountFilesPort } from "./account-token.ts"
import { agentFor, agentOf, agyAgent, claudeAgent, codexAgent, offeredAccounts } from "./agent.ts"
import { claudeArgs } from "./claude-args.ts"
import { accountHost } from "./testing/account-host.ts"
import { LIMIT_REFUSAL_EVENTS } from "./testing/limit-refusal.ts"
import { RUN as SAMPLE } from "./testing/sample.ts"

const RUN = { ...SAMPLE, account: `team-2` }

const PATHS = {
  dir: `/state/runs/id`,
  stopFlag: `/state/runs/id/stop`,
  messages: `/state/runs/id/messages`,
}

Deno.test(`a run starts its own provider's agent, Claude Code when it names none`, () => {
  expect(agentOf(RUN)).toBe(claudeAgent)
  expect(agentOf({ ...RUN, provider: Provider.Claude })).toBe(claudeAgent)
  expect(agentOf({ ...RUN, provider: Provider.Codex })).toBe(codexAgent)
  expect(agentFor(Provider.Claude)).toBe(claudeAgent)
  expect(agentFor(Provider.Codex)).toBe(codexAgent)
  expect(agentFor(Provider.Antigravity)).toBe(agyAgent)
})

const TREE = `/home/owner/sync/code/worktrees/shop/fix/a`

/** A path only a command's output or a message quotes. */
const QUOTED = `/home/owner/sync/code/worktrees/shop/fix/other`

const claude = (type: string, ...content: unknown[]) =>
  JSON.stringify({ type, message: { content } })

const codex = (item: unknown, type = `item.completed`) => JSON.stringify({ type, item })

const agy = (step: Record<string, unknown>) =>
  JSON.stringify({ event: `step_update`, step_update: { conversation_id: `c`, ...step } })

/** A command item naming {@link TREE}, its output quoting {@link QUOTED}. */
const COMMAND = {
  type: `command_execution`,
  command: `cd ${TREE}`,
  aggregated_output: QUOTED,
}

/** What each provider's reader takes from a one-line log; `null`: a shape it does not know. */
const TOOL_INPUT: Record<Provider, [name: string, line: string, taken: string | null][]> = {
  [Provider.Claude]: [
    [
      `every string of a tool_use input, however deep`,
      claude(`assistant`, {
        type: `tool_use`,
        input: { command: `ls`, list: [`a`, { deep: `b` }], count: 3 },
      }),
      `ls\na\nb`,
    ],
    [`no text`, claude(`assistant`, { type: `text`, text: QUOTED }), ``],
    [`no user line`, claude(`user`, { type: `tool_use`, input: { command: QUOTED } }), ``],
    [`no tool result`, claude(`user`, { type: `tool_result`, content: QUOTED }), ``],
    [`no system line`, JSON.stringify({ type: `system`, cwd: QUOTED }), ``],
    [`no result line`, JSON.stringify({ type: `result`, result: QUOTED }), ``],
    [`no content that is not a list`, JSON.stringify({ type: `assistant`, message: {} }), ``],
    [`a Codex line`, codex(COMMAND), null],
    [`an unknown type`, JSON.stringify({ type: `rate_limit_event`, path: QUOTED }), null],
  ],
  [Provider.Codex]: [
    [`a command, not its output`, codex(COMMAND), `cd ${TREE}`],
    [`a command still running`, codex(COMMAND, `item.started`), `cd ${TREE}`],
    [`a command updated`, codex(COMMAND, `item.updated`), `cd ${TREE}`],
    [
      `each changed path`,
      codex({ type: `file_change`, changes: [{ path: TREE }, { path: `b` }] }),
      `${TREE}\nb`,
    ],
    [
      `an MCP call's arguments, not its result or error`,
      codex({
        type: `mcp_tool_call`,
        server: `s`,
        tool: `t`,
        arguments: { list: [TREE] },
        result: QUOTED,
        error: { message: QUOTED },
      }),
      TREE,
    ],
    [`a subagent's prompt`, codex({ type: `collab_tool_call`, prompt: TREE }), TREE],
    [`no missing prompt`, codex({ type: `collab_tool_call`, prompt: null }), ``],
    [`no message`, codex({ type: `agent_message`, text: QUOTED }), ``],
    [`no error item`, codex({ type: `error`, message: QUOTED }), ``],
    [`no unknown item`, codex({ type: `new_item`, command: QUOTED }), ``],
    [`no command that is not text`, codex({ type: `command_execution`, command: [QUOTED] }), ``],
    [`no file change without changes`, codex({ type: `file_change` }), ``],
    [`no item that is missing`, codex(undefined), ``],
    ...[`thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `error`].map(
      (type): [string, string, string] => [
        `no ${type} line`,
        JSON.stringify({ type, message: QUOTED }),
        ``,
      ],
    ),
    [`a Claude line`, claude(`assistant`, { type: `tool_use`, input: { command: TREE } }), null],
    [`an Antigravity line`, agy({ tool_info: { parameters: { Path: TREE } } }), null],
  ],
  [Provider.Antigravity]: [
    ...[`ACTIVE`, `DONE`, `ERROR`].map((state): [string, string, string] => [
      `the parameters of a ${state} tool step, not its output or error`,
      agy({
        state,
        tool_info: { parameters: { Path: TREE }, output: QUOTED, error: { message: QUOTED } },
      }),
      TREE,
    ]),
    [
      `a subagent's prompt and workspaces`,
      agy({
        subagent_info: {
          subagents: [{ initial_prompt: `go`, role: QUOTED, workspace_uris: [`file://${TREE}`] }],
        },
      }),
      `go\nfile://${TREE}`,
    ],
    [`no text`, agy({ step_type: `agent_response`, text_delta: QUOTED }), ``],
    [`no init folder`, JSON.stringify({ event: `init`, init: { cwd: QUOTED } }), ``],
    [`no result line`, JSON.stringify({ event: `result`, result: { response: QUOTED } }), ``],
    [`no subagents that are not a list`, agy({ subagent_info: { subagents: QUOTED } }), ``],
    [`a Codex line`, codex(COMMAND), null],
    [`a Claude line`, claude(`assistant`, { type: `tool_use`, input: { command: TREE } }), null],
  ],
}

for (const [provider, rows] of Object.entries(TOOL_INPUT)) {
  const agent = agentFor(Number(provider) as Provider)
  for (const [name, line, taken] of rows) {
    Deno.test(`${Provider[agent.provider]} tool input: ${name}`, () => {
      expect(agent.ownToolInput(line)).toBe(taken)
    })
  }
  Deno.test(`${Provider[agent.provider]} tool input: blank, broken and cut-off logs`, () => {
    const cut = rows[0][1].slice(0, -5)
    expect([``, ` \n\n`].map((log) => agent.ownToolInput(log))).toEqual([``, ``])
    expect([`not json`, cut, `null`, `[]`].map((log) => agent.ownToolInput(log)))
      .toEqual([null, null, null, null])
    // A broken line beside a known one is skipped, and the known one still counts.
    expect(agent.ownToolInput(`${cut}\n${rows[0][1]}\nnot json`)).toBe(rows[0][2])
  })
}

Deno.test(`Codex and Antigravity read their subagents' cost, which their streams leave out`, () => {
  expect(codexAgent.readChildCost).toBeDefined()
  expect(agyAgent.readChildCost).toBeDefined()
})

Deno.test(`a provider number with no agent is refused, naming the number`, () => {
  expect(() => agentFor(9 as Provider)).toThrow(`no coding agent for provider 9`)
})

Deno.test(`the Claude agent starts the same claude command line, harness included`, () => {
  const run = { ...RUN, mode: RunMode.Write }
  const harness = { agents: {}, rulesFile: `/h/rules.md`, rules: `# Rules\n` }
  const args = claudeAgent.args(run, PATHS, harness)
  expect(args).toEqual(claudeArgs(run, PATHS.stopFlag, PATHS.messages, harness))
  expect(args).toContain(`/h/rules.md`)
})

Deno.test(`the Claude agent starts the same claude command line and writes no file`, () => {
  expect(claudeAgent.args(RUN, PATHS, null)).toEqual(
    claudeArgs(RUN, PATHS.stopFlag, PATHS.messages, null),
  )
  expect(claudeAgent.runFiles(PATHS)).toEqual([])
  expect(claudeAgent.reportsCost).toBe(true)
  expect(claudeAgent.enforcesBudget).toBe(true)
  expect(claudeAgent.readLimits).toBeUndefined()
  expect(claudeAgent.readChildCost).toBeUndefined()
})

Deno.test(`the named launcher reads its own token`, () => {
  expect(claudeAgent.signInEnv(`fake-token`)).toEqual({})
})

Deno.test(`the Claude agent hands an API key over in ANTHROPIC_API_KEY only`, () => {
  expect(claudeAgent.signInEnv(`sk-ant-api03-fake-key`)).toEqual({
    ANTHROPIC_API_KEY: `sk-ant-api03-fake-key`,
  })
})

Deno.test(`the Claude agent reads its stream's refusal at the usage limit`, () => {
  expect(claudeAgent.readRefusal(LIMIT_REFUSAL_EVENTS)).not.toBeNull()
})

Deno.test(`the Claude agent reads its stream's facts, and none from a line that is no JSON`, () => {
  expect(claudeAgent.readEvents([`{not json`], RUN, null)).toEqual({
    tools: [],
    activity: null,
    calls: [],
    outcome: null,
    limits: null,
  })
  const call = JSON.stringify({
    type: `assistant`,
    message: {
      id: `msg_1`,
      model: `claude-opus-4-7`,
      usage: { input_tokens: 10, output_tokens: 2 },
      content: [
        { type: `text`, text: `Reading the brief.` },
        { type: `tool_use`, name: `Bash`, input: { description: `List files`, command: `ls` } },
      ],
    },
  })
  expect(claudeAgent.readEvents([call], RUN, { thinking: 7 })).toEqual({
    tools: [`Bash: List files`],
    activity: `Reading the brief.`,
    calls: [{
      id: `msg_1`,
      model: `claude-opus-4-7`,
      usage: { input_tokens: 10, output_tokens: 0 },
    }, {
      model: `claude-opus-4-7`,
      // 18 characters of text, "Bash" and its 43 of input, halved, and the 7 pending thinking.
      usage: { output_tokens: 40 },
      // The message's own prompt picks the output's rate.
      prompt: 10,
    }],
    outcome: null,
    limits: null,
  })
})

Deno.test(`the accounts on offer list every agent's sign-ins, a name under two twice`, async () => {
  const folders: Record<string, string[]> = {
    [`/home/owner/.config`]: [`claude-personal`, `claude-both`, `codex-both`, `codex-work`, `x`],
    [`/home/owner/.config/codex-both`]: [`auth.json`],
    [`/home/owner/.config/codex-work`]: [`auth.json`, `sessions`],
  }
  const tokens: Record<string, string> = {
    [`/home/owner/.config/claude-personal/token`]: `fake-personal`,
    [`/home/owner/.config/claude-both/token`]: `fake-both`,
  }
  const files: AccountFilesPort = {
    readFrom: (path) =>
      Promise.resolve(tokens[path] ? new TextEncoder().encode(tokens[path]) : null),
    list: (path) => Promise.resolve(folders[path] ?? []),
    size: () => Promise.resolve(null),
  }
  expect(await offeredAccounts(files, `/home/owner`)).toEqual([
    { account: `both`, provider: Provider.Claude },
    { account: `personal`, provider: Provider.Claude },
    { account: `both`, provider: Provider.Codex },
    { account: `work`, provider: Provider.Codex },
  ])
})

Deno.test(`#3056 only explicit agy aliases share quota while keeping separate offers`, async () => {
  const home = `/home/owner`
  const aliases = [`agy-personal`, `agy-work`, `agy-team`]
  const markers: Record<string, string> = {}
  const { port, reads } = accountHost(markers)
  const host = { ...port, agyOnPath: () => Promise.resolve(true) }
  const provider = Provider.Antigravity
  const primary = { account: `agy`, provider }
  expect(await offeredAccounts(host, home)).toEqual([primary])
  for (const name of aliases) markers[`${home}/.config/issuemill/agy-aliases/${name}/.keep`] = ``
  expect(await offeredAccounts(host, home)).toEqual([
    primary,
    ...aliases.map((account) => ({ account, provider, quotaPrimary: `agy` })),
  ])
  expect(reads).toHaveLength(2)
  markers[`${home}/.config/agy-agy-work/.keep`] = ``
  expect(await offeredAccounts(host, home)).toEqual([{ account: `agy-work`, provider }])
})

Deno.test(`#1782 Claude refuses unnamed runs and passes only a validated account to the launcher`, () => {
  for (const account of [undefined, ``, `--setup`, `../bad`]) {
    expect(() => claudeAgent.args({ ...RUN, account }, PATHS, null)).toThrow()
  }
  expect(claudeAgent.args(RUN, PATHS, null).slice(0, 3)).toEqual([`claude-as`, `team-2`, `-p`])
})
