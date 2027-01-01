/** Pure logic of `mixed-load.ts`: the settings, the run order, cgroup parsing and the summary. */

import { percentile } from "./website-numbers.ts"

/** One row of the settings table: the background slice's limits and the agents' environment. */
export interface Setting {
  /** `CPUQuota=` of the parent slice, with a 20 ms period; empty is no quota. */
  cpuQuota: string
  cpuWeight: number
  denoJobs?: number
  heavySlots?: number
}

export const SETTINGS: Record<string, Setting> = {
  "open": { cpuQuota: ``, cpuWeight: 100 },
  // Three slots is what `heavy.sh` gave a caller under this quota when it counted `nproc`.
  "unlocked": { cpuQuota: `1000%`, cpuWeight: 200, denoJobs: 4, heavySlots: 3 },
  "unlocked-5slots": { cpuQuota: `1000%`, cpuWeight: 200, denoJobs: 4, heavySlots: 5 },
  "locked": { cpuQuota: ``, cpuWeight: 200, denoJobs: 4, heavySlots: 5 },
  "low-weight": { cpuQuota: ``, cpuWeight: 50, denoJobs: 4, heavySlots: 5 },
  "two-workers": { cpuQuota: `1000%`, cpuWeight: 200, denoJobs: 2, heavySlots: 5 },
}

export const KINDS = [`scope`, `child`, `docker`, `podman`] as const
export type Kind = typeof KINDS[number]

/** One try of one job; `code` 0 is a pass. */
export interface Attempt {
  kind: Kind
  agent: number
  queueMs: number
  runMs: number
  code: number
  timedOut: boolean
}

export interface BatchResult {
  completedJobs: number
  greenChanges: number
  retries: number
  failures: number
  timeouts: number
}

/** A workload slice's counters over one batch. */
export interface SliceCounters {
  cpuUsec: number
  memoryPeak: number
  anonShmemMax: number
  pswpin: number
  pswpout: number
  diskRead: number
  diskWrite: number
  swapRead: number
  swapWrite: number
}

/** `some` stall time of each resource as a percentage of the batch's wall time. */
export interface Pressure {
  cpu: number
  io: number
  memory: number
}

export interface ProbeStats {
  count: number
  p50: number
  p95: number
  max: number
  over100: number
}

interface BatchBase {
  /** A settings name, or `none` for the probes-only baseline. */
  setting: string
  level: number
  rep: number
  load: number
  desktop: string
}

/** One line of the output file. */
export type BatchRecord =
  & BatchBase
  & ({ status: `skipped` | `aborted` } | {
    status: `done`
    wallMs: number
    attempts: Attempt[]
    result: BatchResult
    slices: Record<Kind, SliceCounters>
    parent: { nrPeriods: number; nrThrottled: number; throttledUsec: number; pressure: Pressure }
    /** `diskWrite` counts every process's bytes, so the workloads' own are part of it. */
    host: { pressure: Pressure; busySec: number; diskWrite: number }
    /** `cpu.max` of the real agents' slice when the jobs end: the ceiling the desktop state set. */
    agentCpuMax: string
    issuemillCpuSec: number
    kwin: ProbeStats
    browser: ProbeStats
  })

/** The four kinds, starting at a different one for each agent so they overlap. */
export function jobOrder(agent: number): Kind[] {
  return KINDS.map((_, i) => KINDS[(agent + i) % KINDS.length])
}

/** The settings of rep `rep` (from 1): rotated by the rep, and reversed on even reps. */
export function settingOrder(settings: readonly string[], rep: number): string[] {
  const at = (rep - 1) % settings.length
  const rotated = [...settings.slice(at), ...settings.slice(0, at)]
  return rep % 2 === 0 ? rotated.reverse() : rotated
}

/** Reads `key value` lines (`cpu.stat`, `memory.stat`); a missing key throws. */
export function parseKeyed<K extends string>(text: string, keys: readonly K[]): Record<K, number> {
  const values = new Map(text.split(`\n`).map((line) => line.split(` `) as [string, string]))
  return Object.fromEntries(keys.map((key) => {
    const value = values.get(key)
    if (value === undefined) throw new Error(`missing key ${key}`)
    return [key, Number(value)]
  })) as Record<K, number>
}

