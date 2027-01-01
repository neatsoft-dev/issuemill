/**
 * Holds `infra/compose/compose.shared.yml` to the deploy's migration order: the one-shot `migrate`
 * service applies pending migrations, and every other service built from the API's Dockerfile
 * (the API, the worker) starts only after it exits with 0. Without that order a deploy with a new
 * migration serves traffic on the old schema (spy4x/template#113). It also holds every
 * long-running service to a restart policy, so a reboot brings it back. Those checks read only this
 * file: an override file that changes these services with `!reset` or `!override` is not covered.
 * The mount checks also read the other files in `infra/compose`.
 */

import { expect } from "@std/expect"
import { fromFileUrl, relative, resolve } from "@std/path"
import { PRODUCT_SERVICES } from "../infra/scripts/compose-checks.ts"
import { parse } from "@std/yaml"

const COMPOSE = fromFileUrl(new URL("../infra/compose/compose.shared.yml", import.meta.url))
const APP_DOCKERFILE = "apps/api/dockerfile"

interface ComposeService {
  healthcheck?: { test?: string[] }
  build?: { dockerfile?: string }
  command?: string[]
  environment?: string[] | Record<string, string>
  restart?: string
  profiles?: string[]
  stop_grace_period?: string
  depends_on?: Record<string, { condition?: string }>
}

async function services(): Promise<Record<string, ComposeService>> {
  const compose = parse(await Deno.readTextFile(COMPOSE)) as {
    services?: Record<string, ComposeService>
  }
  if (!compose.services) throw new Error(`${COMPOSE} has no services`)
  return compose.services
}

Deno.test("the migrate service applies migrations once, after the database is healthy", async () => {
  const migrate = (await services()).migrate
  expect(migrate?.command).toEqual(["deno", "task", "db:migrate"])
  expect(migrate?.restart).toBe("no")
  expect(migrate?.depends_on?.db?.condition).toBe("service_healthy")
})

Deno.test("the staged check treats the existing project network as external", async () => {
  const path = new URL("../infra/compose/compose.check-migrations.yml", import.meta.url)
  expect(parse(await Deno.readTextFile(path))).toEqual({
    networks: { default: { external: true, name: "${PROJECT}_default" } },
  })
})

Deno.test("the reviewed rollback override sets approval on migrate alone", async () => {
  const override = await composeFile("compose.rollback.yml")
  expect(override).toEqual({ migrate: { environment: ["MIGRATION_ROLLBACK=reviewed"] } })
  expect(JSON.stringify((await services()).migrate.environment)).not.toContain("MIGRATION_ROLLBACK")
})

Deno.test("every app service starts only after the migrations succeed", async () => {
  const apps = Object.entries(await services()).filter(([name, service]) =>
    name !== "migrate" && service.build?.dockerfile === APP_DOCKERFILE
  )
  expect(apps.map(([name]) => name).sort()).toEqual(["api", "worker"])
  for (const [name, service] of apps) {
    expect({ name, condition: service.depends_on?.migrate?.condition }).toEqual({
      name,
      condition: "service_completed_successfully",
    })
  }
})

Deno.test("the database counts as healthy only once it accepts TCP connections", async () => {
  // Without -h, pg_isready asks initdb's temporary socket-only server, which says ready and then
  // shuts down, so a migrate that starts on that answer fails (docs/handoff.md trap 3).
  const test = (await services()).db?.healthcheck?.test
  expect(test?.slice(0, 4)).toEqual(["CMD", "pg_isready", "-h", "127.0.0.1"])
})

Deno.test("every long-running service starts again after a reboot", async () => {
  // A service without a restart policy stays Exited after a host reboot or a Docker restart, as
  // the Postgres exporter did (spy4x/seed#560). The one-shots (migrate, and errors-db, which makes
  // GlitchTip's database) and the never-started base image are the only exceptions.
  const missing = Object.entries(await services())
    .filter(([name, service]) =>
      ![`migrate`, `errors-db`].includes(name) && !service.profiles?.includes(`donotstart`) &&
      service.restart !== `unless-stopped`
    )
    .map(([name]) => name)
  expect(missing).toEqual([])
})

