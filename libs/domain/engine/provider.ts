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

export interface WeightedAccount extends OfferedAccount {
  weight: number
  starts: number
  /** Remaining effective weekly allowance per charge-hour when behind pace; 0 otherwise. */
  pace?: number
  /** Running runs and runs started since the latest quota reading, across all subscription aliases. */
  assigned?: number
  /** Whether the account's current 5-hour session reading is full (100% before reset). */
  sessionLimited?: boolean
}

/** A selected account and agent along with the human-readable reason for choosing it. */
export interface RunPlacement extends OfferedAccount {
  reason: string
}

function urgencyScore(entry: WeightedAccount): number {
  return !entry.sessionLimited && (entry.pace ?? 0) > 0
    ? ((entry.pace ?? 0) * entry.weight) / (1 + Math.max(0, entry.assigned ?? 0))
    : 0
}

/**
 * Prefer non-session-limited accounts with positive weight, then higher quota urgency score
 * (`pace * weight / (1 + assigned)`), then fewer starts per unit of weight, then higher weight.
 * Zero-weight accounts are reserves.
 */
function compareAccounts(a: WeightedAccount, b: WeightedAccount): number {
  if (!a.weight || !b.weight) {
    if (a.weight !== b.weight) return b.weight - a.weight
    if (Boolean(a.sessionLimited) !== Boolean(b.sessionLimited)) return a.sessionLimited ? 1 : -1
    return a.starts - b.starts
  }
  if (Boolean(a.sessionLimited) !== Boolean(b.sessionLimited)) return a.sessionLimited ? 1 : -1
  const diff = urgencyScore(b) - urgencyScore(a)
  if (Math.abs(diff) > 1e-9) return diff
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
 * The account, agent and reason a run in `mode` starts on, `null` for none: the best eligible
 * account of `pool` by quota pace and weight, else, without a pool, `account`. An account whose
 * agent cannot run `mode` ({@link supportsMode}) is never one.
 */
export function placeRun(
  mode: RunMode,
  account: string,
  provider: Provider,
  pool?: ProviderPool,
): RunPlacement | null {
  if (pool) {
    let best: WeightedAccount | undefined
    for (const entry of pool.available) {
      if (!supportsMode(entry.provider, mode)) continue
      if (!best || compareAccounts(entry, best) < 0) best = entry
    }
    if (!best) return null
    const limited = best.sessionLimited ? `, session full` : ``
    const reason = best.weight === 0
      ? `zero-weight reserve (${best.starts} starts${limited})`
      : !best.sessionLimited && (best.pace ?? 0) > 0
      ? `behind weekly pace (${best.pace!.toFixed(2)}%/h, weight ${best.weight}${
        best.assigned ? `, ${best.assigned} active` : ``
      })`
      : `weighted rotation (${best.starts} starts, weight ${best.weight}${limited})`
    return { account: best.account, provider: best.provider, reason }
  }
  return supportsMode(provider, mode) ? { account, provider, reason: `project account` } : null
}

/**
 * The account and agent a run in `mode` starts on, `null` for none: delegates to {@link placeRun}.
 */
export function runPlacement(
  mode: RunMode,
  account: string,
  provider: Provider,
  pool?: ProviderPool,
): OfferedAccount | null {
  const placed = placeRun(mode, account, provider, pool)
  return placed ? { account: placed.account, provider: placed.provider } : null
}
