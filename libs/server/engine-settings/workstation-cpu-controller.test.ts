import { expect } from "@std/expect"
import { FakeTime } from "@std/testing/time"
import type { WorkstationCpu } from "@domain/engine"
import { type Desktop, quotaCpus, type SliceCpu } from "@server/engine-runs/slice-cpu.ts"
import type { WorkstationCpuStatus } from "./workstation-cpu.ts"
import {
  runWorkstationCpu,
  workstationCpuController,
  type WorkstationCpuDeps,
} from "./workstation-cpu-controller.ts"

const budgets = { selection: `automatic`, focus: 12.5, normal: 50, away: 100 } as const

/** A host and a store that keep what is written to them; a test changes the fields between steps. */
function world(start: Partial<ReturnType<typeof state>> = {}) {
  const now = { ...state(), ...start }
  const sets: number[] = []
  const records: number[] = []
  const reports: WorkstationCpuStatus[] = []
  const logs: string[] = []
  const host: SliceCpu = {
    onlineCpus: () => Promise.resolve(now.online),
    desktops: () => Promise.resolve(now.desktops),
    quota: () => {
      if (now.unreadable) return Promise.resolve({ configured: null, live: null })
      const read = now.quota === null ? `none` as const : { cpus: now.quota, step: 1e-6 }
      return Promise.resolve(now.inactive ? { configured: read } : { configured: read, live: read })
    },
    setQuota: (cpus) => {
      sets.push(cpus)
      if (now.refused) return Promise.resolve({ success: false, error: now.refused })
      if (!now.ignored) now.quota = cpus
      return Promise.resolve({ success: true })
    },
  }
  const deps: WorkstationCpuDeps = {
    host,
    store: {
      read: () => {
        if (now.down) return Promise.reject(new Error(now.down))
        return Promise.resolve({
          settings: now.settings,
          lastPercent: now.last,
          configured: now.configured,
          paused: now.paused,
          generation: now.generation,
        })
      },
      record: (percent) => {
        records.push(percent)
        now.last = percent
        return Promise.resolve()
      },
      report: (status) => {
        reports.push(status)
        return Promise.resolve()
      },
    },
    now: () => new Date(),
    sleep: () => Promise.resolve(),
    log: (line) => logs.push(line),
  }
  return { now, sets, records, reports, logs, deps, step: workstationCpuController(deps) }
}

function state() {
  return {
    settings: budgets as WorkstationCpu,
    last: null as number | null,
    configured: true,
    paused: false,
    generation: 0,
    desktops: [`unlocked`] as Desktop[] | null,
    online: 8 as number | null,
    quota: null as number | null,
    inactive: false,
    unreadable: false,
    refused: ``,
    ignored: false,
    down: ``,
  }
}

Deno.test(`an unconfigured instance keeps its capacity: nothing is set or recorded`, async () => {
  for (const paused of [false, true]) {
    for (const selection of [`automatic`, `focus`] as const) {
      for (const desktops of [null, [], [`locked`] as Desktop[]]) {
        const it = world({
          configured: false,
          paused,
          settings: { ...budgets, selection },
          desktops,
          quota: 3,
        })
        expect(await it.step()).toEqual({
          mode: null,
          reason: `unconfigured`,
          onlineCpus: 8,
          targetPercent: null,
          actualCpus: 3,
          error: null,
          observedGeneration: 0,
        })
        expect([it.sets, it.records, it.now.quota]).toEqual([[], [], 3])
      }
    }
  }
})

Deno.test(`a manual selection applies its budget whatever the desktops do`, async () => {
  for (const selection of [`focus`, `normal`, `away`] as const) {
    for (const desktops of [null, [], [`locked`], [`unknown`], [`unlocked`]] as const) {
      const it = world({
        settings: { ...budgets, selection },
        desktops: desktops as Desktop[] | null,
        last: 30,
      })
      const percent = budgets[selection]
      expect(await it.step()).toMatchObject({
        mode: selection,
        reason: `manual`,
        targetPercent: percent,
        actualCpus: 8 * percent / 100,
        error: null,
      })
      expect(it.records).toEqual([percent])
    }
  }
})

