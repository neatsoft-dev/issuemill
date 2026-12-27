import {
  networksToRecreate,
  parseContainers,
  parseProject,
  portRefusal,
  portsToProbe,
  PRODUCT_SERVICES,
  type ProjectContainer,
  servicesNotUp,
  startsWholeProject,
} from "./compose-checks.ts"
import { type ComposePlan, planCompose } from "./compose-plan.ts"
import { readEnvFile } from "./env-file.ts"
import {
  POSTGRES_UPGRADE_NEEDED,
  type PostgresDataFacts,
  postgresUpgradeNeedsMove,
  postgresUpgradeRefusal,
  readPostgresDataFacts,
} from "./postgres-data.ts"
import { ensureProxyNetwork, runContainerCli } from "./proxy-network.ts"

const envFilePath = `./infra/envs/.env`
/** The web push keys the API and the backup bind-mount; a start without them cannot succeed. */
const vapidPath = `./infra/configs/vapid.json`

/** A product start that fails is run again for this long, counted from its first failure. */
const RETRY_FOR_MS = 2 * 60_000
const RETRY_PAUSE_MS = 10_000
/** How long the product has to be up and healthy after a start, and how often that is asked. */
const VERIFY_FOR_MS = 3 * 60_000
const VERIFY_EVERY_MS = 5_000
/** The product services a visitor or the operator opens in a browser. */
const SITE_SERVICES = [`spa`, `mpa`, `admin`]

/**
 * How long the network check's dry run may take. It answers in seconds, but Compose 2.40 waits
 * forever when a service another one waits on (`migrate`) has no container.
 */
export const DRY_RUN_TIMEOUT_MS = 60_000

/** What `deno task compose` touches outside itself, replaceable so the order is tested. */
export interface ComposeHost {
  readEnv(path: string): Promise<Record<string, string>>
  facts(): Promise<PostgresDataFacts>
  /** Whether a file exists at that path. */
  exists(path: string): Promise<boolean>
  /** Creates the shared `proxy` network when it is missing; resolves true when it did. */
  ensureProxyNetwork(plan: ComposePlan): Promise<boolean>
  /** Runs the engine with its output on the terminal and resolves with its exit code. */
  run(engine: string, args: string[]): Promise<number>
  /**
   * Runs the engine and returns what it printed; a command that changes nothing. With
   * `timeoutMs`, the engine is stopped once that time has passed, so its exit code is not 0.
   */
  ask(
    engine: string,
    args: string[],
    timeoutMs?: number,
  ): Promise<{ code: number; stdout: string; stderr: string }>
  /**
   * Whether something listens on that TCP port of this machine. `undefined` when it cannot be
   * told (no permission to bind the address, a port below 1024).
   */
  portInUse(hostIp: string, port: number): Promise<boolean | undefined>
  /** Milliseconds that only go forward, to time the retries and the check after a start. */
  now(): number
  sleep(ms: number): Promise<void>
  log(message: string): void
  error(message: string): void
}

/**
 * Runs `deno task compose <args>` and resolves with the exit code. Nothing reaches the container
 * engine, not even the proxy network or the base image build, when the Postgres check refuses.
 *
 * A start of the whole project (`up -d`, as a deploy runs it) is checked and staged so that it
 * does not leave the product down (compose-checks.ts):
 *
 * 1. It refuses, before anything changes, when something the start does not replace listens on a
 *    host port the project publishes.
 * 2. When Compose would recreate the project's network, it builds first, then removes the
 *    project's containers and that network, so every container is created again with its name.
 * 3. It starts the product, then everything else. A failure in the second step leaves the product
 *    running; the run still exits non-zero and names the services that are not up, leaving out
 *    those still starting.
 * 4. A failed product start is run again every 10 seconds for 2 minutes, when a product service
 *    is not up: Compose gives up at the first failure of a service that another waits for, even
 *    one Docker then restarts. A failed migration is not retried. When the start is given up, the
 *    SPA, website and admin app that are not up are started without waiting for the API, and the
 *    run exits with the product start's code.
 * 5. After every start succeeded, it waits up to 3 minutes until each product service is up and
 *    healthy, and exits 1 naming those that are not.
 *
 * A check that cannot be made (Compose prints something else, the engine does not answer) is
 * skipped and the start goes on; when the project cannot be read at all, it runs as one command.
 */
