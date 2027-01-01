/**
 * The runner on systemd: each run is a transient user unit `issuemill-run-<id>.service`,
 * started with `systemd-run --user`. The unit outlives whoever started it,
 * `KillMode=control-group` kills every process the run started, and `RuntimeMaxSec` is only a
 * backstop past the run's deadline ({@link runtimeMaxSec}). Commands go through `runCommand`, so
 * the tests pass a fake spawner.
 *
 * @module
 */
import { type } from "arktype"
import { type CommandSpawner, runCommand } from "@spy4x/platform/server/run-command"
import { DOCKER_TIMEOUT_MS, LEFTOVERS_MS, RESCUE_PUSH_MS, unitName } from "./run.ts"
import { RUNS_SLICE } from "./slice-cpu.ts"
import type { Runner, RunnerResult, UnitSpec, UnitState } from "./runner.ts"

/** The most processes and memory one run's unit may use. */
export const TASKS_MAX = 4000
export const MEMORY_MAX = `8G`

/**
 * How long systemd lets the unit stop. `finish` runs as `ExecStopPost` under this limit: it may push
 * a run's unpushed work for up to {@link RESCUE_PUSH_MS} and wait 60 seconds for one `gh` read
 * (`GH_TIMEOUT_MS`), so the limit outlasts the pushes by two minutes plus the docker cleanup: two
 * calls that remove the run's containers ({@link DOCKER_TIMEOUT_MS} each), then
 * {@link LEFTOVERS_MS} for networks and volumes plus one call begun just before it ends. systemd's
 * default can be shorter (45 seconds on the host). Killed there, `finish` leaves the item claimed
 * until a later dispatcher pass settles it (`engine-queue/settle-ended.ts`), without the asks and
 * pushes not reached yet.
 */
export const STOP_TIMEOUT_SEC = (RESCUE_PUSH_MS + 3 * DOCKER_TIMEOUT_MS + LEFTOVERS_MS) / 1000 +
  120

/** How far past a run's deadline systemd's own limit on its unit lies: {@link runtimeMaxSec}. */
export const BACKSTOP_SEC = 24 * 3600

/**
 * The unit's `RuntimeMaxSec`: a backstop for a supervisor that hangs, which stops the run at its
 * deadline otherwise. systemd counts frozen time and hangs the whole user manager when this passes
 * during a freeze, so it lies a day past the deadline.
 */
export function runtimeMaxSec(deadlineSec: number): number {
  return deadlineSec + BACKSTOP_SEC
}

/** How long one `systemd-run` or `systemctl` call may take. */
const COMMAND_TIMEOUT_MS = 60_000

/** `systemctl` states of a unit that still exists and runs, or is being started or stopped. */
const ALIVE = new Set([`active`, `activating`, `deactivating`, `reloading`, `refreshing`])

/**
 * Characters never put into a unit property: quotes and backslashes would need systemd's quoting,
 * `%` and `$` its specifier and variable escapes, and a control character ends the line.
 */
const UNSAFE = /["\\%$\p{Cc}]/u

function safe(value: string, what: string): string {
  if (UNSAFE.test(value)) throw new Error(`${what} holds a character systemd would rewrite`)
  return value
}

/** `argv` as one systemd command line, every word quoted. */
export function execLine(argv: readonly string[]): string {
  return argv.map((word) => `"${safe(word, `a command word`)}"`).join(` `)
}

/** The `systemd-run` command line that starts `spec`'s unit. */
export function unitCommand(spec: UnitSpec): string[] {
  const env = Object.entries(spec.env).map(([name, value]) => `${name}=${safe(value, name)}`)
  return [
    `systemd-run`,
    `--user`,
    `--unit=${unitName(spec.id)}`,
    `--slice=${RUNS_SLICE}`,
    `--collect`,
    `--quiet`,
    // The main command reaches the process as given: no `$VAR` is replaced in it.
    `--expand-environment=no`,
    `-p`,
    `RuntimeMaxSec=${runtimeMaxSec(spec.deadlineSec)}`,
    `-p`,
    `TimeoutStopSec=${STOP_TIMEOUT_SEC}`,
    `-p`,
    `KillMode=control-group`,
    `-p`,
    `TasksMax=${TASKS_MAX}`,
    `-p`,
    `MemoryMax=${MEMORY_MAX}`,
    // The unit's environment, for `ExecStopPost`, which also gets `SERVICE_RESULT` from systemd.
    ...env.map((pair) => `--setenv=${pair}`),
    `-p`,
    `ExecStopPost=${execLine(spec.stopPost)}`,
    // The main process starts from an empty environment plus `spec.env`, in the working folder. The
    // folder is no `WorkingDirectory`: that binds `ExecStopPost` too, which then cannot start once
    // the folder was renamed or deleted during the run.
    `/usr/bin/env`,
    `-i`,
    `--chdir=${safe(spec.cwd, `the working folder`)}`,
    ...env,
    ...spec.main,
  ]
}

/** `systemctl show` output for the three properties the runner reads. */
export const ShowOutput = type({
  ActiveState: `/^[a-z-]{1,32}$/`,
  Result: `/^[a-z-]{1,32}$/`,
})

/**
 * The unit state from `systemctl show -p ActiveState -p Result`, or null. A collected unit reads
 * `inactive`, so it is not alive.
 */
export function parseShow(stdout: string): UnitState | null {
  const fields: Record<string, string> = {}
  for (const line of stdout.split(`\n`).slice(0, 10)) {
    const at = line.indexOf(`=`)
    if (at > 0) fields[line.slice(0, at)] = line.slice(at + 1).trim()
  }
  const show = ShowOutput(fields)
  if (show instanceof type.errors) return null
  return {
    alive: ALIVE.has(show.ActiveState),
    result: show.Result,
  }
}

/** A {@link Runner} over `systemd-run --user` and `systemctl --user`. */
export function systemdRunner(spawn?: CommandSpawner): Runner {
  const exec = (argv: string[]) =>
    runCommand(argv, { spawn, signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS) })
  const outcome = async (argv: string[]): Promise<RunnerResult> => {
    const done = await exec(argv)
    return done.success
      ? { success: true }
      : { success: false, error: (done.stderr.trim() || `exit ${done.code}`).slice(0, 500) }
  }
  return {
    async start(spec) {
      let argv: string[]
      try {
        argv = unitCommand(spec)
      } catch (error) {
        return { success: false, error: (error as Error).message }
      }
      return await outcome(argv)
    },
    stop: (id, { wait }) =>
      outcome([`systemctl`, `--user`, ...(wait ? [] : [`--no-block`]), `stop`, unitName(id)]),
    async status(id) {
      const done = await exec([
        `systemctl`,
        `--user`,
        `show`,
        unitName(id),
        `-p`,
        `ActiveState`,
        `-p`,
        `Result`,
      ])
      return done.success ? parseShow(done.stdout) : null
    },
  }
}
