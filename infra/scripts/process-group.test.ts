/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { delay } from "@std/async/delay"
import { runCommand } from "@spy4x/platform/server/run-command"
import { groupSpawner, KILL_GRACE_MS } from "./process-group.ts"

/**
 * Real processes, each the leader of a new group. Each script prints the pid of the `sleep` at the start of its
 * pipe (`exec` keeps the subshell's pid), and each test kills that pid if it is still there.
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

/** Runs `prefix` then a piped `sleep <seconds>` under bash, aborted after `timeoutMs`. */
async function runPipe(prefix: string, seconds: number, timeoutMs: number) {
  const started = Date.now()
  const out = await runCommand(
    [`bash`, `-c`, `${prefix}{ echo $BASHPID; exec sleep ${seconds}; } | cat`],
    { signal: AbortSignal.timeout(timeoutMs), spawn: groupSpawner },
  )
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

Deno.test(`a timed-out bash pipe returns at once and leaves its sleep not running`, async () => {
  const { out, ms, left } = await runPipe(``, 6, 1_000)
  expect(out.signal).toBe(`SIGTERM`)
  expect(ms).toBeLessThan(2_500)
  expect(left).toBe(false)
})

Deno.test(`a group that ignores SIGTERM gets SIGKILL after the grace period`, async () => {
  const { out, ms, left } = await runPipe(`trap '' TERM; `, 30, 200)
  expect(out.signal).toBe(`SIGKILL`)
  expect(ms).toBeLessThan(KILL_GRACE_MS + 3_000)
  expect(left).toBe(false)
})

Deno.test(`a command that ends on its own reports its exit code and output`, async () => {
  const out = await runCommand([`bash`, `-c`, `echo hi; exit 3`], { spawn: groupSpawner })
  expect(out).toEqual({ success: false, code: 3, stdout: `hi\n`, stderr: `` })
})
