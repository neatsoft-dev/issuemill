/**
 * The runner port: what the engine needs from whatever keeps a run's process alive. The first
 * adapter is systemd (`systemd-runner.ts`); the lifecycle never names it.
 *
 * @module
 */

/** One run's process, as the runner starts it. */
export interface UnitSpec {
  /** The run id; the runner derives its unit name from it. */
  id: string
  /** After this many seconds the runner stops the process and its whole tree. */
  deadlineSec: number
  /** The working folder of the process. */
  cwd: string
  /** The only environment variables the main process gets. */
  env: Record<string, string>
  /** The main process: program and arguments. */
  main: string[]
  /** Runs once after the main process ends, however it ended, with the same `env`. */
  stopPost: string[]
}

/** A command's outcome, in the house shape. */
export interface RunnerResult {
  success: boolean
  error?: string
}

/** What the runner knows of a run's process. */
export interface UnitState {
  /** False once the process and its unit are gone. */
  alive: boolean
  /** How it ended, systemd's `Result`: `success`, `timeout`, `exit-code`, `signal`... */
  result: string
}

/** Starts, stops and reports runs' processes. */
export interface Runner {
  /** Starts the process; resolves once it is started, not when it ends. */
  start(spec: UnitSpec): Promise<RunnerResult>
  /** Stops the process and its tree. `wait: false` returns at once: for a stop from inside it. */
  stop(id: string, options: { wait: boolean }): Promise<RunnerResult>
  /** The process's state, or null when the runner cannot be asked. */
  status(id: string): Promise<UnitState | null>
}
