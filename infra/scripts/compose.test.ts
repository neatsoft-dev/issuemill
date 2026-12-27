import { expect } from "@std/expect"
import { type ComposeHost, DRY_RUN_TIMEOUT_MS, runCompose } from "./compose.ts"
import { POSTGRES_UPGRADE_NEEDED, type PostgresDataFacts } from "./postgres-data.ts"

const ENV = { ENV: "prod", PROJECT: "app" }

/** What the fake engine answers, beside the Postgres facts. */
interface Answers {
  /** `compose config --format json`; left out, Compose does not describe the project. */
  config?: string
  /**
   * `compose ps -a --format json`, or what it says once the commands in `ran` have run. Left out,
   * the project has no container before the first `up` and {@link ALL_UP} after it.
   */
  ps?: string | ((ran: string[]) => string)
  /** `compose --dry-run up -d`. */
  dryRun?: string
  /** The TCP ports something listens on. */
  listening?: number[]
  /** Whether infra/configs/vapid.json exists; true when left out. */
  vapid?: boolean
  /** The exit code of a command, by what follows the env file; 0 when it gives none. */
  exit?: (line: string) => number | undefined
}

/** A project with the product, one optional service and one published port. */
const CONFIG = JSON.stringify({
  services: {
    db: {},
    migrate: {},
    api: {},
    spa: {},
    grafana: { ports: [{ host_ip: "127.0.0.1", target: 3000, published: "3000" }] },
  },
})
const RAW_CONFIG = JSON.stringify({
  services: { grafana: { ports: ["${GRAFANA_HOST_PORT:-127.0.0.1:3000}:3000"] } },
})
const row = (service: string, state: string, port = 0, health = "", exitCode = 0) =>
  JSON.stringify({
    Service: service,
    State: state,
    Health: health,
    ExitCode: exitCode,
    Publishers: [{ PublishedPort: port }],
  })
/** What `ps` prints: a row per service, each up and healthy unless `changed` says otherwise. */
const table = (changed: Record<string, string> = {}) =>
  Object.entries({
    db: row("db", "running", 0, "healthy"),
    migrate: row("migrate", "exited"),
    api: row("api", "running", 0, "healthy"),
    spa: row("spa", "running", 0, "healthy"),
    mpa: row("mpa", "running", 0, "healthy"),
    ...changed,
  }).map(([, line]) => line).join("\n")
const ALL_UP = table()

/** A host that records what reaches the container engine; `asked` holds the read-only commands. */
function host(
  facts: Partial<PostgresDataFacts>,
  answers: Answers = {},
): ComposeHost & {
  ran: string[]
  asked: string[]
  /** The deadline each read-only command was given, by command. */
  deadlines: Record<string, number | undefined>
  probed: string[]
  errors: string[]
  slept: number[]
} {
  const ran: string[] = []
  const slept: number[] = []
  let time = 0
  const asked: string[] = []
  const deadlines: Record<string, number | undefined> = {}
  const probed: string[] = []
  const errors: string[] = []
  const tail = (args: string[]) => args.slice(args.indexOf("./infra/envs/.env") + 1).join(" ")
  return {
    ran,
    asked,
    deadlines,
    probed,
    errors,
    slept,
    now: () => time,
    sleep: (ms) => {
      slept.push(ms)
      time += ms
      // A wait with no end would hang the run instead of failing it.
      if (time > 3_600_000) throw new Error("still waiting after an hour")
      return Promise.resolve()
    },
    readEnv: () => Promise.resolve(ENV),
    facts: () =>
      Promise.resolve({
        source: undefined,
        dataExists: false,
        markedFrom: undefined,
        markedSourceChanged: false,
        ...facts,
      }),
    exists: (path) =>
      Promise.resolve(path === "./infra/configs/vapid.json" ? answers.vapid ?? true : false),
    ensureProxyNetwork: () => {
      ran.push("proxy network")
      return Promise.resolve(false)
    },
    run: (_engine, args) => {
      ran.push(tail(args))
      return Promise.resolve(answers.exit?.(tail(args)) ?? 0)
    },
    ask: (_engine, args, timeoutMs) => {
      const line = tail(args)
      asked.push(line)
      deadlines[line] = timeoutMs
      const stdout = line === "config --format json"
        ? answers.config
        : line === "config --no-interpolate --format json"
        ? RAW_CONFIG
        : line.includes("ps -a")
        ? typeof answers.ps === "function"
          ? answers.ps(ran)
          : answers.ps ?? (ran.some((ranLine) => ranLine.startsWith("up ")) ? ALL_UP : "")
        : undefined
      const fail = { code: 1, stdout: "", stderr: "unknown command" }
      if (line === "--dry-run up -d") {
        return Promise.resolve(
          answers.dryRun === undefined ? fail : { code: 0, stdout: "", stderr: answers.dryRun },
        )
      }
      return Promise.resolve(stdout === undefined ? fail : { code: 0, stdout, stderr: "" })
    },
    portInUse: (hostIp, port) => {
      probed.push(`${hostIp}:${port}`)
      return Promise.resolve(answers.listening?.includes(port) ?? false)
    },
    log: () => {},
    error: (message) => errors.push(message),
  }
}

