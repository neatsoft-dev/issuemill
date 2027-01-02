/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { delay } from "@std/async/delay"
import { factExec, outputStore, retryStore } from "./engine-facts.ts"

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

Deno.test(`#2597 only clean integration facts provision isolated services, once per call`, async () => {
  const cwd = await Deno.makeTempDir({ dir: `/tmp` })
  const path = Deno.env.get(`PATH`)!
  const password = Deno.env.get(`DB_PASS`)
  try {
    const task = [`deno`, `task`, `test:integration`]
    const args = [`file.ts`, `--filter`, `two words`, `file.ts`]
    const signal = AbortSignal.timeout(PATIENCE_MS)
    const options = { signal, cwd, slow: true, clean: true as const }
    const slot = { seconds: 10, prefix: [`env`] }
    const writeTasks = (throwaway?: string) =>
      Deno.writeTextFile(
        `${cwd}/deno.json`,
        JSON.stringify({
          tasks: {
            "test:integration": `echo ordinary`,
            "test:integration:other": `echo other`,
            "test:integration:throwaway": throwaway,
          },
        }),
      )
    await writeTasks(`bash isolated.sh`)
    await Deno.writeTextFile(
      `${cwd}/isolated.sh`,
      'echo "ready $FACT_INTEGRATION_ID" >&2\necho "$FACT_INTEGRATION_ID"\n' +
        'echo "${SUITE_IN_SLOT:-no} ${DB_PASS:-clean}"\nprintf "%s\\n" "$@"\nexit 2',
    )
    Deno.env.set(`DB_PASS`, `made-up`)
    const [direct, wrapped, empty] = await Promise.all([
      factExec([...task, ...args], options),
      factExec([...task, ...args], { ...options, slot }),
      factExec(task, { ...options, slot }),
    ])
    expect(direct.stdout.trim().split(`\n`).slice(1)).toEqual([`no clean`, ...args])
    expect(wrapped.stdout.trim().split(`\n`).slice(1)).toEqual([`1 clean`, ...args])
    expect(empty.stdout.trim().split(`\n`).slice(1)).toEqual([`1 clean`])
    expect(new Set([direct, wrapped, empty].map((out) => out.stdout.split(`\n`)[0])).size)
      .toBe(3)
    expect(direct.code).toBe(2)
    expect((await factExec(task, { signal, cwd })).stdout.trim()).toBe(`ordinary`)
    expect((await factExec([`bash`, `-c`, task.join(` `)], options)).stdout.trim()).toBe(`ordinary`)
    expect((await factExec([`deno`, `task`, `test:integration:other`], options)).stdout.trim())
      .toBe(`other`)
    for (const setup of [undefined, `false`]) {
      await writeTasks(setup)
      const out = await factExec(task, options)
      expect(out.stdout).not.toContain(`ordinary`)
      expect(out.success).toBe(false)
      expect(out.code).toBe(125)
      expect(out.stderr).toMatch(
        /engine:facts set exit 125: throwaway integration task exited \d+ without printing "ready [^"]+" on stderr\.\n$/,
      )
      if (setup === `false`) {
        expect(out.stderr).toMatch(
          /test:integration:throwaway.*false\nengine:facts set exit 125: throwaway integration task exited 1 without printing "ready [^"]+" on stderr\.\n$/,
        )
      }
    }
    await writeTasks(`bash no-ready-fail.sh`)
    await Deno.writeTextFile(`${cwd}/no-ready-fail.sh`, `printf 'boom' >&2\nexit 2`)
    const failed = await factExec(task, options)
    expect(failed.success).toBe(false)
    expect(failed.code).toBe(125)
    expect(failed.stderr).toMatch(
      /\nboom\nengine:facts set exit 125: throwaway integration task exited 2 without printing "ready [^"]+" on stderr\.\n$/,
    )
    await writeTasks(`bash wait.sh`)
    await Deno.writeTextFile(`${cwd}/pid`, ``)
    await Deno.writeTextFile(
      `${cwd}/wait.sh`,
      'echo "$FACT_INTEGRATION_ID" > id\necho $$ > pid\nexec sleep 120',
    )
    await Deno.writeTextFile(`${cwd}/docker`, '#!/bin/sh\necho "$@" > "$0.log"', { mode: 0o755 })
    Deno.env.set(`PATH`, `${cwd}:${path}`)
    const controller = new AbortController()
    const running = factExec(task, { ...options, signal: controller.signal })
    try {
      await readyPid(`${cwd}/pid`, running)
    } finally {
      controller.abort()
      await running
    }
    const id = (await Deno.readTextFile(`${cwd}/id`)).trim()
    expect((await Deno.readTextFile(`${cwd}/docker.log`)).trim())
      .toBe(`stop --time 2 seed-it-${id}-pg seed-it-${id}-kv`)
  } finally {
    Deno.env.set(`PATH`, path)
    if (password === undefined) Deno.env.delete(`DB_PASS`)
    else Deno.env.set(`DB_PASS`, password)
    await Deno.remove(cwd, { recursive: true })
  }
})

