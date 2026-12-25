import { expect } from "@std/expect"
import { deadline } from "@std/async/deadline"
import { delay } from "@std/async/delay"
import { type CommandSpawner, runCommand } from "@spy4x/platform/server/run-command"
import { groupSpawner, groupSpawnerWith, KILL_GRACE_MS } from "./process-group.ts"

/**
 * Real processes, each the leader of a new group. Each aborted script writes the pid of a `sleep`
 * (`exec` keeps the subshell's pid) to a file once it is ready, the test aborts only then, and
 * kills that pid if it is still there. A recording spawner lists the signals sent to the group:
 * their order shows what ended it, and that none comes after it is gone.
 */

/** How long a busy machine gets to start a script, to end it, or to reap a killed process. */
const PATIENCE_MS = 30_000

/** Longer than every wait together, so only a signal ends a sleep while a test watches it. */
const SLEEP_S = 120

/** Whether `pid` still exists; waits up to {@link PATIENCE_MS} for a killed one to be reaped. */
async function alive(pid: number): Promise<boolean> {
  for (const deadline = Date.now() + PATIENCE_MS; Date.now() < deadline;) {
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

/** The pid the script writes to `file` as one line, waited for while `running` has not ended. */
async function readyPid(file: string, running: Promise<unknown>): Promise<number> {
  for (const deadline = Date.now() + PATIENCE_MS; Date.now() < deadline;) {
    const line = await Deno.readTextFile(file)
    if (/^[1-9]\d*\n$/.test(line)) return Number(line)
    const ended = await Promise.race([running, delay(20)])
    if (ended) throw new Error(`the command ended with no sleep pid: ${JSON.stringify(ended)}`)
  }
  throw new Error(`the script wrote no sleep pid within ${PATIENCE_MS} ms`)
}

/**
 * Runs the script `scriptFor` builds around the file its `sleep`'s pid goes to, and aborts it once
 * that pid is there. Fails when the command outlives the abort by {@link PATIENCE_MS}. `ms` is
 * from the abort to the output.
 */
async function runScript(
  scriptFor: (pidFile: string) => string,
  spawn: CommandSpawner = groupSpawner,
) {
  const pidFile = await Deno.makeTempFile({ dir: `/tmp` })
  const controller = new AbortController()
  const running = runCommand([`bash`, `-c`, scriptFor(pidFile)], {
    signal: controller.signal,
    spawn,
  })
  let pid: number | undefined
  try {
    pid = await readyPid(pidFile, running)
    const started = performance.now()
    controller.abort()
    const out = await deadline(running, PATIENCE_MS).catch((cause) => {
      throw new Error(`the command did not end within ${PATIENCE_MS} ms of its abort`, { cause })
    })
    const ms = performance.now() - started
    return { out, ms, left: await alive(pid) }
  } finally {
    // A failed wait leaves the command running: end it before the test ends.
    controller.abort()
    if (pid) {
      try {
        Deno.kill(pid, `SIGKILL`)
      } catch {
        // Gone, as it should be.
      }
    }
    await running.catch(() => {})
    await Deno.remove(pidFile)
  }
}

/** `prefix`, then a `sleep` that writes its pid to `pidFile`, piped into `cat`. */
const pipe = (prefix: string) => (pidFile: string) =>
  `${prefix}{ echo $BASHPID >'${pidFile}'; exec sleep ${SLEEP_S}; } | cat`

Deno.test(`an aborted bash pipe ends before the grace period, with its sleep not running`, async () => {
  const { signals, spawn } = recording()
  const { out, left } = await runScript(pipe(``), spawn)
  expect(out.signal).toBe(`SIGTERM`)
  expect(left).toBe(false)
  expect(signals).toEqual([`SIGTERM`])
})

Deno.test(`a group that ignores SIGTERM gets SIGKILL after the grace period`, async () => {
  const { signals, spawn } = recording()
  const { out, left } = await runScript(pipe(`trap '' TERM; `), spawn)
  expect(out.signal).toBe(`SIGKILL`)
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
  const { out, left } = await runScript(
    (pidFile) => `echo $BASHPID >'${pidFile}'; exec sleep ${SLEEP_S}`,
    spawn,
  )
  expect(out.signal).toBe(`SIGTERM`)
  expect(left).toBe(false)
  // Past the grace period too: a leftover timer would send `SIGKILL` to a reaped group.
  await delay(KILL_GRACE_MS + 500)
  expect(signals).toEqual([`SIGTERM`])
})

Deno.test(`a member that ignores SIGTERM and holds the pipes after its leader died gets SIGKILL`, async () => {
  const { signals, spawn } = recording()
  const { out, ms, left } = await runScript(
    (pidFile) =>
      `{ trap '' TERM; echo $BASHPID >'${pidFile}'; exec sleep ${SLEEP_S}; } & exec sleep ${SLEEP_S}`,
    spawn,
  )
  expect(out.signal).toBe(`SIGTERM`)
  expect(ms).toBeGreaterThanOrEqual(KILL_GRACE_MS)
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
