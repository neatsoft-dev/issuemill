/**
 * The coding agent a run starts. Each account signs in to one provider,
 * so a project's account also chooses its agent, and limits and pace stay per account.
 *
 * @module
 */
import { DEFAULT_ACCOUNT } from "./account.ts"
import { RunMode } from "./run-mode.ts"

/** A coding agent the engine can run. The numbers are stored in `provider` columns. */
export enum Provider {
  Claude = 1,
  Codex = 2,
  Antigravity = 3,
}

/** Each provider's name, as the API and the docs spell it. */
export const PROVIDER_NAMES: Record<Provider, string> = {
  [Provider.Claude]: `claude`,
  [Provider.Codex]: `codex`,
  [Provider.Antigravity]: `antigravity`,
}

/** An account the host has a sign-in for, with the agent that sign-in is for. */
export interface OfferedAccount {
  account: string
  provider: Provider
}

/**
 * The account and agent a run of `mode` starts on, given its project's `account` and that
 * account's `provider`. Read and planning runs rely on Claude Code's per-command allow list, which
 * no other agent has, so they run on the project's account only when it is Claude's, else on
 * {@link DEFAULT_ACCOUNT} with Claude Code. Write and lead runs use the project's account whatever
 * its provider.
 */
export function runPlacement(mode: RunMode, account: string, provider: Provider): OfferedAccount {
  const readOnly = mode === RunMode.Read || mode === RunMode.Plan
  if (readOnly && provider !== Provider.Claude) {
    return { account: DEFAULT_ACCOUNT, provider: Provider.Claude }
  }
  return { account, provider }
}
