/// <reference lib="deno.ns" />
/**
 * Applies the pending migrations of a new version while its files are still in the staging folder,
 * so a migration that fails leaves the live folder as it was.
 *
 * Usage, on the server, from the staging folder, after its images are built (deploy.ts runs it):
 * `deno task deploy:migrate <live folder>`.
 *
 * The migrations run from the new image with `docker run`, inside the running database container's
 * network. Never with `compose run` or `compose up`: the staging folder has no `.volumes`, so
 * Compose could create the database again, empty, on the staging folder's own path.
 *
 * The old API and worker stop first, so old code never runs against the new schema. A migration
 * that fails, or that SIGHUP, SIGTERM or SIGINT interrupts, starts the ones this script stopped
 * again. After one that passes they stay stopped: `compose up` in the live folder replaces them.
 * Nothing survives SIGKILL: a run killed with it between the two leaves them stopped until the next
 * deploy, or `docker start`.
 *
 * It skips the migration, exits 0 and stops nothing when the live data waits for a Postgres upgrade
 * (the later `compose up` then exits 42, postgres-data.ts) or when no database container runs (a
 * first deploy). `compose up` runs the `migrate` service itself, so a skip loses nothing.
 *
 * @module
 */
import { join } from "@std/path"
import { type } from "arktype"
import { runCommand } from "@spy4x/platform/server"
import { error, log } from "./+lib.ts"
import { planCompose } from "./compose-plan.ts"
import { readEnvFile } from "./env-file.ts"
import {
  postgresUpgradeNeedsMove,
  postgresUpgradeRefusal,
  readPostgresDataFacts,
} from "./postgres-data.ts"

const ENV_FILE = `./infra/envs/.env`

/** The parts of `compose config --format json` this script reads. */
const ComposeConfig = type({
  name: `string`,
  services: {
    db: { container_name: `string` },
    api: { container_name: `string` },
    worker: { container_name: `string` },
    migrate: {
      "image?": `string | null`,
      command: `string[]`,
      user: `string`,
      environment: { "[string]": `string` },
    },
  },
})

/**
 * Reads the project from the staging folder's Compose files.
 *
 * @throws {Error} Naming the fields that are wrong, never a value: one of them is the password.
 */
async function readProject(engine: string, command: string[]): Promise<typeof ComposeConfig.infer> {
  const result = await runCommand([engine, ...command])
  if (!result.success) throw new Error(`Could not read the Compose project: ${result.stderr}`)
  const config = ComposeConfig(JSON.parse(result.stdout))
  if (config instanceof type.errors) {
    const fields = config.map((problem) => problem.path.join(`.`)).join(`, `)
    throw new Error(`${engine} compose config printed no usable ${fields}`)
  }
  return config
}

/** Migrates the database of the app in `livePath`. Resolves with the exit code. */
async function deployMigrate(livePath: string): Promise<number> {
  // The data lives in the live folder; the staging folder has none and would always pass.
  const facts = await readPostgresDataFacts(
    (path) => Deno.stat(join(livePath, path)),
    async (path) =>
      (await Array.fromAsync(Deno.readDir(join(livePath, path)))).map((entry) => entry.name),
  )
  const refusal = postgresUpgradeRefusal([`up`], facts)
  if (refusal && postgresUpgradeNeedsMove(facts)) {
    log(`The data waits for a Postgres upgrade, so no migration runs before it.`)
    return 0
  }
  if (refusal) {
    error(refusal)
    return 1
  }

  const { engine, command } = planCompose(
    await readEnvFile(ENV_FILE),
    [`config`, `--format`, `json`],
    ENV_FILE,
  )
  const { name, services } = await readProject(engine, command)
  /** Runs the engine in a process group of its own, which a closing terminal does not signal. */
  const run = (...args: string[]) => runCommand([engine, ...args], { killGroup: true })

  const listed = await run(`ps`, `-a`, `--format`, `{{.Names}} {{.State}}`)
  if (!listed.success) throw new Error(`Could not list the containers: ${listed.stderr}`)
  const states = new Map(
    listed.stdout.split(`\n`).map((line) => line.trim().split(` `) as [string, string]),
  )
  const database = services.db.container_name
  if (states.get(database) !== `running`) {
    log(`${database} is not running, so "Starting the app" applies the migrations.`)
    return 0
  }

  const container = `${name}-deploy-migrate`
  if (states.has(container)) {
    // Left by a deploy that was killed.
    const removed = await run(`rm`, `-f`, container)
    if (!removed.success) throw new Error(`Could not remove ${container}: ${removed.stderr}`)
  }

  const stopped = [services.api, services.worker].map((service) => service.container_name)
    .filter((writer) => [`running`, `restarting`].includes(states.get(writer) ?? ``))
  let halted = false
  let migrating = false
  for (const signal of [`SIGHUP`, `SIGTERM`, `SIGINT`] as const) {
    Deno.addSignalListener(signal, () => {
      // Its removal ends the `run` below, and Postgres rolls the open migration back.
      if (migrating && !halted) run(`rm`, `-f`, container)
      halted = true
    })
  }

  let migrated = false
  let failure = `The database was not migrated.`
  if (stopped.length > 0) {
    log(`Stopping ${stopped.join(`, `)} for the migration...`)
    const result = await run(`stop`, ...stopped)
    if (!result.success) {
      failure += ` Could not stop ${stopped.join(`, `)}: ${result.stderr}`
      halted = true
    }
  }
  if (!halted) {
    const { image, command, user, environment } = services.migrate
    // Compose prints a `$` of a value as `$$`.
    const env = Object.fromEntries(
      Object.entries(environment).map(([name, value]) => [name, value.replaceAll(`$$`, `$`)]),
    )
    // The database container's own network, where the service names of Compose do not exist.
    env.DB_HOST = `127.0.0.1`
    const { HOME, ...values } = env
    migrating = true
    const { code } = await new Deno.Command(engine, {
      args: [
        `run`,
        `--rm`,
        // The image was built here; a missing one must not come from a registry.
        `--pull=never`,
        `--name=${container}`,
        `--network=container:${database}`,
        `--user=${user}`,
        // By name only: a value here would show in the process list. HOME is no secret, and the
        // engine's client needs its own.
        ...Object.keys(values).flatMap((name) => [`-e`, name]),
        ...(HOME ? [`-e`, `HOME=${HOME}`] : []),
        image ?? `${name}-migrate`,
        ...command,
      ],
      env: values,
      stdin: `null`,
      stdout: `inherit`,
      stderr: `inherit`,
      detached: true,
    }).output()
    migrating = false
    migrated = code === 0
  }
  if (migrated && !halted) return 0
  if (migrated) {
    error(`Interrupted after the migration passed. Deploy again to start the new version.`)
    return 1
  }

  // Before any message: a write to a terminal that hung up throws.
  const started = stopped.length > 0 ? await run(`start`, ...stopped) : undefined
  error(failure)
  if (started?.success) log(`Started ${stopped.join(`, `)} again.`)
  if (started?.success === false) {
    error(`Start them by hand: ${engine} start ${stopped.join(` `)}\n${started.stderr}`)
  }
  return 1
}

if (import.meta.main) {
  const [livePath] = Deno.args
  let code = 1
  try {
    if (!livePath) throw new Error(`Usage: deno task deploy:migrate <live folder>`)
    code = await deployMigrate(livePath)
  } catch (err) {
    error(err instanceof Error ? err.message : String(err))
  }
  Deno.exit(code)
}
