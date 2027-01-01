import { expect } from "@std/expect"
import { dirname, fromFileUrl, join } from "@std/path"
import { stub } from "@std/testing/mock"

const ROOT = fromFileUrl(new URL(`../..`, import.meta.url)).replace(/\/$/, ``)
const ID = `0190a000-0000-7000-8000-000000000001`
const NAMES = [`codex`, `agy`, `claude-as`] as const
const SHIM_FILES = [
  ...NAMES.map((name) => `infra/bin/${name}`),
  `infra/scripts/account-shim.sh`,
  `infra/scripts/engine-db-env.sh`,
]

/** A launcher can refuse the command before reading stdin. Always collect its output. */
async function outputWithInput(child: Deno.ChildProcess, input: string) {
  const writer = child.stdin.getWriter()
  try {
    await writer.write(new TextEncoder().encode(input))
    await writer.close()
  } catch (error) {
    await writer.abort()
    const output = await child.output()
    if (error instanceof Deno.errors.BrokenPipe) return output
    throw error
  }
  return await child.output()
}

for (const caller of [`shim`, `launcher`]) {
  for (const operation of [`write`, `close`] as const) {
    Deno.test(`${caller} stdin reports ${operation} failure after collecting output`, async () => {
      await using app = await launcher()
      const failure = new Error(`failed to ${operation}`)
      const { close } = WritableStreamDefaultWriter.prototype
      using _failed = stub(WritableStreamDefaultWriter.prototype, operation, async function () {
        await close.call(this)
        throw failure
      })
      let collected = false
      const { output } = Deno.ChildProcess.prototype
      using _observed = stub(Deno.ChildProcess.prototype, `output`, async function () {
        const result = await output.call(this)
        collected = true
        return result
      })
      const run = caller === `shim`
        ? shim({ stdin: `input` })
        : app.run([`a-1`, `--setup`], `input`)
      await expect(run).rejects.toBe(failure)
      expect(collected).toBe(true)
    })
  }
}

Deno.test(`stdin preserves both refusals on a broken pipe`, async () => {
  await using app = await launcher()
  using failed = stub(WritableStreamDefaultWriter.prototype, `write`, async function () {
    await this.close()
    throw new Deno.errors.BrokenPipe()
  })
  const missing = await shim({ path: [`ours`, `copy`] })
  expect(missing.code).toBe(127)
  expect(missing.stderr).toContain(`no codex on PATH`)
  const unsigned = await app.run([`a-1`])
  expect(unsigned.code).not.toBe(0)
  expect(unsigned.err).toContain(`claude-as a-1 --setup`)
  expect(failed.calls).toHaveLength(2)
})

interface Options {
  name?: typeof NAMES[number]
  args?: string[]
  stdin?: string
  env?: Record<string, string>
  /** The status the check ends with. */
  check?: number
  /** `copy` is a second checkout's shims, `link` a folder of symlinks to the first's. */
  path?: (`ours` | `copy` | `link` | `real` | `nonexec`)[]
  failOnce?: `head` | `grep`
}

/**
 * Runs a shim of a temporary checkout with only fakes to reach: the real program records what it
 * got and exits 3, and `deno` records the arguments, environment and stdin of the check.
 */