/**
 * Sums a cgroup `io.stat`, keeping the zram device's traffic (swap) apart from the disks'. Its lines
 * are per request queue, so they name whole disks, never partitions.
 */
export function parseIoStat(text: string, zram: string) {
  const sum = { diskRead: 0, diskWrite: 0, swapRead: 0, swapWrite: 0 }
  for (const line of text.split(`\n`)) {
    const [device, ...fields] = line.trim().split(/\s+/)
    if (!fields.length) continue
    const counters = parseKeyed(fields.join(`\n`).replaceAll(`=`, ` `), [`rbytes`, `wbytes`])
    const swap = device === zram
    sum[swap ? `swapRead` : `diskRead`] += counters.rbytes
    sum[swap ? `swapWrite` : `diskWrite`] += counters.wbytes
  }
  return sum
}

/** Bytes written to the whole `disks` of a `/proc/diskstats`, whose sectors are 512 bytes. */
export function parseDiskWrites(text: string, disks: readonly string[]): number {
  const written = new Map(
    text.split(`\n`).map((line) => {
      const fields = line.trim().split(/\s+/)
      return [fields[2], Number(fields[9])]
    }),
  )
  return 512 * sum(disks.map((disk) => {
    const sectors = written.get(disk)
    if (sectors === undefined) throw new Error(`missing disk ${disk}`)
    return sectors
  }))
}

/** The `some` line's total stall time, in microseconds, of a pressure file. */
export function parsePressureTotal(text: string): number {
  const total = text.match(/^some .*total=(\d+)/m)
  if (!total) throw new Error(`missing some total`)
  return Number(total[1])
}

/** Latency figures of one probe; no samples means the probe did not work, so it throws. */
export function probeStats(samples: number[], probe: string): ProbeStats {
  if (!samples.length) throw new Error(`the ${probe} probe recorded no samples`)
  return {
    count: samples.length,
    p50: percentile(samples, 0.5)!,
    p95: percentile(samples, 0.95)!,
    max: Math.max(...samples),
    over100: samples.filter((ms) => ms > 100).length,
  }
}

export function spread(values: number[]) {
  return {
    median: percentile(values, 0.5)!,
    min: Math.min(...values),
    max: Math.max(...values),
  }
}

/** A change (one agent's jobs of `kinds`) is green when each of them passed on some attempt. */
export function batchResult(
  attempts: Attempt[],
  level: number,
  kinds: readonly Kind[] = KINDS,
): BatchResult {
  const passed = new Set(attempts.filter((a) => a.code === 0).map((a) => `${a.agent} ${a.kind}`))
  const tried = new Set(attempts.map((a) => `${a.agent} ${a.kind}`))
  const agents = Array.from({ length: level }, (_, agent) => agent)
  return {
    completedJobs: passed.size,
    greenChanges: agents.filter((agent) => kinds.every((k) => passed.has(`${agent} ${k}`))).length,
    retries: attempts.length - tried.size,
    failures: attempts.filter((a) => a.code !== 0).length,
    timeouts: attempts.filter((a) => a.timedOut).length,
  }
}

type Done = Extract<BatchRecord, { status: `done` }>
type Column<T> = [title: string, value: (row: T) => number]

const GIB = 1024 ** 3
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const perHour = (count: number, wallMs: number) => count * 3_600_000 / wallMs
const slices = (b: Done, value: (s: SliceCounters) => number) =>
  sum(Object.values(b.slices).map(value))
const benchCpuSec = (b: Done) => slices(b, (s) => s.cpuUsec) / 1e6
/** The waits of the jobs that take a heavy slot; a container takes none. */
const queueSec = (b: Done, p: number) => {
  const waits = b.attempts.filter((a) => a.kind === `scope` || a.kind === `child`)
    .map((a) => a.queueMs / 1000)
  return percentile(waits, p) ?? 0
}