Deno.test("deno task compose up beside unmoved older Postgres data exits POSTGRES_UPGRADE_NEEDED and runs nothing", async () => {
  const h = host({ source: 18 })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(POSTGRES_UPGRADE_NEEDED)
  expect(h.ran).toEqual([])
  expect(h.errors.join("\n")).toContain("deno task db:upgrade")
})

Deno.test("deno task compose up exits 1 (not POSTGRES_UPGRADE_NEEDED) on rollback, newer upgrade, or incomplete upgrade", async () => {
  const cases: [string, Partial<PostgresDataFacts>][] = [
    ["rollback", { source: 18, dataExists: true, markedFrom: 18, markedSourceChanged: true }],
    ["newer upgrade", { source: 18, newer: 20 }],
    ["incomplete upgrade", { source: 18, dataExists: true }],
  ]
  for (const [label, facts] of cases) {
    const h = host(facts)
    expect({ label, code: await runCompose(["up", "-d", "--build"], h) }).toEqual({
      label,
      code: 1,
    })
    expect(h.ran).toEqual([])
  }
})

Deno.test("deno task compose up on a machine with no older Postgres data builds the base image, then runs", async () => {
  const h = host({})
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(0)
  expect(h.ran).toEqual(["proxy network", "build deno-base", "up -d --build"])
  expect(h.errors).toEqual([])
})

const PRODUCT = "up -d --build db migrate api spa"

Deno.test("a deploy whose published port is taken by something else exits 1 before anything is built or started", async () => {
  const h = host({}, { config: CONFIG, listening: [3000] })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(1)
  expect(h.ran).toEqual([])
  expect(h.probed).toEqual(["127.0.0.1:3000"])
  expect(h.errors.join("\n")).toContain("127.0.0.1:3000 (service grafana): set GRAFANA_HOST_PORT")
  expect(h.errors.join("\n")).toContain("No container was created, stopped or started")
})

Deno.test("a port this project's own running container holds is not taken: the deploy goes on", async () => {
  const ps = table({ grafana: row("grafana", "running", 3000) })
  const h = host({}, { config: CONFIG, ps, listening: [3000] })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(0)
  expect(h.probed).toEqual([])
  expect(h.ran).toEqual(["proxy network", "build deno-base", PRODUCT, "up -d --build"])
})

Deno.test("the ports are not checked when the project's own containers cannot be listed", async () => {
  // Without that list a port the project itself holds would pass for a taken one.
  const h = host({}, { config: CONFIG, ps: "NAME  STATUS", listening: [3000] })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(0)
  expect(h.probed).toEqual([])
  expect(h.errors).toEqual([])
})

