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
 * The account and agent a run in `mode` starts on, `null` for none: the next one of `pool` by
 * weight, else, without a pool, `account`. A read or planning run runs Claude Code only.
 */
export function runPlacement(
  mode: RunMode,
  account: string,
  provider: Provider,
  pool?: ProviderPool,
): OfferedAccount | null {
  const readOnly = mode === RunMode.Read || mode === RunMode.Plan
  if (pool) {
    let best: WeightedAccount | undefined
    for (const entry of pool.available) {
      if (readOnly && entry.provider !== Provider.Claude) continue
      if (!best || compareAccounts(entry, best) < 0) best = entry
    }
    return best ? { account: best.account, provider: best.provider } : null
  }
  if (readOnly && provider !== Provider.Claude) return null
  return { account, provider }
}
