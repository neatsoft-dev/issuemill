/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { Provider } from "@domain/engine"
import { agentFor, agentOf, claudeAgent } from "./agent.ts"
import { claudeArgs } from "./claude-args.ts"
import { LIMIT_REFUSAL_EVENTS } from "./testing/limit-refusal.ts"
import { RUN } from "./testing/sample.ts"

const PATHS = { stopFlag: `/state/runs/id/stop`, messages: `/state/runs/id/messages` }

Deno.test(`every run starts Claude Code until accounts name a provider`, () => {
  expect(agentOf(RUN)).toBe(claudeAgent)
  expect(agentFor(Provider.Claude)).toBe(claudeAgent)
})

Deno.test(`the Claude agent starts the same claude command line`, () => {
  expect(claudeAgent.args(RUN, PATHS)).toEqual(claudeArgs(RUN, PATHS.stopFlag, PATHS.messages))
})

Deno.test(`the Claude agent hands its token over in CLAUDE_CODE_OAUTH_TOKEN only`, () => {
  expect(claudeAgent.signInEnv(`fake-token`)).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: `fake-token` })
})

Deno.test(`the Claude agent reads its stream's refusal at the usage limit`, () => {
  expect(claudeAgent.readRefusal(LIMIT_REFUSAL_EVENTS)).not.toBeNull()
  expect(claudeAgent.readEvents([`{not json`]).outcome).toBeNull()
})