Deno.test("an optional service that fails to start fails the deploy after the product has started, and is named", async () => {
  const ps = [row("db", "running"), row("migrate", "exited"), row("api", "running")].join("\n") +
    "\n" + [row("spa", "running"), row("grafana", "created", 3000)].join("\n")
  const h = host({}, { config: CONFIG, ps, exit: (line) => line === "up -d --build" ? 17 : 0 })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(17)
  expect(h.ran).toEqual(["proxy network", "build deno-base", PRODUCT, "up -d --build"])
  expect(h.errors).toHaveLength(1)
  expect(h.errors[0]).toContain("Not up: grafana (created).")
  expect(h.errors[0]).toContain("The product (db, migrate, api, spa) was started before this step")
})

Deno.test("a failed optional start does not name a service that is still starting", async () => {
  const ps = table({
    spa: row("spa", "running", 0, "starting"),
    grafana: row("grafana", "created"),
  })
  const h = host({}, { config: CONFIG, ps, exit: (line) => line === "up -d --build" ? 17 : 0 })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(17)
  expect(h.errors[0]).toContain("Not up: grafana (created).")
  expect(h.errors[0]).not.toContain("spa (")
})

Deno.test("a failed optional start with only a starting service down points at ps -a", async () => {
  const ps = table({
    spa: row("spa", "running", 0, "starting"),
    grafana: row("grafana", "running"),
  })
  const h = host({}, { config: CONFIG, ps, exit: (line) => line === "up -d --build" ? 17 : 0 })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(17)
  expect(h.errors[0]).toContain("deno task compose ps -a shows which service is not up.")
  expect(h.errors[0]).not.toContain("Not up:")
})

Deno.test("a product that fails to start fails the deploy and the optional services are not started", async () => {
  const h = host({}, { config: CONFIG, exit: (line) => line === PRODUCT ? 1 : 0 })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(1)
  expect(h.ran).toEqual(["proxy network", "build deno-base", PRODUCT])
  expect(h.errors).toEqual(["Error starting the product. The other services were not started."])
})

Deno.test("when Compose would recreate the network, the images are built, every container is removed, then the product starts first", async () => {
  const dryRun = " Network app_default Removing \n Network app_default Removed \n"
  const h = host({}, { config: CONFIG, dryRun, ps: ALL_UP })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(0)
  expect(h.ran).toEqual([
    "proxy network",
    "build deno-base",
    "build",
    "--profile * down --remove-orphans",
    PRODUCT,
    "up -d --build",
  ])
})

Deno.test("when the images cannot be built for a network change, no container is removed", async () => {
  const dryRun = " Network app_default Removing \n"
  const h = host({}, {
    config: CONFIG,
    dryRun,
    ps: row("api", "running"),
    exit: (line) => line === "build" ? 2 : 0,
  })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(2)
  expect(h.ran).toEqual(["proxy network", "build deno-base", "build"])
  expect(h.errors.join("\n")).toContain("No container was stopped")
})

Deno.test("a network that only has to be created removes nothing", async () => {
  const h = host({}, { config: CONFIG, dryRun: " Network app_default Creating \n" })
  expect(await runCompose(["up", "-d"], h)).toBe(0)
  expect(h.ran).toEqual(["proxy network", "build deno-base", "up -d db migrate api spa", "up -d"])
})

Deno.test("a project with no container yet starts without the dry run, which never returns on a fresh machine", async () => {
  const h = host({}, { config: CONFIG })
  expect(await runCompose(["up", "-d"], h)).toBe(0)
  expect(h.asked).not.toContain("--dry-run up -d")
  expect(h.ran).toEqual(["proxy network", "build deno-base", "up -d db migrate api spa", "up -d"])
})

Deno.test("the dry run has a deadline, and one that misses it still starts the project", async () => {
  // The fake answers a missed deadline as the real host does: a non-zero exit, nothing printed.
  const h = host({}, { config: CONFIG, ps: ALL_UP })
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(0)
  expect(h.deadlines["--dry-run up -d"]).toBe(DRY_RUN_TIMEOUT_MS)
  expect(h.deadlines["config --format json"]).toBeUndefined()
  expect(h.ran).toEqual(["proxy network", "build deno-base", PRODUCT, "up -d --build"])
  expect(h.errors).toEqual([])
})

