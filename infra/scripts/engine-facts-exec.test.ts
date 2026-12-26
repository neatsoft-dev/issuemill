/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { delay } from "@std/async/delay"
import { factExec } from "./engine-facts.ts"

/** How long a busy machine gets to start a script, or to reap a killed process. */
const PATIENCE_MS = 30_000

/** Longer than every wait together, so only a signal ends the sleep while the test watches it. */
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

Deno.test(`an aborted fact command's pipe inside bash -c leaves no sleep running`, async () => {
  const pidFile = await Deno.makeTempFile({ dir: `/tmp` })
  const controller = new AbortController()
  // `exec` keeps the subshell's pid for the sleep.
  const running = factExec(
    [`bash`, `-c`, `{ echo $BASHPID >'${pidFile}'; exec sleep ${SLEEP_S}; } | cat`],
    { signal: controller.signal },
  )
  let pid: number | undefined
  try {
    pid = await readyPid(pidFile, running)
    controller.abort()
    expect(await alive(pid)).toBe(false)
    expect((await running).success).toBe(false)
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
})

Deno.test(`a clean fact command gets no variable outside the allowlist`, async () => {
  Deno.env.set(`DB_PASS`, `made-up`)
  try {
    const signal = AbortSignal.timeout(PATIENCE_MS)
    const names = async (clean?: true) =>
      (await factExec([`/usr/bin/env`], { signal, clean })).stdout.split(`\n`)
        .map((line) => line.split(`=`)[0])
    expect(await names()).toContain(`DB_PASS`)
    const clean = await names(true)
    expect(clean).toContain(`PATH`)
    expect(clean).not.toContain(`DB_PASS`)
  } finally {
    Deno.env.delete(`DB_PASS`)
  }
})
