/**
 * What writes to the database outside Compose on the engine's host, held for the time of
 * `deno task db:upgrade` (db-upgrade.ts): the engine's timers and jobs, the dispatcher, the chat
 * starter and the runs, all of them systemd user units.
 *
 * Every part does nothing unless this folder is the engine's: the linked dispatcher unit resolves
 * to the one in this folder, the rule of `deploy-units.sh`. There, a `systemctl` that fails is an
 * error, never "no writers".
 *
 * @module
 */
import { type } from "arktype"
import { type CommandSpawner, runCommand } from "@spy4x/platform/server/run-command"
import { engineUnit, runUnit, UNIT_PREFIX } from "../../libs/domain/engine/machine-names.ts"

const POLL_MS = 5_000
/** How long a hold waits for jobs, and then again for runs that are starting or ending. */
const DEADLINE_MS = 15 * 60_000
const DISPATCHER = engineUnit(`dispatcher`)
const UPDATE_UNIT = engineUnit(`update`)
const RUN_PREFIX = runUnit(``).replace(`.service`, ``)

const UNIT_NAME = new RegExp(`^${UNIT_PREFIX}-[a-zA-Z0-9@_.-]+\\.(service|timer)$`)
const HeldWritersSchema = type({
  frozen: type(UNIT_NAME).array(),
  services: type(UNIT_NAME).array(),
  timers: type(UNIT_NAME).array(),
})

/** Where held unit names are persisted so a killed pass can still release them. */
export interface HeldWritersFile {
  read(): Promise<string | null>
  write(text: string): Promise<void>
  remove(): Promise<void>
}

/** What the hold touches outside itself, replaceable in tests. */
export interface WriterPorts {
  env(name: string): string | undefined
  sleep(ms: number): Promise<void>
  /** True once the person asked the run to stop. */
  interrupted(): boolean
  now(): number
  /** Must not throw: the release reports through it. */
  log(message: string): void
  spawn?: CommandSpawner
  heldFile?: HeldWritersFile
}

/** The upgrade's steps that concern the engine's units. */
export interface EngineWriters {
  /** Why the upgrade must not run from this shell, or `undefined` when it may. */
  writersRefusal(): Promise<string | undefined>
  /**
   * Stops the timers, the dispatcher and the chat starter, waits for the jobs to end and freezes
   * the runs.
   *
   * @throws {Error} When a `systemctl` fails, a job outlasts the deadline or the run is
   *   interrupted. {@link releaseWriters} then undoes what was done.
   */
  holdWriters(): Promise<void>
  /** Thaws and starts what the hold froze and stopped. Never throws. */
  releaseWriters(): Promise<void>
}