Deno.test("a start that names a service, and any other command, asks the engine nothing first", async () => {
  for (const args of [["up", "-d", "grafana"], ["up", "-d", "--force-recreate"], ["ps"]]) {
    const h = host({}, { config: CONFIG, listening: [3000] })
    expect(await runCompose(args, h)).toBe(0)
    expect(h.asked).toEqual([])
    expect(h.probed).toEqual([])
    expect(h.ran.at(-1)).toBe(args.join(" "))
  }
})

Deno.test("with SPA=false a deploy starts the product without the SPA and keeps the SPA and its source map upload at no container", async () => {
  const base = host({}, { config: CONFIG })
  const h = { ...base, readEnv: () => Promise.resolve({ ...ENV, SPA: "false" }) }
  expect(await runCompose(["up", "-d", "--build"], h)).toBe(0)
  expect(base.ran).toEqual([
    "proxy network",
    "build deno-base",
    "up --scale spa=0 --scale sourcemaps=0 -d --build db migrate api spa sourcemaps",
    "up --scale spa=0 --scale sourcemaps=0 -d --build",
  ])
})

/** A project with a website: the product with `mpa`, and one optional service. */
const SITE = JSON.stringify({
  services: { db: {}, migrate: {}, api: {}, spa: {}, mpa: {}, grafana: {} },
})
const START = "up -d --build db migrate api spa mpa"
const FALLBACK = "up -d --no-deps --no-build --no-recreate"
const DEPLOY = ["up", "-d", "--build"]
/** The API between two restarts, and the website that waits for it never started. */
const API_DOWN = table({ api: row("api", "restarting"), mpa: row("mpa", "created") })
const MIGRATION_FAILED = table({
  migrate: row("migrate", "exited", 0, "", 1),
  api: row("api", "created"),
  mpa: row("mpa", "created"),
})
/** The commands after the base image build. */
const starts = (ran: string[]) => ran.slice(2)
/** An engine whose product start exits 1, however often it is run. */
const failing = (answers: Answers) =>
  host({}, { config: SITE, exit: (line) => line === START ? 1 : 0, ...answers })

Deno.test("a product start that succeeds goes on to the other services, then asks what is up", async () => {
  const h = host({}, { config: SITE })
  expect(await runCompose(DEPLOY, h)).toBe(0)
  expect(starts(h.ran)).toEqual([START, "up -d --build"])
  expect(h.asked.at(-1)).toBe("ps -a --format json")
  expect(h.slept).toEqual([])
})

for (
  const [when, ps] of [
    ["what is up cannot be read", "NAME  STATUS"],
    ["the project has no container", ""],
    ["every product service is still up", ALL_UP],
  ]
) {
  Deno.test(`a failed product start fails at once, with no retry and no fallback, when ${when}`, async () => {
    const h = failing({ ps })
    expect(await runCompose(DEPLOY, h)).toBe(1)
    expect(starts(h.ran)).toEqual([START])
    expect(h.slept).toEqual([])
    expect(h.errors).toEqual(["Error starting the product. The other services were not started."])
  })
}

Deno.test("a failed migration is not retried: the site is started without the API", async () => {
  const h = failing({ ps: MIGRATION_FAILED })
  expect(await runCompose(DEPLOY, h)).toBe(1)
  expect(starts(h.ran)).toEqual([START, `${FALLBACK} mpa`])
  expect(h.slept).toEqual([])
  expect(h.errors).toEqual([
    "Error starting the product. Not up: migrate (exited), api (created), mpa (created). " +
    "Then started without waiting for the API: mpa. The other services were not started.",
  ])
})

Deno.test("a product start that works on a retry goes on to the other services and exits 0", async () => {
  let tries = 0
  const h = host({}, {
    config: SITE,
    ps: (ran) => ran.filter((line) => line === START).length < 2 ? API_DOWN : ALL_UP,
    exit: (line) => line === START && ++tries === 1 ? 1 : 0,
  })
  expect(await runCompose(DEPLOY, h)).toBe(0)
  expect(starts(h.ran)).toEqual([START, START, "up -d --build"])
  expect(h.slept).toEqual([10_000])
  expect(h.errors).toEqual([])
})

