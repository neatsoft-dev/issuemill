/**
 * `deno task bench:mixed-load`: how much agent work each setting of the background slice finishes,
 * and what the desktop feels meanwhile. A Linux host tool: systemd, cgroup v2, Docker, rootless
 * Podman and `sudo -n`.
 *
 *   --out <file.jsonl> --settings a,b --levels 3,6 [--reps 1] [--first-rep 1]
 *   --summary <file.jsonl>
 */

import { fromFileUrl } from "@std/path"
import { runCommand } from "@spy4x/platform/server/run-command"
import { chromium } from "playwright"
import {
  type Attempt,
  type BatchRecord,
  batchResult,
  jobOrder,
  type Kind,
  KINDS,
  parseDiskWrites,
  parseIoStat,
  parseKeyed,
  parsePressureTotal,
  type Pressure,
  probeStats,
  settingOrder,
  SETTINGS,
  type SliceCounters,
  summarize,
} from "./mixed-load-lib.ts"

/** Pure unit tests: together about 15 CPU-seconds. */
const TESTS = [
  `rank`,
  `queue`,
  `overlap`,
  `holds`,
  `stale`,
  `room`,
  `focus`,
  `aliases`,
  `recipe`,
  `covered`,
  `narrowed`,
  `planners`,
  `stops`,
  `owner-notes`,
  `red-main`,
  `plan`,
].map((name) => `libs/server/engine-queue/${name}.test.ts`)
/** Type-checked with a cold cache after the lint. */
const CHECKED = [`libs/server/engine-queue/queue.ts`, `libs/server/engine-queue/rank.ts`]
const DENO_IMAGE = `denoland/deno:2.9.7`
const PG_IMAGE = `docker.io/library/postgres:19.0-alpine`
/**
 * A fresh database and a fixed number of transactions, on a disk that is not a tmpfs. The commits
 * wait for the disk, so the count is small: the job is bound by I/O more than by CPU.
 */
const PG_SCRIPT = `chown postgres /bench && exec gosu postgres sh -ec '
  initdb -D /bench/db >/dev/null
  pg_ctl -D /bench/db -o "-k /tmp -c listen_addresses=" -l /bench/log -w start >/dev/null
  pgbench -h /tmp -i -q -s 10 postgres
  pgbench -h /tmp -c 4 -j 2 -t 150 postgres >/dev/null
  pg_ctl -D /bench/db -w stop >/dev/null'`
const PAGE = `<button>go</button><div id="rows"></div><script>
  window.samples = []
  document.querySelector("button").onclick = (event) => {
    document.querySelector("#rows").innerHTML = Array.from({ length: 300 },
      (_, i) => "<div>row " + i + " " + Math.random() + "</div>").join("")
    requestAnimationFrame(() => requestAnimationFrame(
      () => samples.push(performance.now() - event.timeStamp)))
  }
</script>`
const GIB = 1024 ** 3
const REPO = fromFileUrl(new URL(`../../`, import.meta.url)).replace(/\/$/, ``)

/** Aborted by SIGINT, SIGTERM and SIGHUP; every loop and child watches it, so cleanup always runs. */
const stop = new AbortController()

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener(`abort`, done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    if (signal?.aborted) done()
    else signal?.addEventListener(`abort`, done)
  })

/** Runs a setup command and returns its output; a failure throws. */
async function sh(...command: string[]): Promise<string> {
  const result = await runCommand(command, { signal: AbortSignal.timeout(600_000) })
  if (!result.success) throw new Error(`${command.join(` `)}: ${result.stderr}`)
  return result.stdout.trim()
}

/** Runs a cleanup command; what it removes may be gone already. */
const quietly = (...command: string[]) =>
  runCommand(command, { signal: AbortSignal.timeout(120_000) })

const read = (path: string) => Deno.readTextFile(path)

async function memAvailable(): Promise<number> {
  const match = (await read(`/proc/meminfo`)).match(/^MemAvailable:\s+(\d+)/m)
  if (!match) throw new Error(`missing MemAvailable`)
  return Number(match[1]) * 1024
}

