import { expect } from "@std/expect"
import { delay } from "@std/async/delay"
import { type CommandSpawner, runCommand } from "@spy4x/platform/server/run-command"
import { groupSpawner, groupSpawnerWith, KILL_GRACE_MS } from "./process-group.ts"

/**
 * Real processes, each the leader of a new group. Each aborted script prints the pid of a `sleep`
 * (`exec` keeps the subshell's pid), and each test kills that pid if it is still there. A
 * recording spawner lists the signals sent to the group, to show none comes after it is gone.
 */

/** Whether `pid` still exists; waits up to a second for a killed one to be reaped. */
async function alive(pid: number): Promise<boolean> {
  for (let i = 0; i < 20; i++) {
    try {
      Deno.kill(pid, `SIGCONT`)
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return false
      throw error
    }
    await delay(50)
  }
  return true
}

/** A spawner that signals for real and records each signal it sends, in order. */
function recording() {
  const signals: Deno.Signal[] = []
  const spawn = groupSpawnerWith((pid, signal) => {
    signals.push(signal)
    Deno.kill(pid, signal)
  })
  return { signals, spawn }
}

/** Runs `script`, which prints the pid of a `sleep` to kill afterwards, aborted after `timeoutMs`. */
async function runScript(
  script: string,
  timeoutMs: number,
  spawn: CommandSpawner = groupSpawner,
) {
  const started = Date.now()
  const out = await runCommand([`bash`, `-c`, script], {
    signal: AbortSignal.timeout(timeoutMs),
    spawn,
  })
  const ms = Date.now() - started
  const pid = Number(out.stdout.trim())
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`no sleep pid in ${out.stdout}`)
  try {
    return { out, ms, left: await alive(pid) }
  } finally {
    try {
      Deno.kill(pid, `SIGKILL`)
    } catch {
      // Gone, as it should be.
    }
  }
}

/** `prefix`, then a `sleep <seconds>` that prints its pid, piped into `cat`. */
const pipe = (prefix: string, seconds: number) =>
  `${prefix}{ echo $BASHPID; exec sleep ${seconds}; } | cat`

Deno.test(`a timed-out bash pipe returns at once and leaves its sleep not running`, async () => {
  const { out, ms, left } = await runScript(pipe(``, 6), 1_000)
  expect(out.signal).toBe(`SIGTERM`)
  expect(ms).toBeLessThan(2_500)
  expect(left).toBe(false)
})

Deno.test(`a group that ignores SIGTERM gets SIGKILL after the grace period`, async () => {
  const { signals, spawn } = recording()
  const { out, ms, left } = await runScript(pipe(`trap '' TERM; `, 30), 200, spawn)
  expect(out.signal).toBe(`SIGKILL`)
  expect(ms).toBeLessThan(KILL_GRACE_MS + 3_000)
  expect(left).toBe(false)
  expect(signals).toEqual([`SIGTERM`, `SIGKILL`])
})

Deno.test(`a command that ends on its own reports its exit code and output`, async () => {
  const out = await runCommand([`bash`, `-c`, `echo hi; exit 3`], { spawn: groupSpawner })
  expect(out).toEqual({ success: false, code: 3, stdout: `hi\n`, stderr: `` })
})

Deno.test(`a command that ends on its own is never signalled`, async () => {
  const { signals, spawn } = recording()
  const out = await runCommand([`bash`, `-c`, `exit 0`], {
    signal: AbortSignal.timeout(10_000),
    spawn,
  })
  expect(out.success).toBe(true)
  expect(signals).toEqual([])
})

Deno.test(`a group that exits on SIGTERM gets no signal after its leader has exited`, async () => {
  const { signals, spawn } = recording()
  // `exec` makes the sleep the group's leader and its only member.
  const { out, left } = await runScript(`echo $BASHPID; exec sleep 30`, 200, spawn)
  expect(out.signal).toBe(`SIGTERM`)
  expect(left).toBe(false)
  // Past the grace period too: a leftover timer would send `SIGKILL` to a reaped group.
  await delay(KILL_GRACE_MS + 500)
  expect(signals).toEqual([`SIGTERM`])
})

Deno.test(`a member that ignores SIGTERM and holds the pipes after its leader died gets SIGKILL`, async () => {
  const { signals, spawn } = recording()
  const { out, ms, left } = await runScript(
    `{ trap '' TERM; echo $BASHPID; exec sleep 30; } & exec sleep 30`,
    200,
    spawn,
  )
  expect(out.signal).toBe(`SIGTERM`)
  expect(ms).toBeGreaterThanOrEqual(KILL_GRACE_MS)
  expect(ms).toBeLessThan(KILL_GRACE_MS + 3_000)
  expect(left).toBe(false)
  expect(signals).toEqual([`SIGTERM`, `SIGKILL`])
})

Deno.test(`an abort after the command has ended sends no signal`, async () => {
  const { signals, spawn } = recording()
  const controller = new AbortController()
  const out = await runCommand([`bash`, `-c`, `exit 0`], { signal: controller.signal, spawn })
  controller.abort()
  expect(out.success).toBe(true)
  expect(signals).toEqual([])
})

Deno.test(`a spawner given an env runs the child with only that env, none of the parent's`, async () => {
  const out = await runCommand([`/usr/bin/env`], {
    spawn: groupSpawnerWith(Deno.kill, { KEPT_BY_TEST: `yes` }),
  })
  const lines = out.stdout.split(`\n`)
  expect(lines).toContain(`KEPT_BY_TEST=yes`)
  // The test's own process has a PATH (it found `bash`); the child must not inherit it.
  expect(lines.some((line) => line.startsWith(`PATH=`))).toBe(false)
})