/** A failed `compose run <service>` that was left behind. */
const oneOff = (service: string) =>
  JSON.stringify({
    Service: service,
    State: "exited",
    ExitCode: 1,
    Labels: "com.docker.compose.oneoff=True",
  })

Deno.test("a leftover one-off container does not fail a healthy deploy", async () => {
  const h = host({}, { config: SITE, ps: `${ALL_UP}\n${oneOff("api")}` })
  expect(await runCompose(DEPLOY, h)).toBe(0)
  expect(h.errors).toEqual([])
  expect(h.slept).toEqual([])
})

Deno.test("a port a running one-off container holds refuses the deploy without blaming another project", async () => {
  const running = JSON.stringify({
    ...JSON.parse(row("grafana", "running", 3000)),
    Labels: "com.docker.compose.oneoff=True",
  })
  const h = host({}, { config: CONFIG, ps: `${ALL_UP}\n${running}`, listening: [3000] })
  expect(await runCompose(DEPLOY, h)).toBe(1)
  expect(h.ran).toEqual([])
  expect(h.errors[0]).toContain("is in use by something this start does not replace")
})

Deno.test("a leftover failed one-off migration does not stop the retries", async () => {
  let tries = 0
  const h = host({}, {
    config: SITE,
    ps: (ran) =>
      `${ran.filter((line) => line === START).length < 2 ? API_DOWN : ALL_UP}\n` +
      oneOff("migrate"),
    exit: (line) => line === START && ++tries === 1 ? 1 : 0,
  })
  expect(await runCompose(DEPLOY, h)).toBe(0)
  expect(starts(h.ran)).toEqual([START, START, "up -d --build"])
  expect(h.errors).toEqual([])
})

Deno.test("a product that stays down is retried every 10 s for 2 minutes, then the site is started and the run fails with its code", async () => {
  const h = failing({ ps: API_DOWN, exit: (line) => line === START ? 7 : 0 })
  expect(await runCompose(DEPLOY, h)).toBe(7)
  expect(starts(h.ran)).toEqual([...Array(13).fill(START), `${FALLBACK} mpa`])
  expect(h.slept).toEqual(Array(12).fill(10_000))
  expect(h.errors).toEqual([
    "Error starting the product. Not up: api (restarting), mpa (created). " +
    "Then started without waiting for the API: mpa. The other services were not started.",
  ])
})

Deno.test("a retry that finds the migration failed stops retrying and starts the site", async () => {
  const h = failing({
    ps: (ran) => ran.filter((line) => line === START).length < 2 ? API_DOWN : MIGRATION_FAILED,
  })
  expect(await runCompose(DEPLOY, h)).toBe(1)
  expect(starts(h.ran)).toEqual([START, START, `${FALLBACK} mpa`])
  expect(h.slept).toEqual([10_000])
})

Deno.test("the site services that are down are all named to the fallback, and a failed fallback is reported", async () => {
  const config = JSON.stringify({ services: { api: {}, spa: {}, mpa: {}, admin: {} } })
  const ps = table({
    api: row("api", "restarting"),
    spa: row("spa", "created"),
    mpa: row("mpa", "created"),
    admin: row("admin", "exited", 0, "", 1),
  })
  const h = host({}, {
    config,
    ps,
    exit: (line) => line.startsWith(FALLBACK) ? 5 : line.startsWith("up ") ? 1 : 0,
  })
  expect(await runCompose(DEPLOY, h)).toBe(1)
  expect(h.ran.at(-1)).toBe(`${FALLBACK} spa mpa admin`)
  expect(h.errors).toEqual([
    "Error starting the product. Not up: api (restarting), spa (created), mpa (created), " +
    "admin (exited). spa, mpa, admin could not be started without the API.",
  ])
})

Deno.test("when only the API is down and the site is up, the fallback runs no command", async () => {
  // A bare `up -d --no-deps` would start every service of the project.
  const h = failing({ ps: table({ api: row("api", "restarting") }) })
  expect(await runCompose(DEPLOY, h)).toBe(1)
  expect(h.ran.filter((line) => line.startsWith(FALLBACK))).toEqual([])
  expect(h.errors.join()).toContain("Not up: api (restarting).")
})