export async function runCompose(args: string[], host: ComposeHost): Promise<number> {
  // What to run, and on which engine, is decided in compose-plan.ts, where it is tested.
  const env = await host.readEnv(envFilePath)
  const plan = planCompose(env, args, envFilePath)
  const compose = (...rest: string[]) => planCompose(env, rest, envFilePath).command
  /** What a read-only command printed, or `undefined` when it failed or could not run. */
  const ask = async (rest: string[], timeoutMs?: number) => {
    try {
      const result = await host.ask(plan.engine, compose(...rest), timeoutMs)
      return result.code === 0 ? result : undefined
    } catch {
      return undefined
    }
  }

  // The current Postgres has a data directory of its own; never start it empty beside older data.
  const facts = await host.facts()
  const refusal = postgresUpgradeRefusal(args, facts)
  if (refusal) {
    host.error(refusal)
    return postgresUpgradeNeedsMove(facts) ? POSTGRES_UPGRADE_NEEDED : 1
  }

  // Without the file, a start of the whole project waited about 20 minutes on a fresh worktree
  // before it failed (spy4x/seed#184).
  if (startsWholeProject(args) && !await host.exists(vapidPath)) {
    host.error(`${vapidPath} is missing. Create it with: deno task vapid-key:create`)
    return 1
  }

  const described = startsWholeProject(args)
    ? parseProject(
      (await ask(["config", "--format", "json"]))?.stdout,
      (await ask(["config", "--no-interpolate", "--format", "json"]))?.stdout,
    )
    : undefined
  // A service kept off (`SPA=false`) is neither started first nor reported as not up.
  const project = described && {
    ...described,
    services: described.services.filter((service) => !plan.off.includes(service)),
  }

  // A taken port fails the start after Compose has recreated the product's containers.
  const containers = project &&
    parseContainers((await ask(["--profile", "*", "ps", "-a", "--format", "json"]))?.stdout)
  if (project && containers) {
    const taken = []
    for (const port of portsToProbe(project.ports, containers)) {
      if (await host.portInUse(port.hostIp, port.port)) taken.push(port)
    }
    if (taken.length > 0) {
      host.error(portRefusal(taken, envFilePath))
      return 1
    }
  }

  // Every compose file joins the external "proxy" network; create it on a fresh machine.
  if (plan.ensureProxyNetwork && await host.ensureProxyNetwork(plan)) {
    host.log("Created the proxy network")
  }

  // Build base image first if we're doing "up" or "build"
  if (plan.buildBase) {
    host.log("Building base Deno image first...")
    const buildCode = await host.run(plan.engine, plan.buildBase)
    if (buildCode !== 0) {
      host.error("Error building base image")
      return buildCode
    }
    host.log("Base image built successfully")
  }

  const run = async (command: string[]) => {
    host.log(`Compose command: ${command.join(" ")}`)
    return await host.run(plan.engine, command)
  }

  // Development only: before an `up`, Garage's folder goes to DEV_USER, so Garage can read what an
  // older checkout wrote as root (only that folder: the stack may be running); after a `down`, all
  // of `.volumes`, so `git worktree remove` can delete it. A failure is reported and changes
  // nothing else.
  const ownVolumes = async () => {
    if (plan.ownVolumes && await run(plan.ownVolumes) !== 0) {
      host.error("Could not hand .volumes to DEV_USER; `git worktree remove` may fail on it.")
    }
  }
  if (args.includes("up")) await ownVolumes()

  if (!project) {
    const code = await run(plan.command)
    if (code === 0) {
      host.log("Compose command executed successfully")
    } else {
      host.error("Error executing compose command")
    }
    return code
  }

  // Compose removes a network whose definition changed and starts the containers it does not
  // recreate without their service names. Nothing is left to restart once they are all removed.
  // A project with no container yet has no network to recreate. The dry run can hang (Compose
  // 2.40 waits on services that a dry run never starts), so it has a deadline, and a dry run that
  // misses it skips the check like one that fails.
  const dryRun = containers?.length === 0
    ? undefined
    : await ask(["--dry-run", "up", "-d"], DRY_RUN_TIMEOUT_MS)
  if (containers?.length !== 0 && !dryRun) {
    host.log("The network check's dry run failed or timed out; starting without it.")
  }
  const networks = networksToRecreate(`${dryRun?.stdout ?? ""}\n${dryRun?.stderr ?? ""}`)
  if (networks.length > 0) {
    host.log(
      `The network ${networks.join(", ")} was made from an older definition, and Compose would ` +
        `recreate it. Removing this project's containers so that each is created again on the ` +
        `new network: every service is down until it starts below.`,
    )
    if (args.includes("--build")) {
      // Before anything stops, so the outage is not as long as the build.
      const buildCode = await run(compose("build"))
      if (buildCode !== 0) {
        host.error("Error building the images. No container was stopped: what ran still runs.")
        return buildCode
      }
    }
    const downCode = await run(compose("--profile", "*", "down", "--remove-orphans"))
    if (downCode !== 0) {
      host.error(
        "Could not remove the project's containers and network, so some may be stopped. " +
          "Fix the cause above and run: deno task compose up -d --force-recreate",
      )
      return downCode
    }
  }

  const containersNow = async () =>
    parseContainers((await ask(["ps", "-a", "--format", "json"]))?.stdout)
  const product = PRODUCT_SERVICES.filter((service) => project.services.includes(service))
  const optional = project.services.filter((service) => !product.includes(service))
  /** What an error says of the services a given up product start never reached. */
  const othersNotStarted = optional.length > 0 ? ` The other services were not started.` : ``

  /**
   * Starts the site services that are not up, without the API they wait for, and reports the
   * product start as failed. `--no-recreate` leaves a running container alone.
   */
  const giveUp = async (containers: ProjectContainer[]) => {
    const down = SITE_SERVICES.filter((service) =>
      product.includes(service) && servicesNotUp([service], containers).length > 0
    )
    // With no service named, `up` would start the whole project.
    const started = down.length > 0 && await run(
          compose("up", "-d", "--no-deps", "--no-build", "--no-recreate", ...down, ...plan.off),
        ) === 0
    const site = down.length === 0
      ? ``
      : started
      ? ` Then started without waiting for the API: ${down.join(", ")}.`
      : ` ${down.join(", ")} could not be started without the API.`
    host.error(
      `Error starting the product. Not up: ${
        servicesNotUp(product, containers).join(", ")
      }.${site}${othersNotStarted}`,
    )
  }

  /** Runs the product start, again while that can help, and resolves with its last exit code. */
  const startProduct = async (command: string[]) => {
    let code = await run(command)
    const failedAt = host.now()
    while (code !== 0) {
      const containers = await containersNow()
      // Nothing to judge by, or nothing changed (a build failed and the old version still runs).
      if (!containers?.length || servicesNotUp(product, containers).length === 0) {
        host.error(`Error starting the product.${othersNotStarted}`)
        break
      }
      // A failed migration needs a fix, not another run.
      const migrationFailed = containers.some((container) =>
        container.service === `migrate` && container.state === `exited` && container.exitCode !== 0
      )
      if (migrationFailed || host.now() - failedAt >= RETRY_FOR_MS) {
        await giveUp(containers)
        break
      }
      host.log(`The product did not start. Trying again in ${RETRY_PAUSE_MS / 1000} s...`)
      await host.sleep(RETRY_PAUSE_MS)
      code = await run(command)
    }
    return code
  }

  if (product.length > 0) {
    if (optional.length > 0) host.log(`Starting the product first: ${product.join(", ")}`)
    // A service kept off is named too: Compose refuses `--scale <service>=0` for a service the
    // command leaves out ("no such service"), and naming it at no container stops one that runs.
    const productCode = await startProduct(
      optional.length > 0 ? [...plan.command, ...product, ...plan.off] : plan.command,
    )
    if (productCode !== 0) return productCode
  }
  // With no optional service, the product start above was the whole project.
  if (product.length === 0 || optional.length > 0) {
    if (product.length > 0) host.log("The product runs. Starting the other services...")
    const code = await run(plan.command)
    if (code !== 0) {
      const after = await containersNow()
      // A service still starting has not failed, so it is not named here.
      const down = after
        ? servicesNotUp(
          project.services,
          after.map((container) =>
            container.health === `starting` ? { ...container, health: `` } : container
          ),
        )
        : []
      host.error(
        [
          "Error executing compose command.",
          down.length > 0
            ? `Not up: ${down.join(", ")}.`
            : "deno task compose ps -a shows which service is not up.",
          product.length > 0
            ? `The product (${product.join(", ")}) was started before this step and is not ` +
              `stopped by its failure. Fix the cause above and start again.`
            : "",
        ].filter(Boolean).join(" "),
      )
      return code
    }
  }

  // Compose reports success once containers are started, not once they are healthy.
  const startedAt = host.now()
  while (true) {
    const containers = await containersNow()
    const down = containers ? servicesNotUp(product, containers) : []
    if (down.length === 0) break
    if (host.now() - startedAt >= VERIFY_FOR_MS) {
      host.error(
        `The services were started, but after ${VERIFY_FOR_MS / 60_000} minutes the product is ` +
          `not up: ${down.join(", ")}.`,
      )
      return 1
    }
    await host.sleep(VERIFY_EVERY_MS)
  }
  host.log("Compose command executed successfully")
  return 0
}