const SOURCE_SERVICES = [`migrate`, `api`, `worker`, `spa`]
const SOURCE_TARGETS = [`/app/apps`, `/app/libs`, `/app/i18n`, `/app/deno.jsonc`, `/app/deno.lock`]

type Volume = string | { type: string; source?: string; target: string; read_only?: boolean }

/** The container paths a service's `volumes` mount, in Compose's short and long forms. */
function targets(service: { volumes?: Volume[] } | undefined): string[] {
  return (service?.volumes ?? []).map((v) => typeof v === `string` ? v.split(`:`)[1] : v.target)
}

async function composeFile(name: string) {
  const path = fromFileUrl(new URL(`../infra/compose/${name}`, import.meta.url))
  return (parse(await Deno.readTextFile(path)) as {
    services?: Record<string, { volumes?: Volume[] }>
  }).services ?? {}
}

const ROOT = fromFileUrl(new URL(`../`, import.meta.url))
const COMPOSE_DIR = resolve(ROOT, `infra/compose`)

/**
 * Whether a mount may let its container write the code the host runs. Every writable host path
 * counts but the known data ones: this file cannot tell where a server keeps its checkout, or what
 * `~` and `${VAR}` are there.
 */
function mayWriteCode(volume: Volume): boolean {
  // In the short form, any other start is a named volume.
  const [source = ``, readOnly, isHostPath] = typeof volume === `string`
    ? [
      volume.split(`:`)[0],
      volume.split(`:`)[2]?.split(`,`).includes(`ro`),
      /^[./~$]/.test(volume),
    ]
    : [volume.source, volume.read_only, volume.type === `bind`]
  if (readOnly === true || !isHostPath) return false
  const path = /^[/~]|\$/.test(source) ? source : relative(ROOT, resolve(COMPOSE_DIR, source))
  // The API's key file is not code, and cadvisor needs /var/run.
  return path !== `.volumes` && !path.startsWith(`.volumes/`) &&
    path !== `infra/configs/vapid.json` && path !== `/var/run`
}

Deno.test(`a mount that can write the code is told apart from data and read-only mounts`, () => {
  const long = { type: `bind`, target: `/t` }
  const samples: [Volume, boolean][] = [
    [`../../apps:/app/apps:z`, true],
    [`../../apps:/app/apps:ro,z`, false],
    [`../..:/app`, true],
    [`/:/rootfs:ro`, false],
    [`/:/rootfs`, true],
    [`../../.volumes/kv:/data:Z`, false],
    [`../../.volumes:/volumes`, false],
    [`../../.volumes-x:/d`, true],
    [`/var/run:/var/run:rw`, false],
    [`/home/me/apps/issuemill/apps:/app/apps`, true],
    [`/home/me/apps:/d`, true],
    [`\${SRC}/../../apps:/app`, true],
    [`~/../../apps:/app`, true],
    [`../../.volumes/\${DIR:-../libs}:/lib`, true],
    [`data:/data`, false],
    [{ ...long, source: `../../libs` }, true],
    [{ ...long, source: `subdir/../../../apps` }, true],
    [{ ...long, type: `volume`, source: `data` }, false],
    [{ ...long, source: `/home/me/apps/issuemill/libs` }, true],
    [{ ...long, source: `../../libs`, read_only: true }, false],
    [{ ...long, source: `../../infra/configs/vapid.json` }, false],
  ]
  expect(samples.map(([volume]) => [volume, mayWriteCode(volume)])).toEqual(samples)
})

