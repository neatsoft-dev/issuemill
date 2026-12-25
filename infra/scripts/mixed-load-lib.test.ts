import { expect } from "@std/expect"
import {
  type BatchRecord,
  batchResult,
  jobOrder,
  type Kind,
  parseDiskWrites,
  parseIoStat,
  parseKeyed,
  parsePressureTotal,
  probeStats,
  settingOrder,
  spread,
  summarize,
} from "./mixed-load-lib.ts"

Deno.test(`cpu.stat and memory.stat keys are read, and a missing key is named`, () => {
  const cpu = `usage_usec 120\nnr_periods 7\nnr_throttled 2\nthrottled_usec 5\n`
  expect(parseKeyed(cpu, [`usage_usec`, `nr_throttled`])).toEqual({
    usage_usec: 120,
    nr_throttled: 2,
  })
  expect(() => parseKeyed(cpu, [`anon`])).toThrow(`anon`)
  expect(() => parseKeyed(``, [`pswpin`])).toThrow(`pswpin`)
})

Deno.test(`io.stat counts disks, keeps zram apart and skips a device with no counters`, () => {
  const text = `251:0 rbytes=100 wbytes=200 rios=1 wios=2\n259:4\n` +
    `259:0 rbytes=10 wbytes=20 rios=1 wios=1\n8:0 rbytes=1 wbytes=2\n`
  expect(parseIoStat(text, `251:0`)).toEqual({
    diskRead: 11,
    diskWrite: 22,
    swapRead: 100,
    swapWrite: 200,
  })
  expect(parseIoStat(``, `251:0`)).toEqual({
    diskRead: 0,
    diskWrite: 0,
    swapRead: 0,
    swapWrite: 0,
  })
  expect(() => parseIoStat(`259:0 rbytes=1 rios=1`, `251:0`)).toThrow(`wbytes`)
})

Deno.test(`disk writes sum the named whole disks, not their partitions, and name a missing disk`, () => {
  const text = ` 259 0 nvme1n1 5 0 9 1 7 0 100 3 0 0 0\n 259 1 nvme1n1p1 5 0 9 1 7 0 60 3 0 0 0\n` +
    ` 251 0 zram0 5 0 9 1 7 0 900 3 0 0 0\n 259 4 nvme0n1 5 0 9 1 7 0 2 3 0 0 0\n`
  expect(parseDiskWrites(text, [`nvme1n1`, `nvme0n1`])).toBe(102 * 512)
  expect(() => parseDiskWrites(text, [`sda`])).toThrow(`missing disk sda`)
})

Deno.test(`pressure reads the some total and fails without it`, () => {
  const text = `some avg10=1.00 avg60=0.50 avg300=0.10 total=4200\nfull avg10=0 total=9\n`
  expect(parsePressureTotal(text)).toBe(4200)
  expect(() => parsePressureTotal(`full avg10=0 total=9`)).toThrow(`some total`)
})

Deno.test(`probe percentiles cover one sample and an even count, and no samples throws`, () => {
  expect(probeStats([7], `kwin`)).toEqual({ count: 1, p50: 7, p95: 7, max: 7, over100: 0 })
  const four = probeStats([400, 10, 30, 20], `kwin`)
  expect([four.p50, four.max, four.over100]).toEqual([25, 400, 1])
  expect(probeStats(Array.from({ length: 21 }, (_, i) => i), `kwin`).p95).toBe(19)
  expect(() => probeStats([], `browser`)).toThrow(`browser`)
  expect(spread([3, 1, 2])).toEqual({ median: 2, min: 1, max: 3 })
})

Deno.test(`every rep runs each setting once, in an order that differs between reps`, () => {
  const names = [`a`, `b`, `c`, `d`, `e`, `f`]
  const orders = [1, 2, 3].map((rep) => settingOrder(names, rep))
  for (const order of orders) expect([...order].sort()).toEqual(names)
  expect(orders[0]).toEqual(names)
  expect(orders[1]).toEqual([`a`, `f`, `e`, `d`, `c`, `b`])
  expect(orders[2]).toEqual([`c`, `d`, `e`, `f`, `a`, `b`])
})

Deno.test(`agents start on different job kinds and each runs all four`, () => {
  expect(jobOrder(0)).toEqual([`scope`, `child`, `docker`, `podman`])
  expect(jobOrder(5)).toEqual([`child`, `docker`, `podman`, `scope`])
})