async function desktopState(): Promise<string> {
  const sessions = await sh(`loginctl`, `list-sessions`, `--no-legend`)
  const id = sessions.split(`\n`).map((line) => line.trim().split(/\s+/))
    .find((fields) => fields[3] === `seat0`)?.[0]
  if (!id) return `unknown`
  const hint = await sh(`loginctl`, `show-session`, id, `-p`, `LockedHint`, `--value`)
  return hint === `yes` ? `locked` : hint === `no` ? `unlocked` : `unknown`
}

/** Host totals: stall microseconds per resource, busy CPU seconds and bytes written to disks. */
async function hostCounters() {
  const [cpu, io, memory] = await Promise.all(
    [`cpu`, `io`, `memory`].map(async (r) => parsePressureTotal(await read(`/proc/pressure/${r}`))),
  )
  // user nice system idle iowait irq softirq steal, in USER_HZ (100 per second).
  const ticks = (await read(`/proc/stat`)).split(`\n`)[0].split(/\s+/).slice(1).map(Number)
  const busy = [0, 1, 2, 5, 6, 7].reduce((sum, i) => sum + ticks[i], 0)
  const disks = (await Array.fromAsync(Deno.readDir(`/sys/block`))).map((entry) => entry.name)
    .filter((name) => /^(nvme|sd|vd)/.test(name))
  const diskWrite = parseDiskWrites(await read(`/proc/diskstats`), disks)
  return { pressure: { cpu, io, memory }, busySec: busy / 100, diskWrite }
}

const share = (from: Pressure, to: Pressure, wallMs: number): Pressure => ({
  cpu: (to.cpu - from.cpu) / wallMs / 10,
  io: (to.io - from.io) / wallMs / 10,
  memory: (to.memory - from.memory) / wallMs / 10,
})

async function cgroupOf(unit: string, manager: `--user` | `--system`): Promise<string> {
  const path = await sh(`systemctl`, manager, `show`, `-p`, `ControlGroup`, `--value`, unit)
  return path && `/sys/fs/cgroup${path}`
}

async function issuemillCpuSec(): Promise<number> {
  const path = await cgroupOf(`app-issuemill.slice`, `--user`)
  if (!path) return 0
  return parseKeyed(await read(`${path}/cpu.stat`), [`usage_usec`]).usage_usec / 1e6
}

/** `quota period` of the real agents' slice in microseconds, such as `200000 20000`, or `none`. */
async function agentCpuMax(): Promise<string> {
  const path = await cgroupOf(`app-issuemill.slice`, `--user`)
  return path ? (await read(`${path}/cpu.max`)).trim() : `none`
}

async function sliceCounters(
  path: string,
  zram: string,
  anonShmemMax: number,
): Promise<SliceCounters> {
  const cpu = parseKeyed(await read(`${path}/cpu.stat`), [`usage_usec`])
  const memory = parseKeyed(await read(`${path}/memory.stat`), [`pswpin`, `pswpout`])
  return {
    cpuUsec: cpu.usage_usec,
    memoryPeak: Number(await read(`${path}/memory.peak`)),
    anonShmemMax,
    ...memory,
    ...parseIoStat(await read(`${path}/io.stat`), zram),
  }
}

/** Desktop bus round trips, one per 100 ms. Each includes starting `busctl`: it has no repeat. */
async function kwinProbe(until: AbortSignal): Promise<number[]> {
  const samples: number[] = []
  while (!until.aborted) {
    const from = performance.now()
    await sh(
      ...[`busctl`, `--user`, `--timeout=10`, `call`, `org.kde.KWin`, `/KWin`],
      ...[`org.freedesktop.DBus.Peer`, `Ping`],
    )
    const took = performance.now() - from
    samples.push(took)
    await sleep(Math.max(0, 100 - took), until)
  }
  return samples
}

