/**
 * What holds every start of a project back: its own stop, its group's accounts or its group's daily
 * limit. Pure: no I/O; the pass reads the inputs (`readInputs`).
 *
 * @module
 */
import type { Inputs } from "./mirror.ts"

/** How many of an issue's last ended runs a pass reads. */
export const ENDED_RUNS = 6

/** An issue's ended run, as `coveredHold` (`covered.ts`) reads it. */
export interface EndedRun {
  status: string
  startedAt: Date
  endedAt: Date | null
  /** The run's answer, as mirrored: any JSON value, or `null`. */
  result: unknown
}

/** The reason an item, a planning run or a continuation of a stopped project records. */
export const projectStopped = (reason: string) => `its project is stopped: ${reason}`

/** The reason an item, planning run or continuation of a project on a held account records. */
export const accountHeld = (reason: string) => `its account is held: ${reason}`

/** The reason an item, planning run or continuation of a project whose group is held records. */
export const groupHeld = (reason: string) => `its group is held: ${reason}`

/**
 * Why nothing of `project` starts now, or `null`: its own stop (`inputs.stops`) first, else its
 * group's pause (`inputs.groupPauses`), else the hold of its group's accounts, none of which may
 * start runs (`inputs.accountHolds`), else its group's daily limit (`inputs.groupHolds`). A project
 * in no group is in `inputs.stops` already (`readStartInputs`), and so is one whose group is
 * deleted. A run already going is never stopped by any of them.
 */
export function projectHold(
  inputs: Pick<Inputs, `stops` | `groupPauses` | `accountHolds` | `groupHolds`>,
  project: string,
): string | null {
  const stop = inputs.stops.get(project)
  if (stop !== undefined) return projectStopped(stop)
  const paused = inputs.groupPauses?.get(project)
  if (paused !== undefined) return groupHeld(paused)
  const held = inputs.accountHolds.get(project)
  if (held !== undefined) return accountHeld(held)
  const group = inputs.groupHolds.get(project)
  return group === undefined ? null : groupHeld(group)
}
