/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { Provider, RunMode } from "@domain/engine"
import type { AccountFilesPort } from "./account-token.ts"
import { agentFor, agentOf, claudeAgent, codexAgent, offeredAccounts } from "./agent.ts"
import { claudeArgs } from "./claude-args.ts"
import { LIMIT_REFUSAL_EVENTS } from "./testing/limit-refusal.ts"
import { RUN } from "./testing/sample.ts"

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
})

Deno.test(`the Claude agent starts the same claude command line, harness included`, () => {
  const run = { ...RUN, mode: RunMode.Write }
  const harness = { agents: {}, rulesFile: `/h/rules.md` }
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
})

Deno.test(`the Claude agent hands its token over in CLAUDE_CODE_OAUTH_TOKEN only`, () => {
  expect(claudeAgent.signInEnv(`fake-token`)).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: `fake-token` })
})

Deno.test(`the Claude agent hands an API key over in ANTHROPIC_API_KEY only`, () => {
  expect(claudeAgent.signInEnv(`sk-ant-api03-fake-key`)).toEqual({
    ANTHROPIC_API_KEY: `sk-ant-api03-fake-key`,
  })
})

Deno.test(`the Claude agent reads its stream's refusal at the usage limit`, () => {
  expect(claudeAgent.readRefusal(LIMIT_REFUSAL_EVENTS)).not.toBeNull()
  expect(claudeAgent.readEvents([`{not json`], RUN).outcome).toBeNull()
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
