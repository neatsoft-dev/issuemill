import { type } from "arktype"

const percentOfHost = type(`0 < number <= 100`)

/** One set of budgets for all runs on this instance. Pause belongs to the engine. */
export const WorkstationCpu = type({
  "+": `reject`,
  selection: `'automatic' | 'focus' | 'normal' | 'away'`,
  focus: percentOfHost,
  normal: percentOfHost,
  away: percentOfHost,
})

export type WorkstationCpu = typeof WorkstationCpu.infer

export const WORKSTATION_CPU_SET_EVENT = `engine.workstation_cpu_set`
export const WORKSTATION_CPU_RETRY_EVENT = `engine.workstation_cpu_retry`

export const WorkstationCpuBody = type({
  "+": `reject`,
  value: WorkstationCpu,
  expected: WorkstationCpu,
})

export const WorkstationCpuRetryBody = type({
  "+": `reject`,
  expected: WorkstationCpu,
})

export interface WorkstationCpuChange {
  previous: WorkstationCpu
  settings: WorkstationCpu
}

export interface WorkstationCpuRetryResult {
  settings: WorkstationCpu
  generation: number
}

interface WorkstationState {
  /** Logical CPUs online before applying the shared quota. */
  onlineCpus: number
  /** Local graphical desktops only. A failed listing is null, a logout leaves an empty list. */
  sessions: readonly (`locked` | `unlocked` | `unknown`)[] | null
  paused: boolean
  /** Last applied percentage, independent of edits to the selected budget. */
  lastPercent: number | null
}

type Mode = `focus` | `normal` | `away`

/** The budget that applies and why; `mode` is null when none is chosen now. */
export type WorkstationMode =
  | { mode: null; reason: `unconfigured` | `paused` }
  | { mode: Mode; reason: `manual` | `unlocked` | `locked` | `logged-out` | `unreadable` }

/** What the dispatcher's last check of the budget found (`engine_workstation_cpu_status`). */
export interface WorkstationCpuStatus {
  mode: WorkstationMode[`mode`]
  reason: WorkstationMode[`reason`]
  onlineCpus: number | null
  targetPercent: number | null
  /** CPUs in force, the online count without a quota; `null` when unknown. */
  actualCpus: number | null
  error: string | null
  observedGeneration: number
}

/** The saved shared CPU policy, its request generation and the dispatcher's last check. */
export interface WorkstationCpuReadback {
  settings: WorkstationCpu
  configured: boolean
  generation: number
  status: (WorkstationCpuStatus & { checkedAt: string }) | null
}

/** Which budget the saved selection and the desktops ask for. */
export function workstationMode(
  selection: WorkstationCpu[`selection`],
  { configured, sessions, paused }:
    & Pick<WorkstationState, `sessions` | `paused`>
    & { configured: boolean },
): WorkstationMode {
  if (!configured) return { mode: null, reason: `unconfigured` }
  if (paused) return { mode: null, reason: `paused` }
  if (selection !== `automatic`) return { mode: selection, reason: `manual` }
  if (!sessions || sessions.includes(`unknown`)) return { mode: `normal`, reason: `unreadable` }
  if (sessions.includes(`unlocked`)) return { mode: `normal`, reason: `unlocked` }
  return { mode: `away`, reason: sessions.length ? `locked` : `logged-out` }
}

/**
 * Desired aggregate ceiling in CPU equivalents. Leave the quota untouched when paused
 * without a known active budget. An unreadable desktop takes precedence over lock changes
 * so even a previous cap below Normal survives a failed observation.
 */
export function workstationQuota(
  settings: WorkstationCpu,
  { onlineCpus, sessions, paused, lastPercent }: WorkstationState,
): { percent: number; cpus: number } | null {
  if (!Number.isSafeInteger(onlineCpus) || onlineCpus <= 0) {
    throw new RangeError(`Online CPU count must be a positive safe integer`)
  }

  let percent: number
  const chosen = workstationMode(settings.selection, { configured: true, sessions, paused })
  if (chosen.mode !== null && chosen.reason !== `unreadable`) {
    percent = settings[chosen.mode]
  } else {
    if (lastPercent !== null && !percentOfHost.allows(lastPercent)) {
      throw new RangeError(`Invalid last active CPU percentage`)
    }
    if (paused && lastPercent === null) return null
    const previous = lastPercent ?? settings.normal
    percent = paused ? previous : Math.min(settings.normal, previous)
  }
  const cpus = onlineCpus * percent / 100
  if (cpus === 0) throw new RangeError(`CPU quota is too small to represent`)
  return { percent, cpus }
}