if (import.meta.main) {
  const code = await runCompose(Deno.args, {
    readEnv: readEnvFile,
    facts: () => readPostgresDataFacts(),
    exists: async (path) => {
      try {
        return (await Deno.stat(path)).isFile
      } catch (error) {
        if (error instanceof Deno.errors.NotFound) return false
        throw error
      }
    },
    ensureProxyNetwork: (plan) => ensureProxyNetwork(plan.engine, runContainerCli),
    // stdin too, so `exec -T worker … < file` and an interactive prompt reach the container.
    run: async (engine, args) =>
      (await new Deno.Command(engine, {
        args,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }).output()).code,
    ask: async (engine, args, timeoutMs) => {
      const text = new TextDecoder()
      const signal = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)
      const { code, stdout, stderr } = await new Deno.Command(engine, { args, signal }).output()
      return { code, stdout: text.decode(stdout), stderr: text.decode(stderr) }
    },
    portInUse: async (hostname, port) => {
      try {
        // Asked first, so a host address the task was not allowed never opens a prompt.
        const host = hostname.includes(":") ? `[${hostname}]:${port}` : `${hostname}:${port}`
        if ((await Deno.permissions.query({ name: "net", host })).state !== "granted") {
          return undefined
        }
        Deno.listen({ hostname, port }).close()
        return false
      } catch (error) {
        return error instanceof Deno.errors.AddrInUse ? true : undefined
      }
    },
    now: () => performance.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (message) => console.log(message),
    error: (message) => console.error(message),
  })
  if (code !== 0) Deno.exit(code)
}
