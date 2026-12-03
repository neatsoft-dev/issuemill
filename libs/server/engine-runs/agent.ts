/**
 * The coding agents a run can start. One {@link Agent} per provider holds
 * everything the engine knows only of that agent's CLI: its command line, its sign-in on the host,
 * and what its event stream says. The supervisor, the ingest and `finish` reach the CLI only
 * through it. Claude Code is the first.
 *
 * @module
 */
import { Provider } from "@domain/engine"
import { type AccountFilesPort, readAccountToken, signedInAccounts } from "./account-token.ts"
import { claudeArgs } from "./claude-args.ts"
import { type LimitRefusal, readRefusal } from "./limit-refusal.ts"
import type { Run } from "./run.ts"
import { readEvents, type StreamFacts } from "./stream.ts"

/** The run's files a command line names: the stop flag and the folder of the owner's messages. */
export interface AgentPaths {
  stopFlag: string
  messages: string
}

/** One coding agent the engine can run. */
export interface Agent {
  provider: Provider
  /** The command line of `run`; the brief comes on standard input. */
  args(run: Run, paths: AgentPaths): string[]
  /**
   * What signs this agent in as `account` on the host, or `null` without a sign-in: the run never
   * starts then, and no other account is tried. Never logged, stored or printed.
   */
  readSignIn(files: AccountFilesPort, home: string, account: string): Promise<string | null>
  /** The accounts this agent has a sign-in for on the host, by name. */
  signedInAccounts(files: AccountFilesPort, home: string): Promise<string[]>
  /** The variables that hand the child the sign-in {@link readSignIn} gave. */
  signInEnv(signIn: string): Record<string, string>
  /** What a batch of the stream's lines shows. */
  readEvents(lines: readonly string[]): StreamFacts
  /** The refusal at the account's usage limit the stream's last lines show, or `null`. */
  readRefusal(lines: readonly string[]): LimitRefusal | null
}

/** Claude Code: `claude -p` with a `stream-json` stream, signed in by a setup token. */
export const claudeAgent: Agent = {
  provider: Provider.Claude,
  args: (run, paths) => claudeArgs(run, paths.stopFlag, paths.messages),
  readSignIn: readAccountToken,
  signedInAccounts,
  signInEnv: (token) => ({ CLAUDE_CODE_OAUTH_TOKEN: token }),
  readEvents,
  readRefusal,
}

/** Every agent, by provider. */
const AGENTS: Record<Provider, Agent> = {
  [Provider.Claude]: claudeAgent,
}

/** The agent of `provider`. */
export function agentFor(provider: Provider): Agent {
  return AGENTS[provider]
}

/** The agent `run` starts: its account's provider. Every account is Claude's so far. */
export function agentOf(_run: Run): Agent {
  return claudeAgent
}
