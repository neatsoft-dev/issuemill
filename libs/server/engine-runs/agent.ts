/**
 * The coding agents a run can start (docs/engine-providers.md). One {@link Agent} per provider
 * holds everything the engine knows only of that agent's CLI: its command line, its sign-in on the
 * host, and what its event stream says. The supervisor, the ingest and `finish` reach the CLI only
 * through it. Claude Code is the first, Codex the second, Antigravity the third.
 *
 * @module
 */
import { type OfferedAccount, Provider } from "@domain/engine"
import {
  type AccountFilesPort,
  ANTHROPIC_API_KEY_PREFIX,
  readClaudeSignIn,
  signedInAccounts,
  type SignInReading,
} from "./account-token.ts"
import { accountsUnder } from "./account-token.ts"
import {
  agyAccounts,
  agyArgs,
  agyModel,
  agyRunEnv,
  agyRunFiles,
  agyStdin,
  agyToolInput,
  checkAgyHook,
  readAgyChildCost,
  readAgyEvents,
  readAgyRefusal,
  readAgySignIn,
} from "./agy.ts"
import { claudeArgs } from "./claude-args.ts"
import type { Harness } from "./harness.ts"
import {
  codexArgs,
  codexModel,
  codexRunFiles,
  codexToolInput,
  readCodexChildCost,
  readCodexEvents,
  readCodexLimits,
  readCodexRefusal,
  readCodexSignIn,
} from "./codex.ts"
import type { RunFilesPort } from "./files.ts"
import { type LimitRefusal, readRefusal } from "./limit-refusal.ts"
import type { Run } from "./run.ts"
import { claudeToolInput, readEvents, type StreamFacts, type StreamState } from "./stream.ts"
import type { UsageReading } from "./usage.ts"

/** The run's files a command line names: its folder, the stop flag and the owner's messages. */
export interface AgentPaths {
  dir: string
  stopFlag: string
  messages: string
}

/** The host's files a limits reader needs: the run's own and the account's sign-in folder. */
export interface LimitFiles {
  run: RunFilesPort
  account: AccountFilesPort
}

/** One coding agent the engine can run. */
export interface Agent {
  provider: Provider
  /**
   * The command line of `run`; the brief comes on standard input, in the form {@link stdin}
   * gives. Claude Code's adds the
   * installation's agents and rules from `harness` (`null` adds nothing); the other agents' take
   * neither, and read the rules in front of the brief instead (`supervise`).
   */
  args(run: Run, paths: AgentPaths, harness: Harness | null, apiKey?: boolean): string[]
  /** What the CLI reads on standard input for the prompt `text`; absent → the text as it is. */
  stdin?(text: string): string
  /** Files the command line names, which the supervisor writes into the run's folder first. */
  runFiles(paths: AgentPaths): { path: string; text: string }[]
  /**
   * What signs this agent in as `account` on the host, or none, with the cause when the reader
   * names one: the run never starts then, and no other account is tried. Never logged, stored or
   * printed.
   */
  readSignIn(files: AccountFilesPort, home: string, account: string): Promise<SignInReading>
  /** The accounts this agent has a sign-in for on the host, by name. */
  signedInAccounts(files: AccountFilesPort, home: string): Promise<string[]>
  /** The variables that hand the child the sign-in {@link readSignIn} gave. */
  signInEnv(signIn: string): Record<string, string>
  /** Any other variables the run's CLI needs, such as where its hook script is. */
  runEnv?(paths: AgentPaths): Record<string, string>
  /**
   * What a batch of `run`'s stream lines shows. `state` is what the run's earlier batches left
   * (`StreamFacts.state`), null for the first batch or a reader that carries nothing.
   */
  readEvents(lines: readonly string[], run: Run, state: StreamState | null): StreamFacts
  /**
   * The refusal at the account's usage limit the stream's last lines show, or `null`. `stderr` is
   * the run's last stderr lines, for an agent that writes its refusal there.
   */
  readRefusal(lines: readonly string[], stderr?: readonly string[]): LimitRefusal | null
  /**
   * The text of the tool calls the run made itself, from its event log `events`; `null` when a
   * non-empty log holds no line this reader knows.
   */
  ownToolInput(events: string): string | null
  /**
   * Whether the CLI reports the run's cost itself. When it does not, the run's cost is the
   * engine's estimate from its calls, plus {@link readChildCost} when the agent has one.
   */
  reportsCost: boolean
  /**
   * Whether the CLI stops at the run's budget and turns itself. When it does not, the supervisor
   * stops a run whose estimate passes its budget; turns go unenforced.
   */
  enforcesBudget: boolean
  /**
   * The account's usage as the CLI recorded it during the run, for an agent whose stream carries
   * none: `signIn` is what {@link readSignIn} gave, `events` the run's stream file.
   */
  readLimits?(files: LimitFiles, signIn: string, events: string): Promise<UsageReading | null>
  /**
   * The cost in micros of the subagents the CLI spawned itself during `run`, which its stream does
   * not count, for an agent whose subagents write their own files on the host: `signIn` is what
   * {@link readSignIn} gave, `events` the run's stream file. `finish` adds it to the estimate.
   */
  readChildCost?(files: LimitFiles, signIn: string, events: string, run: Run): Promise<number>
}