Deno.test("a site service that alone did not start is still named beside the fallback that started it", async () => {
  const h = failing({ ps: table({ mpa: row("mpa", "created") }) })
  expect(await runCompose(DEPLOY, h)).toBe(1)
  expect(h.errors).toEqual([
    "Error starting the product. Not up: mpa (created). " +
    "Then started without waiting for the API: mpa. The other services were not started.",
  ])
})

Deno.test("with SPA=false the SPA is neither verified nor started by the fallback", async () => {
  const off = () => Promise.resolve({ ...ENV, SPA: "false" })
  const noSpa = { spa: row("spa", "exited", 0, "", 1) }
  const up = host({}, { config: SITE, ps: table(noSpa) })
  expect(await runCompose(DEPLOY, { ...up, readEnv: off })).toBe(0)
  expect(up.slept).toEqual([])

  const down = host({}, {
    config: SITE,
    ps: table({ ...noSpa, api: row("api", "restarting"), mpa: row("mpa", "created") }),
    exit: (line) => line.includes("--no-deps") ? 0 : line.includes("--build db") ? 1 : 0,
  })
  expect(await runCompose(DEPLOY, { ...down, readEnv: off })).toBe(1)
  // Named at no container, or Compose refuses `--scale spa=0` ("no such service").
  expect(down.ran.at(-1))
    .toBe(`up --scale spa=0 --scale sourcemaps=0 ${FALLBACK.slice(3)} mpa spa sourcemaps`)
  expect(down.errors.join()).toContain("Then started without waiting for the API: mpa.")
})

Deno.test("a project without the website is neither verified nor started with one", async () => {
  const noMpa = { mpa: row("mpa", "created") }
  const up = host({}, { config: CONFIG, ps: table(noMpa) })
  expect(await runCompose(DEPLOY, up)).toBe(0)

  const down = host({}, {
    config: CONFIG,
    ps: table({ ...noMpa, api: row("api", "restarting"), spa: row("spa", "created") }),
    exit: (line) => line === PRODUCT ? 1 : 0,
  })
  expect(await runCompose(DEPLOY, down)).toBe(1)
  expect(down.ran.at(-1)).toBe(`${FALLBACK} spa`)
})

const NO_OPTIONAL = JSON.stringify({ services: { db: {}, migrate: {}, api: {}, mpa: {} } })

Deno.test("with no optional service the one start is retried, verified and not run twice", async () => {
  const h = host({}, { config: NO_OPTIONAL })
  expect(await runCompose(DEPLOY, h)).toBe(0)
  expect(starts(h.ran)).toEqual(["up -d --build"])
  expect(h.asked.at(-1)).toBe("ps -a --format json")

  let tries = 0
  const retried = host({}, {
    config: NO_OPTIONAL,
    ps: (ran) => ran.filter((line) => line === "up -d --build").length < 2 ? API_DOWN : ALL_UP,
    exit: (line) => line === "up -d --build" && ++tries === 1 ? 1 : 0,
  })
  expect(await runCompose(DEPLOY, retried)).toBe(0)
  expect(starts(retried.ran)).toEqual(["up -d --build", "up -d --build"])
})

Deno.test("with no optional service a start that is given up starts the site and says nothing of other services", async () => {
  const h = host({}, {
    config: NO_OPTIONAL,
    ps: API_DOWN,
    exit: (line) => line === "up -d --build" ? 1 : 0,
  })
  expect(await runCompose(DEPLOY, h)).toBe(1)
  expect(h.ran.at(-1)).toBe(`${FALLBACK} mpa`)
  expect(h.errors).toEqual([
    "Error starting the product. Not up: api (restarting), mpa (created). " +
    "Then started without waiting for the API: mpa.",
  ])
})

/** `ps` while the product start has succeeded: `before` for the first `reads` reads, then all up. */
const later = (before: string, reads: number) => {
  let read = 0
  return (ran: string[]) => ran.includes("up -d --build") && ++read > reads ? ALL_UP : before
}

