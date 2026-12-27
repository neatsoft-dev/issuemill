/**
 * What holds every start of a project back: its own stop, its account's hold or its group's daily
 * limit. Pure: no I/O; the pass reads the inputs (`readInputs`).
 *
 * @module
 */
import { accountOf } from "@domain/engine"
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
 * Why nothing of `project` starts now, or `null`: its own stop (`inputs.stops`) first, else the
 * hold of the account it runs on (`inputs.accountHolds`), else its group's daily limit
 * (`inputs.groupHolds`). A project with no account is in `inputs.stops` already
 * (`readOwnInputs`), and so is one whose group is deleted. A run already going is never stopped
 * by any of them.
 */
export function projectHold(
  inputs: Pick<Inputs, `stops` | `accounts` | `accountHolds` | `groupHolds`>,
  project: string,
): string | null {
  const stop = inputs.stops.get(project)
  if (stop !== undefined) return projectStopped(stop)
  const account = accountOf(inputs.accounts, project)
  const held = account === null ? undefined : inputs.accountHolds.get(account)
  if (held !== undefined) return accountHeld(held)
  const group = inputs.groupHolds.get(project)
  return group === undefined ? null : groupHeld(group)
}