Deno.test(`automatic follows the desktops: unlocked, all locked, logged out`, async () => {
  const cases: [Desktop[], string, string, number][] = [
    [[`unlocked`], `normal`, `unlocked`, 50],
    [[`locked`, `unlocked`], `normal`, `unlocked`, 50],
    [[`locked`, `locked`], `away`, `locked`, 100],
    [[], `away`, `logged-out`, 100],
  ]
  for (const [desktops, mode, reason, percent] of cases) {
    const it = world({ desktops, last: 30 })
    expect(await it.step()).toMatchObject({ mode, reason, targetPercent: percent })
    expect(it.records).toEqual([percent])
  }
})

Deno.test(`unreadable desktops never raise the budget above Normal or above the last one`, async () => {
  const cases: [number | null, number][] = [[null, 50], [25, 25], [80, 50]]
  for (const desktops of [null, [`locked`, `unknown`] as Desktop[]]) {
    for (const [last, percent] of cases) {
      const it = world({ desktops, last })
      expect(await it.step()).toMatchObject({ reason: `unreadable`, targetPercent: percent })
      expect(it.now.quota).toBe(8 * percent / 100)
    }
  }
})

Deno.test(`Pause keeps the last budget through edits, locks and unlocks, and stays paused`, async () => {
  const it = world({ paused: true, last: 25, quota: 2 })
  for (const desktops of [[`locked`], [`unlocked`], []] as Desktop[][]) {
    it.now.desktops = desktops
    it.now.settings = { ...budgets, selection: `away`, away: 75 }
    expect(await it.step()).toMatchObject({
      mode: null,
      reason: `paused`,
      targetPercent: 25,
      actualCpus: 2,
    })
  }
  expect([it.sets, it.now.paused]).toEqual([[], true])
})

Deno.test(`Pause with no applied budget leaves the quota as it is`, async () => {
  for (const quota of [null, 3]) {
    const it = world({ paused: true, quota })
    expect(await it.step()).toMatchObject({
      reason: `paused`,
      targetPercent: null,
      actualCpus: quota ?? 8,
      error: null,
    })
    expect([it.sets, it.records, it.now.quota]).toEqual([[], [], quota])
  }
})

Deno.test(`lock, unlock, logout and a manual choice each take effect on the next step`, async () => {
  const it = world()
  const step = async () => {
    const { reason, targetPercent } = await it.step()
    return [reason, targetPercent]
  }
  expect(await step()).toEqual([`unlocked`, 50])
  it.now.desktops = [`locked`]
  expect(await step()).toEqual([`locked`, 100])
  it.now.desktops = []
  expect(await step()).toEqual([`logged-out`, 100])
  it.now.desktops = null
  expect(await step()).toEqual([`unreadable`, 50])
  it.now.settings = { ...budgets, selection: `focus` }
  it.now.desktops = [`unlocked`]
  expect(await step()).toEqual([`manual`, 12.5])
  it.now.desktops = [`locked`]
  expect(await step()).toEqual([`manual`, 12.5])
  it.now.settings = budgets
  expect(await step()).toEqual([`locked`, 100])
})

Deno.test(`a capacity change recalculates from the percentage, keeping fractions of a CPU`, async () => {
  for (const [percent, cpus] of [[12.5, [1, 2, 1]], [50, [4, 8, 4]], [6.25, [0.5, 1, 0.5]]]) {
    const it = world({ settings: { ...budgets, normal: percent as number } })
    for (const [at, online] of [8, 16, 8].entries()) {
      it.now.online = online
      expect((await it.step()).actualCpus).toBe((cpus as number[])[at])
    }
  }
})

Deno.test(`a quota removed or replaced from outside is restored and said once`, async () => {
  const it = world()
  await it.step()
  for (const outside of [null, 12]) {
    it.now.quota = outside
    expect(await it.step()).toMatchObject({ actualCpus: 4, error: null })
    expect(it.now.quota).toBe(4)
  }
  await it.step()
  expect(it.sets).toEqual([4, 4, 4])
  expect(it.logs).toEqual(Array(2).fill(`the CPU quota was missing or changed: restored`))
})