Deno.test("a product service still starting is waited for", async () => {
  const h = host({}, {
    config: SITE,
    ps: later(table({ api: row("api", "running", 0, "starting") }), 2),
  })
  expect(await runCompose(DEPLOY, h)).toBe(0)
  expect(h.slept).toEqual([5_000, 5_000])
  expect(h.errors).toEqual([])
})

for (
  const [state, health, shown] of [
    ["running", "starting", "starting"],
    ["running", "unhealthy", "unhealthy"],
    ["created", "", "created"],
    ["restarting", "", "restarting"],
  ]
) {
  Deno.test(`a product service that stays ${shown} for 3 minutes fails the run and is named`, async () => {
    const h = host({}, { config: SITE, ps: table({ api: row("api", state, 0, health) }) })
    expect(await runCompose(DEPLOY, h)).toBe(1)
    expect(h.slept).toEqual(Array(36).fill(5_000))
    expect(h.errors).toEqual([
      `The services were started, but after 3 minutes the product is not up: api (${shown}).`,
    ])
  })
}

Deno.test("the check after a start is skipped when what is up cannot be read", async () => {
  const h = host({}, { config: SITE, ps: "NAME  STATUS" })
  expect(await runCompose(DEPLOY, h)).toBe(0)
  expect(h.slept).toEqual([])
  expect(h.errors).toEqual([])
})

Deno.test("an unhealthy optional service does not fail the check after a start", async () => {
  const h = host({}, {
    config: SITE,
    ps: table({ grafana: row("grafana", "running", 0, "unhealthy") }),
  })
  expect(await runCompose(DEPLOY, h)).toBe(0)
  expect(h.slept).toEqual([])
})

Deno.test("an API that stops once while starting leaves the deploy to finish in one run, website up", async () => {
  // The 21 December incident: Compose gave up, the engine restarted the API, `mpa` stayed created.
  const containers: Record<string, string> = {}
  let ups = 0
  const h = host({}, {
    config: NO_OPTIONAL,
    ps: () => Object.values(containers).join("\n"),
    exit: (line) => {
      if (line !== "up -d --build") return 0
      const first = ++ups === 1
      containers.db = row("db", "running", 0, "healthy")
      containers.migrate = row("migrate", "exited")
      containers.api = first ? row("api", "restarting") : row("api", "running", 0, "healthy")
      containers.mpa = first ? row("mpa", "created") : row("mpa", "running", 0, "healthy")
      return first ? 1 : 0
    },
  })
  expect(await runCompose(DEPLOY, h)).toBe(0)
  expect(ups).toBe(2)
  expect(containers.mpa).toContain(`"State":"running"`)
  expect(h.errors).toEqual([])
})

Deno.test("a project with no product service starts as one command, and its failure names no product", async () => {
  const config = JSON.stringify({ services: { grafana: {} } })
  const h = host({}, { config, exit: (line) => line === "up -d --build" ? 3 : 0 })
  expect(await runCompose(DEPLOY, h)).toBe(3)
  expect(starts(h.ran)).toEqual(["up -d --build"])
  expect(h.slept).toEqual([])
  expect(h.errors.join()).not.toContain("The product")
})

Deno.test("a start of the whole project without vapid.json exits 1 at once and names the task that makes it", async () => {
  const h = host({}, { config: CONFIG, ps: "", vapid: false })
  expect(await runCompose(["up", "-d"], h)).toBe(1)
  expect(h.asked).toEqual([])
  expect(h.ran).toEqual([])
  expect(h.errors.join("\n")).toContain("deno task vapid-key:create")
})

Deno.test("commands that start no whole project run without vapid.json", async () => {
  for (const args of [["down"], ["ps"], ["logs", "api"], ["up", "-d", "grafana"]]) {
    const h = host({}, { config: CONFIG, vapid: false })
    expect(await runCompose(args, h)).toBe(0)
    expect(h.errors).toEqual([])
    expect(h.ran.at(-1)).toBe(args.join(" "))
  }
})