const attempt = (agent: number, kind: Kind, code: number, timedOut = false) => ({
  kind,
  agent,
  queueMs: 0,
  runMs: 1000,
  code,
  timedOut,
})

Deno.test(`a change with a failed job is not green`, () => {
  const jobs = [attempt(0, `scope`, 0), attempt(0, `child`, 1), attempt(0, `child`, 1)]
  expect(batchResult(jobs, 1, [`scope`, `child`])).toEqual({
    completedJobs: 1,
    greenChanges: 0,
    retries: 1,
    failures: 2,
    timeouts: 0,
  })
})

Deno.test(`a job that passes on retry counts its change green and one retry`, () => {
  const jobs = [attempt(0, `scope`, 0), attempt(0, `child`, 137, true), attempt(0, `child`, 0)]
  expect(batchResult(jobs, 1, [`scope`, `child`])).toEqual({
    completedJobs: 2,
    greenChanges: 1,
    retries: 1,
    failures: 1,
    timeouts: 1,
  })
})

/** A finished batch whose wall time is `wallMs`; everything else is a fixed small number. */
function record(wallMs: number, status: BatchRecord[`status`] = `done`): BatchRecord {
  const slice = {
    cpuUsec: 2e6,
    memoryPeak: 1024 ** 3,
    anonShmemMax: 1,
    pswpin: 0,
    pswpout: 0,
    diskRead: 0,
    diskWrite: 1024 ** 2,
    swapRead: 0,
    swapWrite: 0,
  }
  const probe = probeStats([5], `kwin`)
  const pressure = { cpu: 1, io: 2, memory: 3 }
  const base = { setting: `open`, level: 3, rep: 1, load: 1, desktop: `unlocked` }
  if (status !== `done`) return { ...base, status }
  return {
    ...base,
    status,
    wallMs,
    attempts: [attempt(0, `scope`, 0)],
    result: batchResult([attempt(0, `scope`, 0)], 1, [`scope`]),
    slices: { scope: slice, child: slice, docker: slice, podman: slice },
    parent: { nrPeriods: 10, nrThrottled: 5, throttledUsec: 1, pressure },
    host: { pressure, busySec: 20, diskWrite: 5 * 1024 ** 2 },
    agentCpuMax: `max 20000`,
    issuemillCpuSec: 1,
    kwin: probe,
    browser: probe,
  }
}

Deno.test(`the summary of one rep shows its value with an equal range`, () => {
  expect(summarize([record(2000)])).toContain(`| open | 3 | 1/0/0 | 2.0 (2.0-2.0) |`)
})

Deno.test(`the summary shows the median and range of three reps and counts an aborted one`, () => {
  const records = [record(3000), record(1000), record(2000), record(9000, `aborted`)]
  expect(summarize(records)).toContain(`| open | 3 | 3/0/1 | 2.0 (1.0-3.0) |`)
  expect(summarize([record(0, `skipped`)])).toContain(`| open | 3 | 0/1/0 | - |`)
})

/** The summary's cell under `title` in its first table's first row. */
function cellOf(batch: BatchRecord, title: string): string {
  const [head, , first] = summarize([batch]).split(`\n`).map((line) => line.split(` | `))
  return first[head.indexOf(title)]
}

Deno.test(`the summary's longest queue covers both limited jobs and leaves containers out`, () => {
  const batch = record(1000)
  if (batch.status !== `done`) throw new Error(`not done`)
  const waited = (kind: Kind, queueMs: number) => ({ ...attempt(0, kind, 0), queueMs })
  batch.attempts = [waited(`scope`, 1000), waited(`child`, 23_000), waited(`docker`, 90_000)]
  expect(cellOf(batch, `queue s`)).toBe(`12.0 (12.0-12.0)`)
  expect(cellOf(batch, `longest queue s`)).toBe(`23.0 (23.0-23.0)`)
})

Deno.test(`the summary's other disk writes leave out the workloads' own`, () => {
  expect(cellOf(record(1000), `other disk write MiB`)).toBe(`1.0 (1.0-1.0)`)
})

Deno.test(`the summary's rates are per hour of wall time`, () => {
  expect(cellOf(record(2000), `jobs/h`)).toBe(`1800.0 (1800.0-1800.0)`)
  expect(cellOf(record(2000), `green/h`)).toBe(`1800.0 (1800.0-1800.0)`)
})
