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

/** Accounts in configuration order after checking membership, sign-in and holds. */
export interface ProviderPool {
  claude: string
  available: OfferedAccount[]
  /** The configured Claude reviewer is out of quota or paused, with no login or failure hold. */
  claudeQuota?: boolean
}

/**
 * Prefer the assigned account. A configured group restricts writes to its available accounts
 * and Read/Plan to its chosen Claude login, except a pinned batch read without tools.
 */
export function runPlacement(
  mode: RunMode,
  account: string,
  provider: Provider,
  pool?: ProviderPool,
  batchReview = false,
): OfferedAccount | null {
  const readOnly = mode === RunMode.Read || mode === RunMode.Plan
  if (pool) {
    const primary = pool.available.find((entry) => entry.account === account)
    if (!readOnly) return primary ?? pool.available[0] ?? null
    if (primary?.provider === Provider.Claude) return primary
    const claude = pool.available.find((entry) =>
      entry.account === pool.claude && entry.provider === Provider.Claude
    )
    if (claude) return claude
    if (batchReview && mode === RunMode.Read && pool.claudeQuota) {
      return pool.available.find((entry) => entry.provider === Provider.Codex) ?? null
    }
    return null
  }
  if (readOnly && provider !== Provider.Claude) return null
  return { account, provider }
}