export function engineWriters(ports: WriterPorts): EngineWriters {
  const frozen: string[] = []
  const services: string[] = []
  const timers: string[] = []
  const run = (argv: string[]) => runCommand(argv, { spawn: ports.spawn })
  const systemctl = (...args: string[]) => run([`systemctl`, `--user`, ...args])
  const why = (result: { stderr: string; code: number }) =>
    result.stderr.trim() || `exit ${result.code}`

  async function whoami(): Promise<string | undefined> {
    // It fails for a caller that is in no unit of the user manager.
    const result = await systemctl(`whoami`)
    const unit = result.stdout.trim()
    return result.success && unit !== `` ? unit : undefined
  }

  async function saveHeld(): Promise<void> {
    if (!ports.heldFile) return
    await ports.heldFile.write(JSON.stringify({ frozen, services, timers }))
  }

  async function clearHeld(): Promise<void> {
    if (!ports.heldFile) return
    try {
      await ports.heldFile.remove()
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : String(cause)
      ports.log(`Could not remove held writers file (${text}).`)
    }
  }

  async function releaseUnits(
    thaw: string[],
    startServices: string[],
    startTimers: string[],
  ): Promise<void> {
    const undo = [
      ...thaw.map((unit) => [`thaw`, unit]),
      ...startServices.map((unit) => [`start`, unit]),
      ...startTimers.map((unit) => [`start`, unit]),
    ]
    for (const [verb, unit] of undo) {
      const result = await systemctl(verb, unit)
      if (result.success) continue
      ports.log(
        `Could not ${verb} ${unit} (${why(result)}). Run: systemctl --user ${verb} ${unit}`,
      )
    }
  }

  async function must(...args: string[]): Promise<string> {
    const result = await systemctl(...args)
    if (!result.success) {
      throw new Error(`systemctl --user ${args.join(` `)} failed: ${why(result)}`)
    }
    return result.stdout
  }

  /** The units matching `patterns` that run, start or end, with that state. */
  async function list(...patterns: string[]): Promise<{ name: string; state: string }[]> {
    const out = await must(
      `list-units`,
      `--no-legend`,
      `--plain`,
      `--state=active,activating,deactivating,reloading`,
      ...patterns,
    )
    return out.split(`\n`).filter((line) => line.trim() !== ``).map((line) => {
      const [name, , state] = line.trim().split(/\s+/)
      return { name, state }
    })
  }

  async function isEngineHost(): Promise<boolean> {
    const config = ports.env(`XDG_CONFIG_HOME`) || `${ports.env(`HOME`)}/.config`
    const linked = await run([`readlink`, `-f`, `${config}/systemd/user/${DISPATCHER}`])
    const here = await run([`readlink`, `-f`, `infra/systemd/${DISPATCHER}`])
    if (linked.success && here.success) return linked.stdout === here.stdout
    // No link is the usual reason, but then systemd does not know the unit either.
    const known = await systemctl(`show`, `--property=LoadState`, `--value`, DISPATCHER)
    if (known.stdout.trim() !== `loaded`) return false
    throw new Error(
      `systemd knows ${DISPATCHER}, but readlink could not tell which folder it is linked from: ` +
        `${why(linked.success ? here : linked)}`,
    )
  }

  /** Stops each unit that runs, noting it first: a stop that fails may still have begun. */
  async function stop(stopped: string[], ...patterns: string[]): Promise<void> {
    for (const { name } of await list(...patterns)) {
      ports.log(`Stopping ${name}...`)
      stopped.push(name)
      await saveHeld()
      await must(`stop`, name)
    }
  }

  /** Polls until `pending` names nothing. */
  async function waitFor(pending: () => Promise<string[]>): Promise<void> {
    const deadline = ports.now() + DEADLINE_MS
    let said = ``
    while (true) {
      if (ports.interrupted()) throw new Error(`Interrupted while holding the engine's units.`)
      const units = (await pending()).join(`, `)
      if (units === ``) return
      if (ports.now() >= deadline) {
        throw new Error(`Still running after ${DEADLINE_MS / 60_000} minutes: ${units}.`)
      }
      if (units !== said) ports.log(`Waiting for ${units} to end...`)
      said = units
      await ports.sleep(POLL_MS)
    }
  }

  /**
   * Freezes each run and returns those that cannot be frozen yet: starting or ending ones. It
   * looks again after a run was frozen or ended meanwhile, since that run can have started another.
   */
  async function freezeRuns(): Promise<string[]> {
    const pending: string[] = []
    let again = false
    for (const { name } of await list(runUnit(`*`))) {
      if (frozen.includes(name)) continue
      // Frozen by someone else, for example by hand: the release must leave it so.
      const freezer = await must(`show`, `--property=FreezerState`, `--value`, name)
      if (freezer.trim() === `frozen`) continue
      frozen.push(name)
      await saveHeld()
      const result = await systemctl(`freeze`, name)
      if (result.success) {
        again = true
        continue
      }
      const [unit] = await list(name)
      // Anything else stays noted: thawing a unit that is not frozen is harmless.
      if (unit && unit.state !== `activating` && unit.state !== `deactivating`) {
        throw new Error(`systemctl --user freeze ${name} failed: ${why(result)}`)
      }
      frozen.pop()
      await saveHeld()
      if (unit) pending.push(name)
      else again = true
    }
    return again ? await freezeRuns() : pending
  }

  return {
    async writersRefusal() {
      if (!await isEngineHost()) return
      const unit = await whoami()
      if (!unit || !unit.startsWith(`${UNIT_PREFIX}-`) || unit === UPDATE_UNIT) return
      return `This shell runs in ${unit}, one of the engine's own units, so the script would ` +
        `freeze itself or wait for itself. Nothing was changed. Run deno task db:upgrade from a ` +
        `shell outside the engine's runs (docs/postgres-upgrade.md).`
    },
    async holdWriters() {
      if (!await isEngineHost()) return
      const caller = await whoami()
      /** The jobs of the timers: every engine service that is not a run. Exclude update only when it is the caller. */
      const jobs = async () =>
        (await list(`${UNIT_PREFIX}-*.service`))
          .map((unit) => unit.name)
          .filter((name) =>
            !name.startsWith(RUN_PREFIX) && !(caller === UPDATE_UNIT && name === UPDATE_UNIT)
          )
      await stop(timers, `${UNIT_PREFIX}-*.timer`)
      await stop(services, DISPATCHER, engineUnit(`chat`))
      await waitFor(jobs)
      await waitFor(freezeRuns)
    },
    async releaseWriters() {
      await releaseUnits(frozen.splice(0), services.splice(0), timers.splice(0))
      await clearHeld()
    },
  }
}

/**
 * Releases units recorded in `ports.heldFile` after a killed upgrade pass, validating each unit
 * name with arktype before calling `systemctl`. Never throws.
 */
export async function releaseHeldWritersFromFile(ports: WriterPorts): Promise<void> {
  if (!ports.heldFile) return
  const clear = async () => {
    try {
      await ports.heldFile!.remove()
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : String(cause)
      ports.log(`Could not remove held writers file (${text}).`)
    }
  }
  let raw: string | null
  try {
    raw = await ports.heldFile.read()
  } catch (cause) {
    const text = cause instanceof Error ? cause.message : String(cause)
    ports.log(`Could not read held writers file (${text}).`)
    return
  }
  if (raw === null) return
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    ports.log(`Ignoring invalid held writers file (not JSON).`)
    await clear()
    return
  }
  const validated = HeldWritersSchema(parsed)
  if (validated instanceof type.errors) {
    ports.log(`Ignoring invalid held writers file (${validated.summary}).`)
    await clear()
    return
  }
  const systemctl = (...args: string[]) =>
    runCommand([`systemctl`, `--user`, ...args], { spawn: ports.spawn })
  const why = (result: { stderr: string; code: number }) =>
    result.stderr.trim() || `exit ${result.code}`
  const undo = [
    ...validated.frozen.map((unit) => [`thaw`, unit]),
    ...validated.services.map((unit) => [`start`, unit]),
    ...validated.timers.map((unit) => [`start`, unit]),
  ]
  for (const [verb, unit] of undo) {
    const result = await systemctl(verb, unit)
    if (result.success) continue
    ports.log(
      `Could not ${verb} ${unit} (${why(result)}). Run: systemctl --user ${verb} ${unit}`,
    )
  }
  await clear()
}