const BATCH_COLUMNS: Column<Done>[] = [
  [`wall s`, (b) => b.wallMs / 1000],
  [`jobs/h`, (b) => perHour(b.result.completedJobs, b.wallMs)],
  [`green/h`, (b) => perHour(b.result.greenChanges, b.wallMs)],
  [`queue s`, (b) => queueSec(b, 0.5)],
  [`longest queue s`, (b) => queueSec(b, 1)],
  [`CPU s`, benchCpuSec],
  [`peak GiB`, (b) => slices(b, (s) => s.memoryPeak) / GIB],
  [`swap MiB`, (b) => slices(b, (s) => s.swapRead + s.swapWrite) / 1024 ** 2],
  [`disk MiB`, (b) => slices(b, (s) => s.diskRead + s.diskWrite) / 1024 ** 2],
  [
    `other disk write MiB`,
    (b) => (b.host.diskWrite - slices(b, (s) => s.diskWrite)) / 1024 ** 2,
  ],
  [`throttled %`, (b) => 100 * b.parent.nrThrottled / (b.parent.nrPeriods || 1)],
  [`host cpu %`, (b) => b.host.pressure.cpu],
  [`host io %`, (b) => b.host.pressure.io],
  [`host mem %`, (b) => b.host.pressure.memory],
  [`slice cpu %`, (b) => b.parent.pressure.cpu],
  [`kwin p95 ms`, (b) => b.kwin.p95],
  [`browser p95 ms`, (b) => b.browser.p95],
  [`background CPU s`, (b) => b.host.busySec - benchCpuSec(b)],
  [`failures`, (b) => b.result.failures],
  [`retries`, (b) => b.result.retries],
  [`timeouts`, (b) => b.result.timeouts],
]

const WORKLOAD_COLUMNS: Column<{ b: Done; kind: Kind }>[] = [
  [`CPU s`, ({ b, kind }) => b.slices[kind].cpuUsec / 1e6],
  [`run s`, ({ b, kind }) => {
    const runs = b.attempts.filter((a) => a.kind === kind).map((a) => a.runMs / 1000)
    return runs.length ? percentile(runs, 0.5)! : 0
  }],
  [`peak GiB`, ({ b, kind }) => b.slices[kind].memoryPeak / GIB],
  [`anon+shmem GiB`, ({ b, kind }) => b.slices[kind].anonShmemMax / GIB],
  [`swap in pages`, ({ b, kind }) => b.slices[kind].pswpin],
  [`swap out pages`, ({ b, kind }) => b.slices[kind].pswpout],
  [`disk read MiB`, ({ b, kind }) => b.slices[kind].diskRead / 1024 ** 2],
  [`disk write MiB`, ({ b, kind }) => b.slices[kind].diskWrite / 1024 ** 2],
]

const cell = <T>(rows: T[], value: (row: T) => number) => {
  if (!rows.length) return `-`
  const { median, min, max } = spread(rows.map(value))
  return `${median.toFixed(1)} (${min.toFixed(1)}-${max.toFixed(1)})`
}

const row = (cells: (string | number)[]) => `| ${cells.join(` | `)} |`
const table = (head: string[], rows: string[]) =>
  [row(head), row(head.map(() => `---`)), ...rows].join(`\n`)

/** Markdown tables of the output file: median (min-max) over reps per setting and level. */
export function summarize(records: BatchRecord[]): string {
  const groups = Map.groupBy(records, (r) => `${r.setting} ${r.level}`)
  const batches: string[] = []
  const workloads: string[] = []
  for (const group of groups.values()) {
    const { setting, level } = group[0]
    const done = group.filter((r): r is Done => r.status === `done`)
    const count = (status: BatchRecord[`status`]) => group.filter((r) => r.status === status).length
    batches.push(row([
      setting,
      level,
      `${done.length}/${count(`skipped`)}/${count(`aborted`)}`,
      ...BATCH_COLUMNS.map(([, value]) => cell(done, value)),
    ]))
    if (!level) continue
    for (const kind of KINDS) {
      const rows = done.map((b) => ({ b, kind }))
      workloads.push(
        row([setting, level, kind, ...WORKLOAD_COLUMNS.map(([, value]) => cell(rows, value))]),
      )
    }
  }
  return [
    table(
      [`setting`, `level`, `done/skipped/aborted`, ...BATCH_COLUMNS.map(([title]) => title)],
      batches,
    ),
    table([`setting`, `level`, `workload`, ...WORKLOAD_COLUMNS.map(([title]) => title)], workloads),
  ].join(`\n\n`)
}