Deno.test(`a matching quota is not set again but is still recorded`, async () => {
  const it = world({ quota: quotaCpus(4) })
  await it.step()
  expect([it.sets, it.records]).toEqual([[], [50]])
})

Deno.test(`a refused set records nothing and is retried`, async () => {
  const it = world({ refused: `no bus`, quota: 6 })
  expect(await it.step()).toMatchObject({ error: `no bus`, actualCpus: 6, targetPercent: 50 })
  expect(it.records).toEqual([])
  it.now.refused = ``
  expect(await it.step()).toMatchObject({ error: null, actualCpus: 4 })
  expect([it.records, it.logs]).toEqual([[50], []])
})

Deno.test(`a set that does not read back is a failure and records nothing`, async () => {
  const it = world({ ignored: true, quota: 6 })
  expect(await it.step()).toMatchObject({
    error: `the CPU quota did not read back as set`,
    actualCpus: 6,
  })
  expect(it.records).toEqual([])
})

Deno.test(`an unreadable quota is reported unknown and records nothing`, async () => {
  const it = world({ unreadable: true })
  expect(await it.step()).toMatchObject({
    error: `the CPU quota did not read back as set`,
    actualCpus: null,
  })
  expect(it.records).toEqual([])
})

Deno.test(`an unreadable capacity keeps the present quota`, async () => {
  const it = world({ online: null, quota: 6 })
  expect(await it.step()).toMatchObject({
    error: `the online CPU count could not be read`,
    actualCpus: 6,
    targetPercent: null,
  })
  expect([it.sets, it.records, it.now.quota]).toEqual([[], [], 6])
})

Deno.test(`an inactive slice is checked by its configured quota alone`, async () => {
  const it = world({ inactive: true })
  expect(await it.step()).toMatchObject({ actualCpus: 4, error: null })
  expect(it.records).toEqual([50])
})

Deno.test(`a quota above the capacity reads as the whole host`, async () => {
  const it = world({ configured: false, quota: 20 })
  expect((await it.step()).actualCpus).toBe(8)
})

/** Runs the loop for `steps` waits, calling `between` in each, then stops it. */
async function loop(
  it: ReturnType<typeof world>,
  steps: number,
  between: (at: number) => void = () => {},
) {
  const stop = new AbortController()
  let at = 0
  it.deps.sleep = (ms) => {
    expect(ms).toBe(5000)
    between(at)
    if (++at === steps) stop.abort()
    return Promise.resolve()
  }
  await runWorkstationCpu(it.deps, stop.signal)
}

Deno.test(`a failed database read is logged once and the loop goes on, the quota kept`, async () => {
  const it = world({ down: `connection refused`, quota: 6 })
  await loop(it, 3, (at) => {
    expect(it.now.quota).toBe(at < 2 ? 6 : 4)
    if (at === 1) it.now.down = ``
  })
  expect(it.logs).toEqual([`the CPU budget step failed: connection refused`])
  expect(it.reports).toHaveLength(1)
})

Deno.test(`a failure is logged when its message changes, not on every step`, async () => {
  const it = world({ refused: `no bus` })
  await loop(it, 5, (at) => {
    if (at === 1) it.now.refused = `still no bus`
    if (at === 2) it.now.refused = ``
    if (at === 3) {
      it.now.refused = `no bus`
      it.now.quota = null
    }
  })
  expect(it.logs).toEqual([`no bus`, `still no bus`, `no bus`])
})

Deno.test(`the loop never overlaps steps and discards a read on stop`, async () => {
  const it = world()
  const stop = new AbortController()
  let running = 0
  let most = 0
  let reads = 0
  const read = it.deps.store.read
  it.deps.store.read = async () => {
    most = Math.max(most, ++running)
    await new Promise((resolve) => setTimeout(resolve, 5))
    running--
    if (++reads === 3) stop.abort()
    return await read()
  }
  await runWorkstationCpu(it.deps, stop.signal)
  expect([most, reads, it.reports.length]).toEqual([1, 3, 2])
})