/**
 * The named launcher reads its subscription token. Only an explicit API key goes in the environment.
 */
export const claudeAgent: Agent = {
  provider: Provider.Claude,
  args: (run, paths, harness, apiKey) =>
    claudeArgs(run, paths.stopFlag, paths.messages, harness, apiKey),
  runFiles: () => [],
  readSignIn: readClaudeSignIn,
  signedInAccounts,
  signInEnv: (signIn): Record<string, string> =>
    signIn.startsWith(ANTHROPIC_API_KEY_PREFIX) ? { ANTHROPIC_API_KEY: signIn } : {},
  readEvents: (lines, _run, state) => readEvents(lines, state),
  readRefusal,
  ownToolInput: claudeToolInput,
  reportsCost: true,
  enforcesBudget: true,
}

/**
 * Codex: `codex exec --json` on a ChatGPT plan, signed in by the `auth.json` in its own
 * `CODEX_HOME` folder, which the engine lists but never reads.
 */
export const codexAgent: Agent = {
  provider: Provider.Codex,
  args: codexArgs,
  runFiles: (paths) => codexRunFiles(paths.dir),
  readSignIn: async (files, home, account) => ({
    signIn: await readCodexSignIn(files, home, account),
  }),
  signedInAccounts: (files, home) => accountsUnder(files, home, `codex`, readCodexSignIn),
  signInEnv: (dir) => ({ CODEX_HOME: dir }),
  readEvents: readCodexEvents,
  readRefusal: readCodexRefusal,
  ownToolInput: codexToolInput,
  reportsCost: false,
  enforcesBudget: false,
  readLimits: readCodexLimits,
  readChildCost: (files, signIn, events, run) =>
    readCodexChildCost(files, signIn, events, codexModel(run.model)),
}

/**
 * Antigravity: `agy` in print mode on a Google AI Pro or Ultra plan, signed in through the OS keyring, which
 * the engine never reads. Group aliases share one login ({@link readAgySignIn}).
 */
export const agyAgent: Agent = {
  provider: Provider.Antigravity,
  args: agyArgs,
  stdin: agyStdin,
  runFiles: agyRunFiles,
  readSignIn: async (files, home, account) => {
    const signIn = await readAgySignIn(files, home, account)
    if (signIn) await checkAgyHook(files, home)
    return { signIn }
  },
  signedInAccounts: agyAccounts,
  signInEnv: () => ({}),
  runEnv: agyRunEnv,
  readEvents: (lines, run, state) => readAgyEvents(lines, agyModel(run.model), state),
  readRefusal: readAgyRefusal,
  ownToolInput: agyToolInput,
  reportsCost: false,
  enforcesBudget: false,
  readChildCost: (files, signIn, events, run) =>
    readAgyChildCost(files, signIn, events, agyModel(run.model)),
}

/** Every agent, by provider. */
export const AGENTS: Record<Provider, Agent> = {
  [Provider.Claude]: claudeAgent,
  [Provider.Codex]: codexAgent,
  [Provider.Antigravity]: agyAgent,
}

/** The agent of `provider`; throws for a number with no agent, such as a newer server's. */
export function agentFor(provider: Provider): Agent {
  const agent = AGENTS[provider]
  if (!agent) throw new Error(`no coding agent for provider ${provider}`)
  return agent
}

/** The agent `run` starts: its provider's, Claude Code's for a run recorded before providers. */
export function agentOf(run: Run): Agent {
  return agentFor(run.provider ?? Provider.Claude)
}

interface HostAccount extends OfferedAccount {
  /** Within this provider, aliases use the primary account's quota. Others use their own. */
  quotaPrimary?: string
}

/**
 * Every account signed in on the host under every agent, with its provider. A name signed in
 * under two agents appears twice; the dispatcher offers it under neither (`accountsRecorder`).
 */
export async function offeredAccounts(
  files: AccountFilesPort,
  home: string,
): Promise<HostAccount[]> {
  const offered: HostAccount[] = []
  for (const agent of Object.values(AGENTS)) {
    const accounts = await agent.signedInAccounts(files, home)
    for (const [index, account] of accounts.entries()) {
      const offer: HostAccount = { account, provider: agent.provider }
      // agyAccounts lists the login first, then only verified group aliases.
      if (agent === agyAgent && index > 0) offer.quotaPrimary = accounts[0]
      offered.push(offer)
    }
  }
  return offered
}
