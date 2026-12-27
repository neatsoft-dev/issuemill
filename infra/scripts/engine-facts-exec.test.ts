/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { delay } from "@std/async/delay"
import { factExec, retryStore } from "./engine-facts.ts"

Deno.test(`facts retries take one private snapshot once and never follow links`, async () => {
  const home = await Deno.makeTempDir({ dir: `/tmp` })
  try {
    const store = retryStore(home, 7)
    await store.write(`proof`)
    const files = await Array.fromAsync(Deno.readDir(home))
    expect(files).toHaveLength(1)
    const path = `${home}/${files[0].name}`
    expect((await Deno.stat(path)).mode! & 0o777).toBe(0o600)
    const reads = await Promise.all([store.take(), retryStore(home, 7).take()])
    expect(reads.sort()).toEqual([null, `proof`])
    const target = `${home}/target`
    await Deno.writeTextFile(target, `other`, { mode: 0o600 })
    const link = () => new Deno.Command(`ln`, { args: [`-s`, target, path] }).output()
    expect((await link()).success).toBe(true)
    expect(await store.take()).toBeNull()
    expect((await link()).success).toBe(true)
    await store.write(`next`)
    expect(await Deno.readTextFile(target)).toBe(`other`)
    expect(await store.take()).toBe(`next`)
    await store.write(`x`.repeat(256 * 1024 + 1))
    expect(await store.take()).toBeNull()
    await store.write(`too old`)
    await Deno.utime(path, 0, 0)
    expect(await store.take()).toBeNull()
    await Deno.writeTextFile(path, `"public"`, { mode: 0o644 })
    await Deno.chmod(path, 0o644)
    expect(await store.take()).toBeNull()
    await Deno.writeTextFile(path, `x`.repeat(256 * 1024), { mode: 0o600 })
    expect((await store.take())?.length).toBe(256 * 1024)
    await Deno.writeTextFile(path, `x`.repeat(256 * 1024 + 1), { mode: 0o600 })
    expect(await store.take()).toBeNull()
    await Deno.writeTextFile(target, `untrusted`)
    const hardLink = await new Deno.Command(`ln`, { args: [target, path] }).output()
    expect(hardLink.success).toBe(true)
    expect(await store.take()).toBeNull()
    expect(await Deno.readTextFile(target)).toBe(`untrusted`)
    const disabled = retryStore(undefined, 7)
    await disabled.write(`ignored`)
    expect(await disabled.take()).toBeNull()
  } finally {
    await Deno.remove(home, { recursive: true })
  }
})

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

for (const mode of [`quick pipe`, `direct abort`, `slot abort`, `slot timeout`]) {
  Deno.test(`${mode} leaves no sleep running`, async () => {
    const pidFile = await Deno.makeTempFile({ dir: `/tmp` })
    const controller = new AbortController()
    // `exec` keeps the subshell's pid for the sleep.
    const pipe = `{ echo $BASHPID >'${pidFile}'; exec sleep ${SLEEP_S}; } | cat`
    const slow = mode !== `quick pipe`
    // The integration runner inserts another timeout, which starts a separate process group.
    const argv = slow
      ? [`bash`, `-c`, `timeout 120 bash -c "$1"; exit $?`, `runner`, pipe]
      : [`bash`, `-c`, pipe]
    const options = {
      signal: controller.signal,
      slow,
      slot: mode.startsWith(`slot`)
        ? { seconds: mode === `slot timeout` ? 1 : 60, prefix: [`env`] }
        : undefined,
    }
    const running = factExec(argv, options)
    let pid: number | undefined
    try {
      pid = await readyPid(pidFile, running)
      if (mode !== `slot timeout`) controller.abort()
      expect(await alive(pid)).toBe(false)
      expect((await running).success).toBe(false)
      if (mode === `slot timeout`) expect((await running).code).toBe(137)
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
}

Deno.test(`the limiter receives the whole execution budget and timeout kills the pipe`, async () => {
  const dir = await Deno.makeTempDir({ dir: `/tmp` })
  const pidFile = `${dir}/pid`
  const script = `${dir}/heavy.sh`
  try {
    await Deno.writeTextFile(script, 'sleep 1\nprintf "%s\\n" "$@" > args\nexec "$@"')
    const options = {
      cwd: dir,
      clean: true as const,
      signal: AbortSignal.timeout(PATIENCE_MS),
      slot: { seconds: 1, prefix: [`bash`, script] },
    }
    const argv = [`bash`, `-c`, `{ echo $BASHPID >pid; exec sleep ${SLEEP_S}; } | cat`]
    const out = await factExec(argv, options)
    expect((await Deno.readTextFile(`${dir}/args`)).trimEnd().split(`\n`)).toEqual([
      `timeout`,
      `-s`,
      `KILL`,
      `1`,
      ...argv,
    ])
    expect(out.code).toBe(137)
    expect(await alive(Number(await Deno.readTextFile(pidFile)))).toBe(false)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`slow facts preserve arguments, output, ordinary failures and signals`, async () => {
  const options = { signal: AbortSignal.timeout(PATIENCE_MS), slow: true }
  const value = `$(echo unsafe) ' " *`
  const out = await factExec(
    [`bash`, `-c`, `echo "$1"; echo err >&2; exit 2`, `test`, value],
    options,
  )
  expect(out.stdout.trimEnd()).toBe(value)
  expect(out.stderr.trimEnd()).toBe(`err`)
  expect(out.code).toBe(2)
  expect((await factExec([`bash`, `-c`, `kill -TERM $$`], options)).code).toBe(143)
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
