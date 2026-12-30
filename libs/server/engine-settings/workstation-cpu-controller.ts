/**
 * The one controller of the shared CPU budget, run by the dispatcher (docs/engine-runs.md, "Shared
 * CPU budget"): a step reads the saved policy, the pause and the host, sets the runs slice's quota
 * when it differs, reads it back and stores what it found. It never writes the pause, a hold or a
 * load limit, and it never removes a quota.
 *
 * @module
 */
import type postgres from "postgres"
import { type WorkstationCpu, workstationMode, workstationQuota } from "@domain/engine"
import { delay } from "@std/async/delay"
import { readPassPause } from "@server/engine-queue/own-settings.ts"
import {
  quotaCpus,
  quotaDiffers,
  quotaIs,
  type SliceCpu,
  sliceCpu,
  type SliceQuota,
} from "@server/engine-runs/slice-cpu.ts"
import {
  readWorkstationCpu,
  recordWorkstationCpu,
  type WorkstationCpuStatus,
  writeWorkstationCpuStatus,
} from "./workstation-cpu.ts"

/** The wait between two steps. */
const STEP_GAP_MS = 5_000

export interface WorkstationCpuDeps {
  host: SliceCpu
  store: {
    read(): Promise<{
      settings: WorkstationCpu
      lastPercent: number | null
      configured: boolean
      paused: boolean
    }>
    record(percent: number): Promise<void>
    report(status: WorkstationCpuStatus, now: Date): Promise<void>
  }
  now: () => Date
  /** Ends early when the loop is told to stop. */
  sleep: (ms: number) => Promise<void>
  log: (line: string) => void
}

/** The CPUs in force, for the status: the kernel's answer while the slice is live. */
function actualCpus({ configured, live }: SliceQuota, onlineCpus: number | null): number | null {
  const read = live === undefined ? configured : live
  if (read === null) return null
  if (read === `none`) return onlineCpus
  return onlineCpus === null ? read.cpus : Math.min(read.cpus, onlineCpus)
}

/** One step of the controller; calls must not overlap. */
export function workstationCpuController(
  { host, store, now, log }: WorkstationCpuDeps,
): () => Promise<WorkstationCpuStatus> {
  /** The quota the last good step proved, to tell a change from outside. */
  let proven: number | null = null
  return async () => {
    const { settings, lastPercent, configured, paused } = await store.read()
    const [onlineCpus, sessions, before] = await Promise.all([
      host.onlineCpus(),
      host.desktops(),
      host.quota(),
    ])
    const status: WorkstationCpuStatus = {
      ...workstationMode(settings.selection, { configured, sessions, paused }),
      onlineCpus,
      targetPercent: null,
      actualCpus: actualCpus(before, onlineCpus),
      error: null,
    }
    if (configured && onlineCpus === null) {
      status.error = `the online CPU count could not be read`
    } else if (configured && onlineCpus !== null) {
      const quota = workstationQuota(settings, { onlineCpus, sessions, paused, lastPercent })
      if (quota) {
        status.targetPercent = quota.percent
        const target = quotaCpus(quota.cpus)
        const differs = quotaDiffers(before, target)
        const set = differs ? await host.setQuota(target) : null
        if (set && !set.success) status.error = set.error
        else {
          const after = differs ? await host.quota() : before
          status.actualCpus = actualCpus(after, onlineCpus)
          if (!quotaIs(after, target)) status.error = `the CPU quota did not read back as set`
          else {
            if (differs && proven === target) {
              log(`the CPU quota was missing or changed: restored`)
            }
            proven = target
            await store.record(quota.percent)
          }
        }
      }
    }
    await store.report(status, now())
    return status
  }
}

/**
 * Steps until `signal` aborts, one after another. A failure or a throw is logged when its message
 * changes and tried again on the next step; the quota in force stays.
 */
export async function runWorkstationCpu(
  deps: WorkstationCpuDeps,
  signal: AbortSignal,
): Promise<void> {
  const step = workstationCpuController(deps)
  let logged: string | null = null
  while (!signal.aborted) {
    let failure: string | null
    try {
      failure = (await step()).error
    } catch (error) {
      failure = `the CPU budget step failed: ${(error as Error).message.slice(0, 200)}`
    }
    if (failure !== null && failure !== logged) deps.log(failure)
    logged = failure
    await deps.sleep(STEP_GAP_MS)
  }
}

/** The controller on this host and `sql`. */
export function workstationCpuDeps(
  sql: postgres.Sql,
  signal: AbortSignal,
  log: (line: string) => void,
): WorkstationCpuDeps {
  return {
    host: sliceCpu(),
    store: {
      read: async () => ({
        ...await readWorkstationCpu(sql),
        paused: await readPassPause(sql) !== null,
      }),
      record: (percent) => recordWorkstationCpu(sql, percent),
      report: (status, now) => writeWorkstationCpuStatus(sql, status, now),
    },
    now: () => new Date(),
    sleep: (ms) => delay(ms, { signal }).catch(() => {}),
    log,
  }
}