Deno.test(`passing integration facts keep exit 0 with or without the ready line`, async () => {
  const cwd = await Deno.makeTempDir({ dir: `/tmp` })
  try {
    const task = [`deno`, `task`, `test:integration`]
    const options = {
      signal: AbortSignal.timeout(PATIENCE_MS),
      cwd,
      slow: true,
      clean: true as const,
    }
    const writeTask = (throwaway: string) =>
      Deno.writeTextFile(
        `${cwd}/deno.json`,
        JSON.stringify({ tasks: { "test:integration:throwaway": throwaway } }),
      )

    await writeTask(`bash no-ready-pass.sh`)
    await Deno.writeTextFile(`${cwd}/no-ready-pass.sh`, `echo "ok | 2 passed"\necho "note" >&2`)
    const withoutReady = await factExec(task, options)
    expect(withoutReady.success).toBe(true)
    expect(withoutReady.code).toBe(0)
    expect(withoutReady.stdout).toBe(`ok | 2 passed\n`)
    expect(withoutReady.stderr).toMatch(/no-ready-pass\.sh\nnote\n$/)

    await writeTask(`bash ready-pass.sh`)
    await Deno.writeTextFile(
      `${cwd}/ready-pass.sh`,
      `echo "ready $FACT_INTEGRATION_ID" >&2\necho "ok | 3 passed"\necho "note" >&2`,
    )
    const withReady = await factExec(task, options)
    expect(withReady.success).toBe(true)
    expect(withReady.code).toBe(0)
    expect(withReady.stdout).toBe(`ok | 3 passed\n`)
    expect(withReady.stderr).toMatch(/ready-pass\.sh\nnote\n$/)
  } finally {
    await Deno.remove(cwd, { recursive: true })
  }
})

