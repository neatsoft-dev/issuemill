import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { Provider, RunMode } from "@domain/engine"
import type { AccountFilesPort } from "./account-token.ts"
import { agentFor, agentOf, agyAgent, claudeAgent, codexAgent, offeredAccounts } from "./agent.ts"
import { claudeArgs } from "./claude-args.ts"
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

Deno.test(`#1782 Claude refuses unnamed runs and passes only a validated account to the launcher`, () => {
  for (const account of [undefined, ``, `--setup`, `../bad`]) {
    expect(() => claudeAgent.args({ ...RUN, account }, PATHS, null)).toThrow()
  }
  expect(claudeAgent.args(RUN, PATHS, null).slice(0, 3)).toEqual([`claude-as`, `team-2`, `-p`])
})
