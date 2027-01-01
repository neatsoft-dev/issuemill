/**
 * The coding agent a run starts. Each account signs in to one provider,
 * so a project's account also chooses its agent, and limits and pace stay per account.
 *
 * @module
 */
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

/** A group's accounts that may start runs, each with its share and its recent starts. */
export interface ProviderPool {
  available: readonly WeightedAccount[]
}

interface WeightedAccount extends OfferedAccount {
  weight: number
  starts: number
}

/** Prefer fewer starts per unit of weight. Zero-weight accounts are reserves. */
function compareAccounts(a: WeightedAccount, b: WeightedAccount): number {
  if (!a.weight || !b.weight) return b.weight - a.weight || a.starts - b.starts
  return a.starts / a.weight - b.starts / b.weight || b.weight - a.weight
}

/**
 * Whether `provider`'s agent may run `mode`: a read run is Claude Code's only, a planning run
 * Claude Code's or Antigravity's, and any other run every agent's.
 */
function supportsMode(provider: Provider, mode: RunMode): boolean {
  if (mode === RunMode.Read) return provider === Provider.Claude
  if (mode === RunMode.Plan) return [Provider.Claude, Provider.Antigravity].includes(provider)
  return true
}

/**
 * The account and agent a run in `mode` starts on, `null` for none: the next one of `pool` by
 * weight, else, without a pool, `account`. An account whose agent cannot run `mode`
 * ({@link supportsMode}) is never one.
 */
export function runPlacement(
  mode: RunMode,
  account: string,
  provider: Provider,
  pool?: ProviderPool,
): OfferedAccount | null {
  if (pool) {
    let best: WeightedAccount | undefined
    for (const entry of pool.available) {
      if (!supportsMode(entry.provider, mode)) continue
      if (!best || compareAccounts(entry, best) < 0) best = entry
    }
    return best ? { account: best.account, provider: best.provider } : null
  }
  return supportsMode(provider, mode) ? { account, provider } : null
}