Deno.test(`clean bun run test:integration swaps to throwaway with id and slot flag`, async () => {
  const cwd = await Deno.makeTempDir({ dir: `/tmp` })
  const bin = `${cwd}/bin`
  const path = Deno.env.get(`PATH`)!
  try {
    await Deno.mkdir(bin)
    await Deno.writeTextFile(
      `${bin}/bun`,
      `#!/bin/sh
echo "bun:$*"
echo "id:$FACT_INTEGRATION_ID"
echo "slot:\${SUITE_IN_SLOT:-no}"
if [ -n "$READY_MSG" ]; then echo "ready $FACT_INTEGRATION_ID" >&2; fi
exit "\${EXIT_CODE:-0}"
`,
      { mode: 0o755 },
    )
    Deno.env.set(`PATH`, `${bin}:${path}`)
    const signal = AbortSignal.timeout(PATIENCE_MS)
    const options = { signal, cwd, slow: true, clean: true as const }
    const slot = { seconds: 10, prefix: [`env`] }
    const out = await factExec([`bun`, `run`, `test:integration`, `a.test.ts`], {
      ...options,
      slot,
    })
    expect(out.stdout).toContain(`bun:run test:integration:throwaway a.test.ts\n`)
    expect(out.stdout).toMatch(/id:[0-9a-f-]{36}\n/)
    expect(out.stdout).toContain(`slot:1\n`)

    // Non-clean leaves it alone
    const plain = await factExec([`bun`, `run`, `test:integration`], { signal, cwd })
    expect(plain.stdout).toContain(`bun:run test:integration\n`)

    // Other script name leaves it alone
    const other = await factExec([`bun`, `run`, `test:integration:other`], options)
    expect(other.stdout).toContain(`bun:run test:integration:other\n`)

    // Non-zero without ready line becomes exit 125
    await Deno.writeTextFile(
      `${bin}/bun`,
      `#!/bin/sh\necho "boom" >&2\nexit 2\n`,
      { mode: 0o755 },
    )
    const failed = await factExec([`bun`, `run`, `test:integration`], options)
    expect(failed.success).toBe(false)
    expect(failed.code).toBe(125)
    expect(failed.stderr).toMatch(
      /engine:facts set exit 125: throwaway integration task exited 2 without printing "ready [^"]+" on stderr\.\n$/,
    )
  } finally {
    Deno.env.set(`PATH`, path)
    await Deno.remove(cwd, { recursive: true })
  }
})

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

