/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand } from "@spy4x/platform/server/run-command"
import { agyOnPath, clearEnvSpawner, hostAccountFiles } from "./engine-run.ts"
import { usageRun } from "./engine-dispatch.ts"

/** The `env` binary every Debian image, CI's `denoland/deno` included, has at this path. */
const ENV_BIN = `/usr/bin/env`

/** Runs `body` in a fresh temp dir, removed afterwards. */
async function inTempDir(body: (dir: string) => Promise<void>) {
  const dir = await Deno.makeTempDir()
  try {
    await body(dir)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** Runs `body` with `ANTHROPIC_API_KEY` set in this process, restoring it afterwards. */
async function withApiKey(body: () => Promise<void>) {
  const before = Deno.env.get(`ANTHROPIC_API_KEY`)
  Deno.env.set(`ANTHROPIC_API_KEY`, `sk-from-the-dispatcher`)
  try {
    await body()
  } finally {
    if (before === undefined) Deno.env.delete(`ANTHROPIC_API_KEY`)
    else Deno.env.set(`ANTHROPIC_API_KEY`, before)
  }
}

/**
 * The variable names in `env`'s output. A failing test then prints names, never the values of
 * the environment it leaked, which on CI could hold secrets.
 */
const names = (stdout: string) =>
  stdout.trim().split(`\n`).filter(Boolean).map((line) => line.split(`=`)[0])

Deno.test(`the env binary the child tests run exists`, async () => {
  expect((await Deno.stat(ENV_BIN)).isFile).toBe(true)
})

Deno.test(`a token file's bytes are read from the host`, async () => {
  await inTempDir(async (dir) => {
    const path = join(dir, `token`)
    await Deno.writeTextFile(path, `sk-ant-oat01-token`)
    const bytes = await hostAccountFiles.readFrom(path, 0, 1024)
    expect(new TextDecoder().decode(bytes!)).toBe(`sk-ant-oat01-token`)
  })
})

Deno.test(`a missing accounts folder lists as empty, a real one lists its names`, async () => {
  await inTempDir(async (dir) => {
    expect(await hostAccountFiles.list(join(dir, `missing`))).toEqual([])
    await Deno.mkdir(join(dir, `personal`))
    await Deno.writeTextFile(join(dir, `neatsoft`), ``)
    expect((await hostAccountFiles.list(dir)).sort()).toEqual([`neatsoft`, `personal`])
  })
})

Deno.test(`a missing file has no size, a real one its byte count`, async () => {
  await inTempDir(async (dir) => {
    expect(await hostAccountFiles.size(join(dir, `missing`))).toBeNull()
    await Deno.writeTextFile(join(dir, `auth.json`), `12345`)
    expect(await hostAccountFiles.size(join(dir, `auth.json`))).toBe(5)
  })
})

Deno.test(`a clean-env child sees only the variables it is given, no inherited API key`, async () => {
  await withApiKey(async () => {
    const result = await runCommand([ENV_BIN], { env: { ONLY: `1` }, spawn: clearEnvSpawner })
    expect(result.success).toBe(true)
    expect(names(result.stdout)).toEqual([`ONLY`])
    expect(result.stdout.trim()).toBe(`ONLY=1`)
  })
})

Deno.test(`a usage ping through an account's command gets HOME and PATH, no token and no API key`, async () => {
  const env = {
    get: (name: string) =>
      ({ HOME: `/home/owner`, PATH: `/usr/bin:/bin`, ANTHROPIC_API_KEY: `sk-from-the-dispatcher` })[
        name
      ],
  }
  await withApiKey(async () => {
    const account = { account: `personal`, command: [ENV_BIN] }
    const result = await usageRun(env)(account, [ENV_BIN], { signal: AbortSignal.timeout(10_000) })
    expect(result.success).toBe(true)
    expect(names(result.stdout).sort()).toEqual([`HOME`, `PATH`])
  })
})

Deno.test(`a usage ping runs in the root directory, outside any repo`, async () => {
  const env = { get: (name: string) => ({ HOME: `/home/owner`, PATH: `/usr/bin:/bin` })[name] }
  const account = { account: `personal`, command: [ENV_BIN] }
  const result = await usageRun(env)(account, [ENV_BIN, `pwd`], {
    signal: AbortSignal.timeout(10_000),
  })
  expect(result.stdout.trim()).toBe(`/`)
})

Deno.test(`a usage ping of an account without a command gets its token from its token file`, async () => {
  await inTempDir(async (home) => {
    await Deno.mkdir(join(home, `.config/claude-neatsoft`), { recursive: true })
    await Deno.writeTextFile(join(home, `.config/claude-neatsoft/token`), `fake-setup-token\n`)
    const env = { get: (name: string) => ({ HOME: home, PATH: `/usr/bin:/bin` })[name] }
    const result = await usageRun(env)({ account: `neatsoft`, command: null }, [ENV_BIN], {
      signal: AbortSignal.timeout(10_000),
    })
    expect(names(result.stdout).sort()).toEqual([`CLAUDE_CODE_OAUTH_TOKEN`, `HOME`, `PATH`])
    expect(result.stdout).toContain(`CLAUDE_CODE_OAUTH_TOKEN=fake-setup-token\n`)
  })
})

Deno.test(`a usage ping of an account with neither a command nor a sign-in rejects with the cause`, async () => {
  await inTempDir(async (home) => {
    const env = { get: (name: string) => ({ HOME: home, PATH: `/usr/bin:/bin` })[name] }
    const ping = usageRun(env)({ account: `neatsoft`, command: null }, [ENV_BIN], {
      signal: AbortSignal.timeout(10_000),
    })
    await expect(ping).rejects.toThrow(`no sign-in: neither token nor api-key`)
  })
})

Deno.test(`agy discovery skips non-executable files on PATH`, async () => {
  await inTempDir(async (dir) => {
    const path = join(dir, `agy`)
    await Deno.writeTextFile(path, ``, { mode: 0o600 })
    expect(await agyOnPath(`/missing:${dir}`)).toBe(false)
    // Root can run a file with only the other-execute bit set. Ask the OS for this user.
    await Deno.chmod(path, 0o601)
    const allowed = await runCommand([`/usr/bin/test`, `-x`, path])
    expect(await agyOnPath(`/missing:${dir}`)).toBe(allowed.success)
    await Deno.chmod(path, 0o700)
    expect(await agyOnPath(`/missing:${dir}`)).toBe(true)
  })
})