Deno.test(`no production Compose file gives a service a writable mount of the code`, async () => {
  const offenders: string[] = []
  for await (const { name: file } of Deno.readDir(COMPOSE_DIR)) {
    if (!file.endsWith(`.yml`) || file === `compose.dev.yml`) continue
    for (const [service, { volumes = [] }] of Object.entries(await composeFile(file))) {
      for (const volume of volumes.filter(mayWriteCode)) {
        const source = typeof volume === `string` ? volume : volume.source
        offenders.push(`${file} ${service}: ${source}`)
      }
    }
  }
  expect(offenders, `make the mount read-only, or move it to compose.dev.yml`).toEqual([])
})

Deno.test(`production runs the code in the image, not mounted host source`, async () => {
  // Mounted source would let a restart run code the image was never built from
  // (spy4x/issuemill#2228).
  const shared = await composeFile(`compose.shared.yml`)
  for (const name of SOURCE_SERVICES) {
    expect(shared[name], name).toBeDefined()
    expect(
      targets(shared[name]).filter((target) => SOURCE_TARGETS.includes(target)),
      `${name} mounts source in compose.shared.yml; mount it in compose.dev.yml only`,
    ).toEqual([])
  }
})

Deno.test(`development mounts the source into every service that runs it`, async () => {
  const dev = await composeFile(`compose.dev.yml`)
  for (const name of SOURCE_SERVICES) {
    const wanted = SOURCE_TARGETS.filter((target) => name === `spa` || target !== `/app/i18n`)
    expect(targets(dev[name]).sort(), name).toEqual(wanted.sort())
  }
})

Deno.test(`every service that talks to Valkey waits until it is healthy`, async () => {
  const all = await services()
  expect(all.kv?.healthcheck?.test).toBeDefined()
  // A client names the container `${PROJECT}-kv` as a host (`KV_HOSTNAME`, GlitchTip's
  // `VALKEY_HOST`). An environment may be a list or a map.
  const clients = Object.entries(all).filter(([name, service]) => {
    const env = service.environment
    const lines = Array.isArray(env)
      ? env
      : Object.entries(env ?? {}).map(([key, value]) => `${key}=${value}`)
    return name !== `kv` && lines.some((line) => /=\$\{PROJECT\}-kv$/.test(line))
  })
  expect(clients.map(([name]) => name).sort()).toEqual([`api`, `errors`])
  for (const [name, service] of clients) {
    expect({ name, condition: service.depends_on?.kv?.condition }).toEqual({
      name,
      condition: `service_healthy`,
    })
  }
})

Deno.test(`every service a product service depends on is a product service too`, async () => {
  // The staged start brings the product up first; a dependency left out of the list would be
  // started by Compose anyway, but a reader of the list would not know the product needs it.
  const all = await services()
  const missing = PRODUCT_SERVICES.flatMap((name) =>
    Object.keys(all[name]?.depends_on ?? {}).filter((dep) => !PRODUCT_SERVICES.includes(dep))
      .map((dep) => `${name} → ${dep}`)
  )
  expect(missing).toEqual([])
})

Deno.test(`the database gets longer than the default 10 seconds to shut down`, async () => {
  // Compose kills a container 10 s after asking it to stop. A deploy that recreates the database
  // with a large shared_buffers can need longer for its shutdown checkpoint.
  const grace = (await services()).db?.stop_grace_period
  expect(grace).toMatch(/^\d+s$/)
  expect(Number(grace?.slice(0, -1))).toBeGreaterThanOrEqual(60)
})

Deno.test(`the worker sets NOTES once`, async () => {
  const environment = (await services()).worker?.environment
  const names = (Array.isArray(environment) ? environment : []).map((line) => line.split(`=`)[0])
  expect(names.filter((name) => name === `NOTES`)).toEqual([`NOTES`])
})

Deno.test(`the worker gets at least 60 seconds to finish current jobs on shutdown`, async () => {
  const grace = (await services()).worker?.stop_grace_period
  expect(grace).toMatch(/^\d+s$/)
  expect(Number(grace?.slice(0, -1))).toBeGreaterThanOrEqual(60)
})