Deno.test(`SIGTERM to engine-facts stops cleanly, logs saved proofs on stderr, and exits 143`, async () => {
  const dir = await Deno.makeTempDir({ dir: `/tmp` })
  const head = `a`.repeat(40)
  const factsFile = `${dir}/facts.txt`
  const pidFile = `${dir}/pid`
  const bin = `${dir}/bin`
  try {
    await Deno.mkdir(bin)
    await Deno.writeTextFile(
      `${bin}/gh`,
      `#!/bin/sh
if [ "$1" = "api" ] && [ "$2" = "repos/{owner}/{repo}" ]; then
  echo "acme/ringmaster"
elif [ "$1" = "api" ] && [ "$2" = "repos/acme/ringmaster/pulls/7" ]; then
  printf '%s\\n' '{"user":{"login":"acme"},"head":{"sha":"${head}"},"body":"<!-- agent -->\\n\\nIntro.\\n"}'
else
  exit 1
fi`,
      { mode: 0o755 },
    )
    await Deno.writeTextFile(
      `${bin}/git`,
      `#!/bin/sh
case "$*" in
  *"ls-files"*) exit 1 ;;
  *"rev-parse HEAD"*) echo "${head}" ;;
  *"status"*) exit 0 ;;
  *) exit 1 ;;
esac`,
      { mode: 0o755 },
    )
    await Deno.writeTextFile(`${bin}/gitleaks`, `#!/bin/sh\nexit 0\n`, { mode: 0o755 })
    await Deno.writeTextFile(pidFile, ``)
    await Deno.writeTextFile(
      `${dir}/wait.sh`,
      `echo $$ > '${pidFile}'\nexec sleep ${SLEEP_S}\n`,
    )
    await Deno.writeTextFile(
      factsFile,
      `fast: echo original\nslow: bash '${dir}/wait.sh'\n`,
    )
    const script = new URL(`./engine-facts.ts`, import.meta.url).pathname
    // Without DENO_DIR, Deno looks for its cache in the temporary HOME and downloads every dependency.
    const info = await new Deno.Command(Deno.execPath(), { args: [`info`, `--json`] }).output()
    const { denoDir } = JSON.parse(new TextDecoder().decode(info.stdout))
    const child = new Deno.Command(Deno.execPath(), {
      args: [`run`, `--no-prompt`, `-E`, `-R`, `-W`, `--allow-run`, script, `7`, factsFile],
      cwd: dir,
      env: {
        HOME: dir,
        DENO_DIR: denoDir,
        INIT_CWD: dir,
        PATH: `${bin}:${Deno.env.get(`PATH`)!}`,
        ENGINE_OWNER: `acme`,
        ENGINE_CODE_ROOT: dir,
      },
      stdout: `piped`,
      stderr: `piped`,
    }).spawn()
    const output = child.output()
    try {
      await readyPid(pidFile, output)
      child.kill(`SIGTERM`)
      const result = await output
      const stdout = new TextDecoder().decode(result.stdout).trim()
      const stderr = new TextDecoder().decode(result.stderr)
      expect(result.code).toBe(143)
      expect(stdout).toBe(`facts not written: stopped; saved proofs: fast`)
      expect(stderr).toContain(`fact fast: start`)
      expect(stderr).toContain(`fact fast: exit 0`)
      expect(stderr).toContain(`fact slow: start`)
      expect(stderr).toContain(`fact slow: stopped`)
      expect(stderr).toContain(`stopped; saved proofs: fast`)
      expect(stderr).not.toContain(`Download`)
      expect(await retryStore(dir, 7).take()).toContain(`original`)
    } finally {
      try {
        child.kill(`SIGKILL`)
      } catch {
        // Already exited.
      }
      await output.catch(() => {})
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`outputStore saves private logs under AGENT_RUN_NOTES/facts-output and rejects unsafe dirs`, async () => {
  expect(outputStore(undefined)).toBeUndefined()
  expect(outputStore(``)).toBeUndefined()
  expect(outputStore(`relative/path`)).toBeUndefined()

  const notes = await Deno.makeTempDir({ dir: `/tmp` })
  try {
    const save = outputStore(notes)
    expect(save).toBeDefined()
    const full = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join(`\n`)
    const path = await save!(`unit.log`, full)
    expect(path).toBe(`${notes}/facts-output/unit.log`)
    expect(await Deno.readTextFile(path!)).toBe(full)
    expect((await Deno.stat(`${notes}/facts-output`)).mode! & 0o777).toBe(0o700)
    expect((await Deno.stat(path!)).mode! & 0o777).toBe(0o600)

    // Refuse a symlinked facts-output directory.
    await Deno.remove(`${notes}/facts-output`, { recursive: true })
    const target = await Deno.makeTempDir({ dir: `/tmp` })
    try {
      await new Deno.Command(`ln`, { args: [`-s`, target, `${notes}/facts-output`] }).output()
      expect(await save!(`evil.log`, `data`)).toBeNull()
      expect(await Array.fromAsync(Deno.readDir(target))).toEqual([])
    } finally {
      await Deno.remove(target, { recursive: true })
    }
  } finally {
    await Deno.remove(notes, { recursive: true })
  }
})

Deno.test(`outputStore refuses symlinked files, non-directory target, unsafe names, and tightens modes`, async () => {
  const notes = await Deno.makeTempDir({ dir: `/tmp` })
  const victim = `${notes}/victim.txt`
  const dir = `${notes}/facts-output`
  try {
    const save = outputStore(notes)!
    await Deno.writeTextFile(victim, `original`, { mode: 0o600 })

    // Unsafe fileName values return null and write nothing.
    for (
      const bad of [
        `../escaped.log`,
        `a/b.log`,
        `a\\b.log`,
        `a\0b.log`,
        `..`,
        `.hidden.log`,
        ``,
      ]
    ) {
      expect(await save(bad, `bad`)).toBeNull()
    }
    expect(await Deno.stat(`${notes}/escaped.log`).catch(() => null)).toBeNull()

    // Non-directory facts-output (regular file) returns null.
    await Deno.writeTextFile(dir, `not a dir`, { mode: 0o600 })
    expect(await save(`unit.log`, `data`)).toBeNull()
    await Deno.remove(dir)

    // Pre-existing 0o755 dir and 0o644 file are tightened to 0o700 and 0o600 on write.
    await Deno.mkdir(dir, { mode: 0o755 })
    await Deno.chmod(dir, 0o755)
    const filePath = `${dir}/unit.log`
    await Deno.writeTextFile(filePath, `old`, { mode: 0o644 })
    await Deno.chmod(filePath, 0o644)
    expect(await save(`unit.log`, `fresh`)).toBe(filePath)
    expect(await Deno.readTextFile(filePath)).toBe(`fresh`)
    expect((await Deno.lstat(dir)).mode! & 0o777).toBe(0o700)
    expect((await Deno.lstat(filePath)).mode! & 0o777).toBe(0o600)

    // Symlinked output file returns null and leaves the victim untouched.
    await Deno.remove(filePath)
    const link = await new Deno.Command(`ln`, { args: [`-s`, victim, filePath] }).output()
    expect(link.success).toBe(true)
    expect(await save(`unit.log`, `overwritten`)).toBeNull()
    expect(await Deno.readTextFile(victim)).toBe(`original`)
  } finally {
    await Deno.remove(notes, { recursive: true })
  }
})

Deno.test(`engine-facts main wires readOptionalText and refuses before running facts on bun mismatch`, async () => {
  const dir = await Deno.makeTempDir({ dir: `/tmp` })
  const tree = `${dir}/worktree`
  const bin = `${dir}/bin`
  const factsFile = `${dir}/facts.txt`
  const marker = `${dir}/fact-ran`
  const head = `0123456789abcdef0123456789abcdef01234567`
  const body = `## Checks\n- passed (at 0123456) (fact: unit)\n`
  try {
    await Deno.mkdir(tree, { recursive: true })
    await Deno.mkdir(bin, { recursive: true })
    await Deno.writeTextFile(
      `${tree}/package.json`,
      JSON.stringify({ packageManager: `bun@1.5.0` }),
    )
    await Deno.writeTextFile(factsFile, `unit: bun test\n`)
    const writeExe = async (name: string, script: string) => {
      const path = `${bin}/${name}`
      await Deno.writeTextFile(path, script, { mode: 0o755 })
      await Deno.chmod(path, 0o755)
    }
    await writeExe(
      `bun`,
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.4.4; exit 0; fi\necho ran > "${marker}"\necho "1 pass"\n`,
    )
    await writeExe(
      `git`,
      `#!/bin/sh\ncase "$*" in\n  *"ls-files"*) exit 1 ;;\n  *"rev-parse HEAD"*) echo ${head} ;;\n  *"status --porcelain"*) exit 0 ;;\n  *) exit 1 ;;\nesac\n`,
    )
    await writeExe(
      `gh`,
      `#!/bin/sh\ncase "$*" in\n  *".full_name"*) echo test-owner/test-repo ;;\n  *"pulls/1"*) printf '%s\\n' ${
        JSON.stringify(JSON.stringify({ user: { login: `test-owner` }, head: { sha: head }, body }))
      } ;;\n  *) exit 1 ;;\nesac\n`,
    )
    const out = await new Deno.Command(Deno.execPath(), {
      args: [
        `run`,
        `--no-prompt`,
        `-E`,
        `-R`,
        `-W`,
        `--allow-run`,
        `infra/scripts/engine-facts.ts`,
        `1`,
        factsFile,
        `--worktree`,
        tree,
      ],
      env: {
        HOME: dir,
        INIT_CWD: tree,
        PATH: `${bin}:${Deno.env.get(`PATH`) ?? ``}`,
        ENGINE_OWNER: `test-owner`,
        ENGINE_CODE_ROOT: dir,
        TMPDIR: dir,
      },
      stdout: `piped`,
      stderr: `piped`,
    }).output()
    const stdout = new TextDecoder().decode(out.stdout).trim()
    expect(out.code).toBe(1)
    expect(stdout).toBe(`facts not written: package.json requires bun@1.5.0, host has bun 1.4.4`)
    expect(await Deno.stat(marker).catch(() => null)).toBeNull()
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})
