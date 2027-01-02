/**
 * `deno task test:engine-systemd cpu`: the real controller step on this host's systemd user
 * manager, against a scratch slice (docs/engine-runs.md, "Shared CPU budget"). The command spawner
 * renames the runs slice in every command and back in every answer, so production code names one
 * unit only and this proof never touches it; the spawner also answers the online CPU list, so the
 * host has two sizes. Two units stand for two groups' runs and burn CPU in the slice. Both units,
 * the slice and its settings are removed at the end, on a signal too.
 *
 * @module
 */
import { expect } from "@std/expect"
import type { CommandSpawner } from "@spy4x/platform/server/run-command"
import { runCommand } from "@spy4x/platform/server/run-command"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type { WorkstationCpu } from "@domain/engine"
import { RUNS_SLICE, sliceCpu } from "@server/engine-runs/slice-cpu.ts"
import {
  workstationCpuController,
  type WorkstationCpuDeps,
} from "@server/engine-settings/workstation-cpu-controller.ts"

const STEM = `issuemill_cpuproof_${uuidV7().replaceAll(`-`, ``)}`
const SLICE = `${STEM}.slice`
const UNITS = [`a`, `b`].map((group) => `${STEM}_${group}.service`)
/** Each burner ends by itself after this long, whatever happens to the proof. */
const BURN_SEC = 50

async function systemctl(...args: string[]): Promise<string> {
  const done = await runCommand([`systemctl`, `--user`, ...args])
  if (!done.success) throw new Error(`systemctl ${args.join(` `)}: ${done.stderr}`)
  return done.stdout.trim()
}

const property = (unit: string, name: string) => systemctl(`show`, unit, `-p`, name, `--value`)

async function cleanUp(): Promise<void> {
  for (const args of [[`stop`, ...UNITS, SLICE], [`revert`, SLICE], [`reset-failed`, ...UNITS]]) {
    await runCommand([`systemctl`, `--user`, ...args])
  }
}

let online = 4
const scratch: CommandSpawner = (command, options) => ({
  async output() {
    const encode = (text: string) => new TextEncoder().encode(text)
    if (options.args[0] === `/sys/devices/system/cpu/online`) {
      return {
        success: true,
        code: 0,
        stdout: encode(`0-${online - 1}\n`),
        stderr: encode(``),
        signal: null,
      }
    }
    const args = options.args.map((arg) => arg.replaceAll(RUNS_SLICE, SLICE))
    if ([command, ...args].some((word) => word.includes(RUNS_SLICE))) {
      throw new Error(`the proof would touch the live slice`)
    }
    const done = await new Deno.Command(command, { args, signal: options.signal }).output()
    const stdout = new TextDecoder().decode(done.stdout).replaceAll(SLICE, RUNS_SLICE)
    return { ...done, stdout: encode(stdout) }
  },
})

let settings: WorkstationCpu = {
  selection: `normal`,
  focus: 12.34,
  normal: 50,
  away: 100,
}
let lastPercent: number | null = null
const deps: WorkstationCpuDeps = {
  host: sliceCpu(scratch),
  store: {
    read: () =>
      Promise.resolve({ settings, lastPercent, configured: true, paused: false, generation: 1 }),
    record: (percent) => Promise.resolve(void (lastPercent = percent)),
    report: () => Promise.resolve(),
  },
  now: () => new Date(),
  sleep: () => Promise.resolve(),
  log: (line) => console.log(`  log: ${line}`),
}
const step = workstationCpuController(deps)

/** The slice's cgroup file `name`. */
async function cgroup(name: string): Promise<string> {
  const group = await property(SLICE, `ControlGroup`)
  // Through `cat`: Deno grants a read under /sys only with every permission.
  const done = await runCommand([`/usr/bin/cat`, `/sys/fs/cgroup${group}/${name}`])
  if (!done.success) throw new Error(done.stderr)
  return done.stdout.trim()
}

const usageUsec = async () => Number(/usage_usec (\d+)/.exec(await cgroup(`cpu.stat`))![1])

/** Runs a step and checks the kernel's limit and the CPU the slice then uses. */
async function prove(title: string, cpus: number): Promise<void> {
  interrupt.signal.throwIfAborted()
  const status = await step()
  expect(status.error).toBeNull()
  const [quota, period] = (await cgroup(`cpu.max`)).split(` `).map(Number)
  expect(Math.abs(quota - cpus * period)).toBeLessThanOrEqual(1)
  const [from, start] = [await usageUsec(), performance.now()]
  await new Promise((resolve) => setTimeout(resolve, 3000))
  const used = (await usageUsec() - from) / ((performance.now() - start) * 1000)
  expect(used).toBeLessThanOrEqual(cpus * 1.15)
  console.log(
    `${title}: ${status.targetPercent}% of ${status.onlineCpus} = ${cpus} CPUs, ` +
      `cpu.max ${quota} ${period}, used ${used.toFixed(2)} CPUs`,
  )
}

// A hyphen makes systemd create shared parent slices that can outlive the proof.
expect(SLICE).not.toContain(`-`)
// Let in-flight commands finish before finally stops the units they create.
const interrupt = new AbortController()
for (const signal of [`SIGINT`, `SIGTERM`] as const) {
  Deno.addSignalListener(signal, () => interrupt.abort())
}
try {
  for (const unit of UNITS) {
    const started = await runCommand([
      `systemd-run`,
      `--user`,
      `--quiet`,
      `--collect`,
      `--unit=${unit}`,
      `--slice=${SLICE}`,
      `-p`,
      `RuntimeMaxSec=${BURN_SEC}`,
      `sh`,
      `-c`,
      `for i in 1 2 3 4; do yes > /dev/null & done; wait`,
    ])
    if (!started.success) throw new Error(started.stderr)
    interrupt.signal.throwIfAborted()
  }
  await systemctl(`set-property`, SLICE, `CPUWeight=50`)
  const pids = () => Promise.all(UNITS.map((unit) => property(unit, `MainPID`)))
  const before = await pids()
  console.log(`scratch slice ${SLICE}, MainPIDs ${before.join(` `)}`)

  await prove(`host of 4`, 2)
  online = 8
  await prove(`host of 8`, 4)
  settings = { ...settings, selection: `focus` }
  await prove(`fraction`, 0.9872)

  await systemctl(`set-property`, SLICE, `CPUQuota=`)
  expect(await cgroup(`cpu.max`)).toMatch(/^max /)
  await prove(`restored after an outside removal`, 0.9872)

  expect(await pids()).toEqual(before)
  expect(before.every((pid) => Number(pid) > 0)).toBe(true)
  expect(await property(SLICE, `CPUWeight`)).toBe(`50`)
  console.log(`same MainPIDs ${(await pids()).join(` `)}, CPUWeight 50 unchanged`)
  interrupt.signal.throwIfAborted()
  console.log(`PASS`)
} finally {
  await cleanUp()
}
