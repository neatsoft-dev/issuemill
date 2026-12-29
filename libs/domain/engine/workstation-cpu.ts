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

interface WorkstationState {
  /** Logical CPUs online before applying the shared quota. */
  onlineCpus: number
  /** Local graphical desktops only. A failed listing is null, a logout leaves an empty list. */
  sessions: readonly (`locked` | `unlocked` | `unknown`)[] | null
  paused: boolean
  /** Last applied percentage, independent of edits to the selected budget. */
  lastPercent: number | null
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
  if (!paused && settings.selection !== `automatic`) {
    percent = settings[settings.selection]
  } else if (!paused && sessions && !sessions.includes(`unknown`)) {
    percent = sessions.includes(`unlocked`) ? settings.normal : settings.away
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