/** A click every 250 ms on a page that redraws 300 rows, timed in the page to the next frame. */
async function browserProbe(until: AbortSignal): Promise<number[]> {
  // Playwright's own signal handlers would exit before this script's cleanup.
  const browser = await chromium.launch({
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
  try {
    const page = await browser.newPage()
    await page.setContent(PAGE)
    while (!until.aborted) {
      const from = performance.now()
      await page.click(`button`)
      await sleep(Math.max(0, 250 - (performance.now() - from)), until)
    }
    await sleep(500)
    return await page.evaluate(`window.samples`) as number[]
  } finally {
    await browser.close()
  }
}

/** The names of one batch's slices. */
function sliceNames(id: string) {
  return {
    parent: `app-mixbench${id}.slice`,
    scope: `app-mixbench${id}-scope.slice`,
    child: `app-mixbench${id}-child.slice`,
    docker: `system-mixbench${id}.slice`,
    podman: `user-mixbench${id}.slice`,
  }
}

interface Run {
  id: string
  dir: string
  env: Record<string, string>
  signal: AbortSignal
}

/** One try of one job, in its slice; a timeout or an abort stops its unit or container. */
async function attempt(run: Run, kind: Kind, agent: number, n: number): Promise<Attempt> {
  const name = `mixbench${run.id}-a${agent}-${kind}-${n}`
  const slice = sliceNames(run.id)[kind]
  const denoDir = `${run.dir}/deno-${agent}`
  const stamp = `${run.dir}/${name}.start`
  const scope = [`systemd-run`, `--user`, `--scope`, `-q`, `--collect`, `--unit=${name}`]
  // A slot of the limiter, then the moment the wait ended.
  const heavy = [
    `${Deno.env.get(`HOME`)}/sync/code/dotfiles/tools/heavy.sh`,
    ...[`bash`, `-c`, `date +%s%3N > "$0"; exec "$@"`, stamp],
  ]
  const container = [`run`, `--rm`, `--name=${name}`, `--cgroup-parent=${slice}`, `--network=none`]
  container.push(`--security-opt=label=disable`)
  let command: string[]
  if (kind === `scope`) {
    command = [
      ...scope,
      `--slice=${slice}`,
      ...heavy,
      ...[`deno`, `test`, `--no-check`, `--parallel`, `-A`, ...TESTS],
    ]
  } else if (kind === `child`) {
    // A cold type-check cache every time.
    for (const suffix of [``, `-shm`, `-wal`]) {
      await Deno.remove(`${denoDir}/check_cache_v2${suffix}`).catch((error) => {
        if (!(error instanceof Deno.errors.NotFound)) throw error
      })
    }
    command = [
      ...scope,
      `--slice=${slice}`,
      ...heavy,
      ...[`bash`, `-c`, `deno lint && deno check "$@"`, `check`, ...CHECKED],
    ]
  } else if (kind === `docker`) {
    command = [
      `docker`,
      ...container,
      `--user=${Deno.uid()}:${Deno.gid()}`,
      ...[`-e`, `DENO_DIR=/deno-dir`, `-e`, `HOME=/tmp`],
      ...[`-v`, `${run.dir}/repo:/repo:ro`, `-v`, `${denoDir}:/deno-dir`, `-w`, `/repo`],
      ...[DENO_IMAGE, `test`, `--no-check`, `--parallel`, `-A`, ...TESTS],
    ]
  } else {
    await Deno.mkdir(`${run.dir}/pg/${name}`, { recursive: true })
    command = [
      `podman`,
      ...container,
      ...[`-v`, `${run.dir}/pg/${name}:/bench`, PG_IMAGE, `sh`, `-c`, PG_SCRIPT],
    ]
  }

  const timeout = AbortSignal.timeout(300_000)
  const signal = AbortSignal.any([run.signal, timeout])
  let stopped: Promise<unknown> | undefined
  // The client's own signal does not end a container, and a scope's workers outlive their parent.
  const halt = () => {
    stopped = kind === `docker` || kind === `podman`
      ? quietly(kind, `rm`, `-f`, name)
      : quietly(`systemctl`, `--user`, `stop`, `${name}.scope`)
  }
  signal.addEventListener(`abort`, halt, { once: true })
  const from = Date.now()
  const result = await runCommand(command, {
    cwd: `${run.dir}/repo`,
    env: { ...run.env, DENO_DIR: denoDir },
    clearEnv: true,
    killGroup: true,
    signal,
  })
  const end = Date.now()
  signal.removeEventListener(`abort`, halt)
  await stopped
  const queued = kind === `scope` || kind === `child`
  const started = queued ? Number(await read(stamp).catch(() => `${end}`)) : from
  if (!result.success && !run.signal.aborted) {
    const tail = `${result.stdout}\n${result.stderr}`.trim().split(`\n`).slice(-15).join(`\n`)
    console.error(`${kind} of agent ${agent} failed with ${result.code}:\n${tail}`)
  }
  return {
    kind,
    agent,
    queueMs: started - from,
    runMs: end - started,
    code: result.success ? 0 : result.code || 1,
    timedOut: timeout.aborted,
  }
}

/** One agent's change: its four jobs in turn, each retried once. */
async function agentJobs(run: Run, agent: number, attempts: Attempt[]) {
  for (const kind of jobOrder(agent)) {
    for (let n = 1; n <= 2 && !run.signal.aborted; n++) {
      const result = await attempt(run, kind, agent, n)
      attempts.push(result)
      if (result.code === 0) break
    }
  }
}

/** The environment of an agent's processes under `setting`. */
function agentEnv(dir: string, id: string, setting: string): Record<string, string> {
  const env = Deno.env.toObject()
  delete env.HEAVY_SLOT
  delete env.HEAVY_SLOTS
  delete env.DENO_JOBS
  const { denoJobs, heavySlots } = SETTINGS[setting]
  if (denoJobs) env.DENO_JOBS = `${denoJobs}`
  if (heavySlots) env.HEAVY_SLOTS = `${heavySlots}`
  env.HEAVY_LOCK_DIR = `${dir}/locks-${id}`
  return env
}

/** One batch in slices of its own. `setting` `none` is the baseline: probes and no jobs. */
async function batch(
  dir: string,
  setting: string,
  level: number,
  rep: number,
): Promise<BatchRecord> {
  const load = Number((await read(`/proc/loadavg`)).split(` `)[0])
  const base = { setting, level, rep, load, desktop: await desktopState() }
  if (await memAvailable() < 16 * GIB) return { ...base, status: `skipped` }

  const id = [...crypto.getRandomValues(new Uint8Array(3))]
    .map((byte) => byte.toString(16).padStart(2, `0`)).join(``)
  const slices = sliceNames(id)
  const userUnits = [slices.scope, slices.child, slices.parent, slices.podman]
  const limits = SETTINGS[setting === `none` ? `open` : setting]
  const abort = new AbortController()
  const probes = new AbortController()
  const signal = AbortSignal.any([stop.signal, abort.signal])
  let probeFailure: unknown
  try {
    const user = [`systemctl`, `--user`]
    const root = [`sudo`, `-n`, `systemctl`]
    await sh(...user, `start`, ...userUnits)
    await sh(...root, `start`, slices.docker)
    await sh(
      ...[...user, `set-property`, `--runtime`, slices.parent, `IOAccounting=yes`],
      `CPUQuota=${limits.cpuQuota}`,
      `CPUQuotaPeriodSec=${limits.cpuQuota ? `20ms` : ``}`,
      `CPUWeight=${limits.cpuWeight}`,
    )
    // No CPU weight below the parent: the agents' slice has no cpu controller inside it either.
    for (const unit of [slices.scope, slices.child, slices.podman]) {
      await sh(...user, `set-property`, `--runtime`, unit, `IOAccounting=yes`)
    }
    await sh(...root, `set-property`, `--runtime`, slices.docker, `IOAccounting=yes`)
    const paths = {
      scope: await cgroupOf(slices.scope, `--user`),
      child: await cgroupOf(slices.child, `--user`),
      docker: await cgroupOf(slices.docker, `--system`),
      podman: await cgroupOf(slices.podman, `--user`),
    }
    const parentPath = await cgroupOf(slices.parent, `--user`)
    const zram = (await read(`/sys/block/zram0/dev`)).trim()

    // A probe or the memory watch that dies ends the jobs; its error is thrown after they stop.
    const guard = <T>(task: Promise<T>, otherwise: T) =>
      task.catch((error) => {
        probeFailure ??= error
        abort.abort()
        return otherwise
      })
    const kwin = guard(kwinProbe(probes.signal), [])
    const browser = guard(browserProbe(probes.signal), [])
    const peaks: Record<Kind, number> = { scope: 0, child: 0, docker: 0, podman: 0 }
    let low = false
    const watching = async () => {
      while (!probes.signal.aborted) {
        for (const kind of KINDS) {
          const stat = parseKeyed(await read(`${paths[kind]}/memory.stat`), [`anon`, `shmem`])
          peaks[kind] = Math.max(peaks[kind], stat.anon + stat.shmem)
        }
        if (await memAvailable() < 8 * GIB) {
          low = true
          abort.abort()
        }
        await sleep(500, probes.signal)
      }
    }
    const watch = guard(watching(), undefined)

    const host = await hostCounters()
    const issuemill = await issuemillCpuSec()
    const attempts: Attempt[] = []
    const run = { id, dir, env: agentEnv(dir, id, setting === `none` ? `open` : setting), signal }
    const from = performance.now()
    let wallMs = 0
    try {
      if (level === 0) await sleep(15_000, signal)
      await Promise.all(
        Array.from({ length: level }, (_, agent) => agentJobs(run, agent, attempts)),
      )
      wallMs = performance.now() - from
    } finally {
      probes.abort()
      await Promise.all([kwin, browser, watch])
    }
    if (probeFailure) throw probeFailure
    stop.signal.throwIfAborted()
    if (low) return { ...base, status: `aborted` }

    const hostAfter = await hostCounters()
    const cpu = parseKeyed(await read(`${parentPath}/cpu.stat`), [
      `nr_periods`,
      `nr_throttled`,
      `throttled_usec`,
    ])
    const stall = async (resource: string) =>
      parsePressureTotal(await read(`${parentPath}/${resource}.pressure`))
    const none = { cpu: 0, io: 0, memory: 0 }
    const own = { cpu: await stall(`cpu`), io: await stall(`io`), memory: await stall(`memory`) }
    const counters = {} as Record<Kind, SliceCounters>
    for (const kind of KINDS) counters[kind] = await sliceCounters(paths[kind], zram, peaks[kind])
    return {
      ...base,
      status: `done`,
      wallMs: Math.round(wallMs),
      attempts,
      result: batchResult(attempts, level),
      slices: counters,
      parent: {
        nrPeriods: cpu.nr_periods,
        nrThrottled: cpu.nr_throttled,
        throttledUsec: cpu.throttled_usec,
        pressure: share(none, own, wallMs),
      },
      host: {
        pressure: share(host.pressure, hostAfter.pressure, wallMs),
        busySec: hostAfter.busySec - host.busySec,
        diskWrite: hostAfter.diskWrite - host.diskWrite,
      },
      agentCpuMax: await agentCpuMax(),
      issuemillCpuSec: await issuemillCpuSec() - issuemill,
      kwin: probeStats(await kwin, `kwin`),
      browser: probeStats(await browser, `browser`),
    }
  } finally {
    probes.abort()
    await quietly(`systemctl`, `--user`, `stop`, ...userUnits)
    await quietly(`systemctl`, `--user`, `revert`, ...userUnits)
    await quietly(`sudo`, `-n`, `systemctl`, `stop`, slices.docker)
    await quietly(`sudo`, `-n`, `systemctl`, `revert`, slices.docker)
    // Each job's database, deleted outside the measured time; its files belong to Podman's users.
    await quietly(`podman`, `unshare`, `rm`, `-rf`, `${dir}/pg`)
  }
}

/** Makes the checkout and one `DENO_DIR` per agent, filled by one unmeasured run of each job. */
async function prepare(dir: string, agents: number) {
  await Deno.mkdir(`${dir}/repo`)
  await sh(`git`, `-C`, REPO, `archive`, `-o`, `${dir}/repo.tar`, `HEAD`)
  await sh(`tar`, `-xf`, `${dir}/repo.tar`, `-C`, `${dir}/repo`)
  await sh(`cp`, `-a`, `--reflink=auto`, `${REPO}/node_modules`, `${dir}/repo/`)
  await Deno.mkdir(`${dir}/deno-0`)
  console.error(`warming up`)
  const warm = await batch(dir, `open`, 1, 0)
  if (warm.status !== `done` || warm.result.greenChanges !== 1) {
    throw new Error(`the warm-up did not pass: ${warm.status}`)
  }
  for (let agent = 1; agent < agents; agent++) {
    await sh(`cp`, `-a`, `--reflink=auto`, `${dir}/deno-0`, `${dir}/deno-${agent}`)
  }
}

function options(args: string[]): Map<string, string> {
  const values = new Map<string, string>()
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i].replace(/^--/, ``)
    const known = [`out`, `settings`, `levels`, `reps`, `first-rep`, `summary`]
    if (!known.includes(flag) || args[i + 1] === undefined) throw new Error(`bad option ${args[i]}`)
    values.set(flag, args[i + 1])
  }
  return values
}