for (const operation of [`read`, `record`, `report`] as const) {
  Deno.test(`a stalled ${operation} times out once, queues nothing and resumes with fresh settings`, async () => {
    using time = new FakeTime()
    const it = world()
    const stop = new AbortController()
    const pending = Promise.withResolvers<void>()
    const store = it.deps.store
    const read = store.read
    const original = { ...store }
    let reads = 0
    let waits = 0
    store.read = () => {
      reads++
      const result = read()
      return operation === `read` ? pending.promise.then(() => result) : result
    }
    if (operation !== `read`) store[operation] = () => pending.promise
    it.deps.sleep = () => {
      waits++
      return new Promise((resolve) => setTimeout(resolve, 5000))
    }
    const running = runWorkstationCpu(it.deps, stop.signal)
    await time.runMicrotasks()
    for (let i = 0; i < 3; i++) {
      await time.tickAsync(5000)
      await time.runMicrotasks()
    }
    expect(it.logs).toEqual([`the CPU budget step failed: store.${operation} timed out`])
    expect(waits).toBe(3)
    expect(reads).toBe(1)
    it.now.settings = { ...budgets, selection: `away` }
    Object.assign(store, original)
    pending.resolve()
    await time.runMicrotasks()
    expect(it.sets).toEqual(operation === `read` ? [] : [4])
    expect(it.reports).toEqual([])
    await time.tickAsync(5000)
    await time.runMicrotasks()
    expect(it.reports.map((report) => report.targetPercent)).toEqual([100])
    stop.abort()
    await time.tickAsync(5000)
    await running
  })

  Deno.test(`stop exits during a pending ${operation} without waiting for its deadline`, async () => {
    using time = new FakeTime()
    const it = world()
    const stop = new AbortController()
    let started = false
    it.deps.store[operation] = () => {
      started = true
      return new Promise<never>(() => {})
    }
    let done = false
    const running = runWorkstationCpu(it.deps, stop.signal).then(() => done = true)
    await time.runMicrotasks()
    expect(started).toBe(true)
    stop.abort()
    await time.runMicrotasks()
    expect(done).toBe(true)
    await running
    expect(it.logs).toEqual([])
  })

  Deno.test(`a rejected ${operation} logs once and retries until success`, async () => {
    const it = world()
    const original = { ...it.deps.store }
    it.deps.store[operation] = () => Promise.reject<never>(new Error(`offline`))
    await loop(it, 3, (at) => {
      if (at === 1) Object.assign(it.deps.store, original)
    })
    expect(it.logs).toEqual([`the CPU budget step failed: offline`])
    expect(it.reports).toHaveLength(1)
  })
}

for (const live of [2, null, undefined] as const) {
  Deno.test(`a matching configured quota is restored only for readable drift (live ${live})`, async () => {
    const it = world({ quota: 4 })
    const quota = it.deps.host.quota
    it.deps.host.quota = () =>
      it.sets.length ? quota() : Promise.resolve({
        configured: { cpus: 4, step: 1e-6 },
        live: live === 2 ? { cpus: live, step: 1e-6 } : live,
      })
    const status = await it.step()
    expect(it.sets).toEqual(live === 2 ? [4] : [])
    expect(it.records).toEqual(live === null ? [] : [50])
    expect(status.actualCpus).toBe(live === null ? null : 4)
  })
}

Deno.test(`a check started before a newer save or retry reports the older observedGeneration`, async () => {
  const it = world({ generation: 3 })
  const gate = Promise.withResolvers<number | null>()
  it.deps.host.onlineCpus = () => gate.promise
  const running = it.step()
  await Promise.resolve()
  it.now.generation = 4
  gate.resolve(8)
  const status = await running
  expect(status.observedGeneration).toBe(3)
  expect(it.reports.map((report) => report.observedGeneration)).toEqual([3])
})