async function shim(options: Options = {}) {
  const { name = `codex`, args = [], stdin = ``, check = 0, path = [`ours`, `real`] } = options
  const dir = await Deno.makeTempDir()
  try {
    const seen = join(dir, `seen`)
    const real = join(dir, `real`)
    const link = join(dir, `link`)
    const fake = join(dir, `fake`)
    for (const folder of [seen, real, link, fake]) await Deno.mkdir(folder)
    for (const checkout of [`ours`, `copy`]) {
      for (const file of SHIM_FILES) {
        const to = join(dir, checkout, file)
        await Deno.mkdir(dirname(to), { recursive: true })
        await Deno.copyFile(join(ROOT, file), to)
        if (file.startsWith(`infra/bin/`)) await Deno.chmod(to, 0o755)
      }
      await Deno.mkdir(join(dir, checkout, `infra`, `envs`))
      await Deno.writeTextFile(
        join(dir, checkout, `infra`, `envs`, `.env.prod`),
        `DB_PORT=5999\n`,
      )
    }
    const bins = {
      ours: join(dir, `ours`, `infra`, `bin`),
      copy: join(dir, `copy`, `infra`, `bin`),
      link,
      real,
      nonexec: fake,
    }
    await Deno.writeTextFile(join(fake, name), ``, { mode: 0o644 })
    await Deno.symlink(join(bins.ours, name), join(link, name))
    await Deno.writeTextFile(
      join(real, name),
      `#!/bin/sh
# ${`.`.repeat(100)}agent-run-account-shim
echo run >> ${seen}/runs
printf '%s\\0' "$@" > ${seen}/args
cat > ${seen}/stdin
/usr/bin/env > ${seen}/env
echo out
echo err >&2
exit 3
`,
      { mode: 0o755 },
    )
    await Deno.writeTextFile(
      join(fake, `deno`),
      `#!/bin/sh
printf '%s\\n' "$@" > ${seen}/check
/usr/bin/env > ${seen}/check-env
cat > ${seen}/check-stdin
exit ${check}
`,
      { mode: 0o755 },
    )
    for (const tool of [`readlink`, `dirname`, `head`, `grep`]) {
      // Fail just once so even a shim that execs itself returns an observable result.
      const failure = options.failOnce === tool
        ? `if [ ! -f ${seen}/failed ]; then
  : > ${seen}/failed
  ${tool === `grep` ? `cat >/dev/null; exit 2` : `exit 1`}
fi\n`
        : ``
      await Deno.writeTextFile(
        join(fake, tool),
        `#!/bin/sh\nPATH=/usr/bin:/bin\n${failure}exec ${tool} "$@"\n`,
        { mode: 0o755 },
      )
    }
    const child = new Deno.Command(`/bin/sh`, {
      args: [`-c`, `${name} "$@"`, `sh`, ...args],
      clearEnv: true,
      env: {
        // Without the fake program the host's folders stay out, since they may hold a real one.
        PATH: [
          ...path.map((entry) => bins[entry]),
          fake,
          ...(path.includes(`real`) ? [`/usr/bin`, `/bin`] : []),
        ].join(`:`),
        HOME: dir,
        ...options.env,
      },
      stdin: `piped`,
      stdout: `piped`,
      stderr: `piped`,
      signal: AbortSignal.timeout(20_000),
    }).spawn()
    const output = await outputWithInput(child, stdin)
    const read = (file: string) => Deno.readTextFile(join(seen, file)).catch(() => null)
    const lines = async (file: string) => (await read(file))?.split(`\n`).slice(0, -1) ?? null
    return {
      code: output.code,
      stdout: new TextDecoder().decode(output.stdout),
      stderr: new TextDecoder().decode(output.stderr),
      args: (await read(`args`))?.split(`\0`).slice(0, -1) ?? null,
      stdin: await read(`stdin`),
      realEnv: await lines(`env`),
      runs: (await lines(`runs`))?.length ?? 0,
      /** `null` when no check ran. */
      check: await lines(`check`),
      checkEnv: await lines(`check-env`),
      checkStdin: await read(`check-stdin`),
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

const HOSTILE = [`exec`, `a  b`, `it's "q"`, ``, `two\nlines`, `$(touch x)`, `*`]

for (const failOnce of [`head`, `grep`] as const) {
  Deno.test(`a ${failOnce} error stops lookup before the account check or exec`, async () => {
    for (const name of NAMES) {
      const result = await shim({ name, failOnce, env: { AGENT_RUN_ID: ID } })
      expect(result).toMatchObject({ code: 127, check: null, runs: 0, stdout: `` })
      expect(result.stderr).toContain(`${name}: cannot inspect `)
    }
  })
}

Deno.test(`lookup skips non-executable files and ignores markers past byte 100`, async () => {
  const result = await shim({ path: [`ours`, `nonexec`, `real`] })
  expect(result).toMatchObject({ code: 3, runs: 1 })
})

Deno.test(`outside a run the shim execs the real program and starts no check`, async () => {
  for (const name of NAMES) {
    const result = await shim({ name, args: HOSTILE, stdin: `prompt`, check: 1 })
    expect(result).toMatchObject({
      code: 3,
      stdout: `out\n`,
      stderr: `err\n`,
      args: HOSTILE,
      stdin: `prompt`,
      check: null,
    })
  }
})

Deno.test(`an empty run id is checked like any other`, async () => {
  for (const name of NAMES) {
    const result = await shim({ name, env: { AGENT_RUN_ID: `` }, check: 1 })
    expect({ code: result.code, runs: result.runs }).toEqual({ code: 1, runs: 0 })
    expect(result.checkEnv).toContain(`AGENT_RUN_ID=`)
  }
})

Deno.test(`the real program gets every exported variable as it was`, async () => {
  // Names the shim uses for itself.
  const names = [`name`, `dir`, `self`, `real`, `root`, `file`, `status`]
  const env = Object.fromEntries(names.map((name) => [name, `kept`]))
  for (const name of NAMES) {
    const { realEnv } = await shim({ name, env: { ...env, AGENT_RUN_ID: ID } })
    for (const key of names) expect(realEnv).toContain(`${key}=kept`)
  }
})

Deno.test(`an allowed call keeps its arguments, stdin, environment and exit code`, async () => {
  for (const name of NAMES) {
    const result = await shim({
      name,
      args: HOSTILE,
      stdin: `prompt\nwith no last newline`,
      env: { AGENT_RUN_ID: ID },
    })
    expect(result).toMatchObject({
      code: 3,
      stdout: `out\n`,
      stderr: `err\n`,
      args: HOSTILE,
      stdin: `prompt\nwith no last newline`,
      runs: 1,
      checkStdin: ``,
    })
    expect(result.check?.slice(-2)).toEqual([name, `exec`])
  }
})

Deno.test(`a failed check never starts the real program`, async () => {
  for (const name of NAMES) {
    for (const check of [1, 2, 124]) {
      const result = await shim({ name, env: { AGENT_RUN_ID: ID }, check })
      expect({ code: result.code, runs: result.runs, stdout: result.stdout })
        .toEqual({ code: 1, runs: 0, stdout: `` })
      // Status 1 is the check's own refusal, whose line it prints itself.
      expect(result.stderr).toBe(
        check === 1
          ? ``
          : `${name}: cannot tell whether the account is paused: the check ended ${check}\n`,
      )
    }
  }
})

Deno.test(`the check gets a clean environment and the install's own database address`, async () => {
  const { check, checkEnv } = await shim({
    env: {
      AGENT_RUN_ID: ID,
      CODEX_HOME: `/x/codex-a b`,
      DENO_DIR: `/x/deno`,
      DB_NAME: `a test database`,
      DB_PASS: `secret`,
    },
  })
  const names = checkEnv!.map((line) => line.split(`=`)[0])
    // The shell sets these itself.
    .filter((name) => ![`PWD`, `SHLVL`, `_`, `OLDPWD`].includes(name))
  expect(names.sort()).toEqual(
    [`AGENT_RUN_ID`, `CODEX_HOME`, `DB_HOST`, `DB_PORT`, `DENO_DIR`, `HOME`, `PATH`],
  )
  expect(checkEnv).toContain(`CODEX_HOME=/x/codex-a b`)
  expect(check).toContain(`-N=127.0.0.1:5999`)
  expect(check!.join(`\n`)).toMatch(/--env-file=.*\/ours\/infra\/envs\/\.env\.prod\n/)
})

Deno.test(`the check may read only the sessions folder a codex call would use`, async () => {
  const cases = [
    [`codex`, { CODEX_HOME: `/x/codex-a b` }, `/x/codex-a b/sessions`],
    [`codex`, {}, `/x/home/.codex/sessions`],
    [`codex`, { CODEX_HOME: `` }, `/x/home/.codex/sessions`],
    // Deno reads a comma as the end of one path, so such a folder is not granted at all.
    [`codex`, { CODEX_HOME: `/x/a,/` }, `/dev/null`],
    [`agy`, {}, `/dev/null`],
    [`claude-as`, {}, `/dev/null`],
  ] as const
  for (const [name, env, path] of cases) {
    const { check } = await shim({ name, env: { AGENT_RUN_ID: ID, HOME: `/x/home`, ...env } })
    expect(check!.filter((arg) => arg.startsWith(`-R`))).toEqual([`-R=${path}`])
  }
})

Deno.test(`every copy of the shim is skipped, a symlinked one too`, async () => {
  for (const name of NAMES) {
    for (const path of [[`ours`, `copy`, `real`], [`link`, `ours`, `copy`, `real`]] as const) {
      const result = await shim({ name, path: [...path], env: { AGENT_RUN_ID: ID } })
      expect({ code: result.code, runs: result.runs }).toEqual({ code: 3, runs: 1 })
      expect(result.check?.join(`\n`)).toContain(path[0] === `link` ? `/ours/` : `/${path[0]}/`)
    }
  }
})

Deno.test(`with no real program on PATH the shim says so and exits 127`, async () => {
  for (const name of NAMES) {
    const result = await shim({ name, path: [`ours`, `copy`] })
    expect(result.code).toBe(127)
    expect(result.stderr).toContain(`${name}: no ${name} on PATH besides the agent-run wrapper`)
  }
})

Deno.test(`the shims are executable in the checkout`, async () => {
  for (const name of NAMES) {
    const { mode } = await Deno.stat(join(ROOT, `infra`, `bin`, name))
    // Git keeps only whether a file is executable; the checkout's umask decides for whom.
    expect(mode! & 0o100, name).toBe(0o100)
  }
})

/** Install as in step 6, with a private home and a fake Claude that checks both sign-in paths. */
async function launcher() {
  const home = await Deno.makeTempDir()
  const folder = join(home, `.config/claude-a-1`)
  const token = join(folder, `token`)
  const bin = join(home, `.local/bin`)
  try {
    const install = await new Deno.Command(`/bin/sh`, {
      cwd: ROOT,
      clearEnv: true,
      env: { HOME: home },
      args: [`-c`, `install -Dm755 infra/bin/claude-as-launcher "$HOME/.local/bin/claude-as"`],
    }).output()
    expect(new TextDecoder().decode(install.stderr)).toBe(``)
    expect(install.code).toBe(0)
    await Deno.writeTextFile(
      join(bin, `claude`),
      `#!/bin/sh
echo called >> "$HOME/calls"
if env | grep -Eq '^(ANTHROPIC_|CLAUDE_CONFIG_DIR=|CLAUDE_CODE_USE_)'; then exit 61; fi
if [ "$#" = 1 ] && [ "$1" = setup-token ]; then
  test -z "$CLAUDE_CODE_OAUTH_TOKEN" || exit 62
  exit "$SETUP_STATUS"
fi
test "$CLAUDE_CODE_OAUTH_TOKEN" = selected || exit 63
printf '%s\\0' "$@"
cat
echo diagnostic >&2
exit 17
`,
      { mode: 0o755 },
    )
  } catch (error) {
    await Deno.remove(home, { recursive: true })
    throw error
  }
  return {
    home,
    folder,
    token,
    async [Symbol.asyncDispose]() {
      await Deno.remove(home, { recursive: true })
    },
    async run(args: string[], input = ``, status = 0) {
      const child = new Deno.Command(`/bin/sh`, {
        args: [`-c`, `exec "$HOME/.local/bin/claude-as" "$@"`, `sh`, ...args],
        clearEnv: true,
        env: {
          HOME: home,
          PATH: `${bin}:/usr/bin:/bin`,
          SETUP_STATUS: String(status),
          ANTHROPIC_API_KEY: `other`,
          ANTHROPIC_AUTH_TOKEN: `other`,
          ANTHROPIC_BASE_URL: `https://example.org`,
          CLAUDE_CONFIG_DIR: `other`,
          CLAUDE_CODE_OAUTH_TOKEN: `other`,
          CLAUDE_CODE_USE_BEDROCK: `1`,
        },
        stdin: `piped`,
        stdout: `piped`,
        stderr: `piped`,
        signal: AbortSignal.timeout(10_000),
      }).spawn()
      const { code, stdout, stderr } = await outputWithInput(child, input)
      return { code, out: new TextDecoder().decode(stdout), err: new TextDecoder().decode(stderr) }
    },
  }
}

Deno.test(`the installed launcher refuses invalid names and directs unsigned accounts to setup`, async () => {
  await using app = await launcher()
  for (const args of [[], [``], [`../a`], [`A`], [`-a`], [`a`.repeat(41)]]) {
    expect((await app.run(args)).code).toBe(2)
  }
  await Deno.mkdir(app.folder, { recursive: true })
  for (const value of [null, ` \t\n`, `a b`, `a\0b`, `sk-ant-api`, `x`.repeat(4097)]) {
    if (value !== null) await Deno.writeTextFile(app.token, value)
    const result = await app.run([`a-1`])
    expect(result.code).not.toBe(0)
    expect(result.err).toContain(`claude-as a-1 --setup`)
  }
  await expect(Deno.stat(join(app.home, `calls`))).rejects.toBeInstanceOf(Deno.errors.NotFound)
})

Deno.test(`the launcher uses the selected account and preserves arguments, streams and status`, async () => {
  await using app = await launcher()
  await Deno.mkdir(app.folder, { recursive: true })
  await Deno.writeTextFile(app.token, `selected\n`)
  const args = [`--setup`, `-p`, ``, `a b`, `*`]
  const result = await app.run([`a-1`, ...args], `prompt\n`)
  expect(result).toEqual({ code: 17, out: `${args.join(`\0`)}\0prompt\n`, err: `diagnostic\n` })
})

Deno.test(`setup privately replaces the token without printing it and keeps it on failure`, async () => {
  await using app = await launcher()
  const args = [`a-1`, `--setup`]
  const result = await app.run(args, `selected\n`)
  expect(result.code).toBe(0)
  expect(result.out + result.err).not.toContain(`selected`)
  expect(await Deno.readTextFile(join(app.home, `calls`))).toBe(`called\n`)
  expect((await Deno.stat(app.token)).mode! & 0o777).toBe(0o600)
  expect((await Deno.stat(app.folder)).mode! & 0o777).toBe(0o700)
  for (const input of [`\n`, ` \t\n`, `unfinished`, `a`.repeat(4097) + `\n`]) {
    expect((await app.run(args, input)).code).not.toBe(0)
  }
  expect((await app.run(args, `ignored\n`, 12)).code).toBe(12)
  expect(await Deno.readTextFile(app.token)).toBe(`selected`)
  const old = join(app.home, `old`)
  await Deno.rename(app.token, old)
  await Deno.symlink(old, app.token)
  expect((await app.run([`a-1`])).code).not.toBe(17)
  expect((await app.run(args, `x`.repeat(4096) + `\n`)).code).toBe(0)
  expect(await Deno.readTextFile(old)).toBe(`selected`)
  expect((await Deno.stat(app.token)).size).toBe(4096)
  await Deno.remove(app.token)
  await Deno.mkdir(app.token)
  expect((await app.run(args, `selected\n`)).code).not.toBe(0)
  await expect(Array.fromAsync(Deno.readDir(app.folder), (entry) => entry.name)).resolves.toEqual([
    `token`,
  ])
  await Deno.rename(app.folder, join(app.home, `linked`))
  await Deno.symlink(join(app.home, `linked`), app.folder)
  expect((await app.run(args, `selected\n`)).err).toContain(`linked account`)
})