function positive(text: string): number {
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`${text} is not a positive whole number`)
  return Number(text)
}

async function main(args: string[]) {
  const values = options(args)
  const summary = values.get(`summary`)
  if (summary) {
    const lines = (await read(summary)).trim().split(`\n`)
    console.log(summarize(lines.map((line) => JSON.parse(line) as BatchRecord)))
    return
  }
  const out = values.get(`out`)
  const settings = values.get(`settings`)?.split(`,`) ?? []
  const levels = values.get(`levels`)?.split(`,`).map(positive) ?? []
  if (!out || !settings.length || !levels.length) throw new Error(`--out, --settings, --levels`)
  for (const name of settings) {
    if (!SETTINGS[name]) throw new Error(`unknown setting ${name}`)
  }
  const first = positive(values.get(`first-rep`) ?? `1`)
  const reps = positive(values.get(`reps`) ?? `1`)

  const dir = await Deno.makeTempDir({ dir: `${Deno.env.get(`HOME`)}/.cache`, prefix: `mixbench-` })
  const record = async (setting: string, level: number, rep: number) => {
    stop.signal.throwIfAborted()
    const line = await batch(dir, setting, level, rep)
    await Deno.writeTextFile(out, `${JSON.stringify(line)}\n`, { append: true })
    const wall = line.status === `done`
      ? ` ${(line.wallMs / 1000).toFixed(1)} s, ${line.result.greenChanges} green`
      : ``
    console.error(`rep ${rep} level ${level} ${setting}: ${line.status}${wall}`)
  }
  try {
    console.error(`run folder ${dir}`)
    await prepare(dir, Math.max(...levels))
    for (let rep = first; rep < first + reps; rep++) {
      await record(`none`, 0, rep)
      for (const level of levels) {
        for (const setting of settingOrder(settings, rep)) await record(setting, level, rep)
      }
    }
  } finally {
    await quietly(`podman`, `unshare`, `rm`, `-rf`, dir)
  }
}

if (import.meta.main) {
  // The session's own slice would throttle the driver and the probes, so they run in app.slice
  // like a desktop app.
  if (Deno.env.get(`MIXBENCH_IN_APP`)) {
    for (const signal of [`SIGINT`, `SIGTERM`, `SIGHUP`] as const) {
      Deno.addSignalListener(signal, () => stop.abort(new Error(`stopped by ${signal}`)))
    }
    await main(Deno.args).catch((error) => {
      if (!stop.signal.aborted) throw error
      console.error(`${stop.signal.reason.message}; cleaned up`)
      Deno.exit(130)
    })
  } else {
    const child = new Deno.Command(`systemd-run`, {
      args: [
        ...[`--user`, `--scope`, `-q`, `--slice=app.slice`, Deno.execPath(), `run`],
        ...[`-A`, fromFileUrl(import.meta.url), ...Deno.args],
      ],
      env: { MIXBENCH_IN_APP: `1` },
    }).spawn()
    for (const signal of [`SIGINT`, `SIGTERM`, `SIGHUP`] as const) {
      Deno.addSignalListener(signal, () => child.kill(signal))
    }
    Deno.exit((await child.status).code)
  }
}
