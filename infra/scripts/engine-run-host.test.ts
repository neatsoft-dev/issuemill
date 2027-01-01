/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { answer } from "./engine-review.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { fromFileUrl, join } from "@std/path"
import { runCommand } from "@spy4x/platform/server/run-command"
import type postgres from "postgres"
import {
  agyOnPath,
  envFile,
  hostAccountFiles,
  hostEngineDeps,
  hostFiles,
  listRunFolders,
} from "./engine-run.ts"
import { codexAppServer, type SpawnPiped, usageRun } from "./engine-dispatch.ts"
import { readRateLimits } from "../../libs/server/engine-runs/+lib.ts"
import { readAgyQuota } from "../../libs/server/engine-runs/agy-quota.ts"
import { delay } from "@std/async/delay"
import { readAccountUsage } from "../../libs/server/engine-queue/usage-reader.ts"

/** The `env` binary every Debian image, CI's `denoland/deno` included, has at this path. */
const ENV_BIN = `/usr/bin/env`

Deno.test(`run cleanup ignores missing roots, links and files, and refuses a redirected root`, async () => {
  await inTempDir(async (dir) => {
    const root = join(await Deno.realPath(dir), `runs`)
    expect(await listRunFolders(root)).toEqual([])
    await Deno.mkdir(join(root, `run`), { recursive: true })
    await Deno.writeTextFile(join(root, `file`), ``)
    await Deno.symlink(root, join(root, `link`))
    expect(await listRunFolders(root)).toEqual([`run`])
    await expect(listRunFolders(join(root, `link`))).rejects.toThrow(`redirected`)
  })
})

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

Deno.test(`#3071 units prefer the override, then a regular .env, otherwise .env.prod`, async () => {
  await inTempDir(async (root) => {
    const dir = join(root, `infra/envs`)
    await Deno.mkdir(dir, { recursive: true })
    const normal = join(dir, `.env`)
    const fallback = join(dir, `.env.prod`)
    const env = { get: () => undefined }
    expect(envFile(env, root)).toBe(fallback)
    await Deno.writeTextFile(normal, ``)
    expect(envFile(env, root)).toBe(normal)
    await Deno.writeTextFile(fallback, ``)
    expect(envFile(env, root)).toBe(normal)
    const dispatch: Record<string, string> = { ENGINE_TASK_ENV_FILE: `infra/envs/.env.prod` }
    expect(envFile({ get: (key) => dispatch[key] }, root)).toBe(fallback)
    const override = join(root, `override`)
    expect(envFile({ get: (key) => key === `ENGINE_ENV_FILE` ? override : undefined }, root))
      .toBe(override)
    await Deno.remove(normal)
    expect(envFile(env, root)).toBe(fallback)
    await Deno.mkdir(normal)
    expect(envFile(env, root)).toBe(fallback)
  })
})

Deno.test(`the unit and its commands share one env selection without the login`, () => {
  const values: Record<string, string> = {
    HOME: `/home/test`,
    ENGINE_ENV_FILE: `/settings/first`,
    DB_USER: `synthetic-user`,
    DB_PASS: `synthetic-password`,
  }
  const deps = hostEngineDeps({} as postgres.Sql, {
    get(key) {
      const value = values[key]
      if (key === `ENGINE_ENV_FILE`) values[key] = `/settings/second`
      return value
    },
  })
  expect(deps.engineEnv.ENGINE_ENV_FILE).toBe(`/settings/first`)
  expect(deps.self).toContain(`--env-file=/settings/first`)
  expect(deps.self.join(` `)).not.toContain(`synthetic-`)
})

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

Deno.test(`the run files port removes a folder with all it holds, and a missing one is no error`, async () => {
  await inTempDir(async (dir) => {
    await Deno.mkdir(join(dir, `notes`, `bodies`), { recursive: true })
    await Deno.writeTextFile(join(dir, `notes`, `bodies`, `pr.md`), `In short`)
    await Deno.writeTextFile(join(dir, `prompt.md`), `brief`)
    await hostFiles.removeDir(join(dir, `notes`))
    await hostFiles.removeDir(join(dir, `notes`))
    expect(await hostFiles.list(dir)).toEqual([`prompt.md`])
  })
})

Deno.test(`the run files port lists a real folder's names and a missing one as empty`, async () => {
  await inTempDir(async (dir) => {
    expect(await hostFiles.list(join(dir, `missing`))).toEqual([])
    await Deno.writeTextFile(join(dir, `p.json`), `{}`)
    expect(await hostFiles.list(dir)).toEqual([`p.json`])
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
    const result = await runCommand([ENV_BIN], { env: { ONLY: `1` }, clearEnv: true })
    expect(result.success).toBe(true)
    expect(names(result.stdout)).toEqual([`ONLY`])
    expect(result.stdout.trim()).toBe(`ONLY=1`)
  })
})

/**
 * A command that ignores SIGTERM and ends by itself after {@link OWN_END_S}: `exec` keeps the
 * ignored signal and leaves no process behind once it is killed.
 */
const OWN_END_S = 30
const DEAF = [ENV_BIN, `sh`, `-c`, `trap '' TERM; exec sleep ${OWN_END_S}`]

Deno.test(`a usage ping that ignores SIGTERM is killed past its limit and reads as timed out`, async () => {
  await inTempDir(async (home) => {
    await Deno.mkdir(join(home, `.config/claude-neatsoft`), { recursive: true })
    await Deno.writeTextFile(join(home, `.config/claude-neatsoft/token`), `fake-setup-token\n`)
    const env = { get: (name: string) => ({ HOME: home, PATH: `/usr/bin:/bin` })[name] }
    let signal: string | null | undefined
    const run = usageRun(env, async (_argv, options) => {
      const ended = await runCommand(DEAF, options)
      signal = ended.signal
      return ended
    })
    const read = await readAccountUsage(run, { account: `neatsoft`, command: null }, 1000)
    expect(read).toEqual({ success: false, error: `claude-as neatsoft timed out after 1 s` })
    // Killed: a child left to its own end has no signal.
    expect(signal).toBe(`SIGKILL`)
  })
})

Deno.test(`the engine's host exec gives a child only its env and ends it at its signal`, async () => {
  await withApiKey(async () => {
    // Nothing here opens the database.
    const deps = hostEngineDeps(null as unknown as postgres.Sql, {
      get: (name) => ({ HOME: `/nonexistent`, PATH: `/usr/bin:/bin` })[name],
    })
    expect(names((await deps.exec([ENV_BIN], { ONLY: `1` })).stdout)).toEqual([`ONLY`])
    const ended = await deps.exec(DEAF, { PATH: `/usr/bin:/bin` }, AbortSignal.timeout(1000))
    expect(ended.success).toBe(false)
    expect(ended.signal).toBe(`SIGKILL`)
  })
})

Deno.test(`#1782 usage launches the named account in / without inherited or setup credentials`, async () => {
  await inTempDir(async (home) => {
    await Deno.mkdir(join(home, `.config/claude-neatsoft`), { recursive: true })
    await Deno.writeTextFile(join(home, `.config/claude-neatsoft/token`), `fake-setup-token\n`)
    const env = { get: (name: string) => ({ HOME: home, PATH: `/usr/bin:/bin` })[name] }
    await withApiKey(async () => {
      const run = usageRun(env, (argv, options) => {
        expect(argv).toEqual([`claude-as`, `neatsoft`, `-p`])
        expect(options?.cwd).toBe(`/`)
        return runCommand([ENV_BIN], options)
      })
      for (const command of [null, [`claude-as`, `neatsoft`]]) {
        const result = await run(
          { account: `neatsoft`, command },
          [`claude-as`, `neatsoft`, `-p`],
          { signal: AbortSignal.timeout(10_000) },
        )
        expect(result.success).toBe(true)
        expect(names(result.stdout).sort()).toEqual([`HOME`, `PATH`])
      }
    })
  })
})

Deno.test(`Antigravity usage rechecks the login, strips keys and forwards cancellation`, async () => {
  await inTempDir(async (home) => {
    await Deno.mkdir(join(home, `.config/agy-team`), { recursive: true })
    const env = {
      get: (name: string) => ({ HOME: home, PATH: `.:/bin`, GEMINI_API_KEY: `fake` })[name],
    }
    const signal = AbortSignal.timeout(10000)
    const args = [`agy`, `usage`, `--json`]
    const run = usageRun(env, (argv, options) => {
      expect(argv).toEqual(args)
      expect(options?.signal).toBe(signal)
      expect(options?.clearEnv).toBe(true)
      expect(options?.cwd).toBe(`/`)
      expect(options?.env).toEqual({ HOME: home, PATH: `/bin` })
      return runCommand([ENV_BIN], options)
    })
    const read = (agyPrimary: string) =>
      run({ account: `team`, command: null, agyPrimary }, args, { signal })
    expect((await read(`team`)).success).toBe(true)
    await expect(read(`wrong`)).rejects.toThrow(`no sign-in`)
    await Deno.mkdir(join(home, `.gemini/antigravity-cli`), { recursive: true })
    await Deno.writeTextFile(
      join(home, `.gemini/antigravity-cli/settings.json`),
      `{"modelProvider":"gemini"}`,
    )
    await expect(read(`team`)).rejects.toThrow(`no sign-in`)
  })
})

Deno.test(`the engine:dispatch task may start the program each usage reader builds`, async () => {
  const programs: string[] = []
  await inTempDir(async (home) => {
    for (
      const [dir, file, text] of [
        [`claude-plan`, `token`, `fake-setup-token`],
        [`claude-keyed`, `api-key`, `sk-ant-api-fake`],
        [`codex-team`, `auth.json`, `{}`],
      ]
    ) {
      await Deno.mkdir(`${home}/.config/${dir}`, { recursive: true })
      await Deno.writeTextFile(`${home}/.config/${dir}/${file}`, text)
    }
    await Deno.mkdir(`${home}/.config/agy-team`)
    const env = { get: (name: string) => ({ HOME: home, PATH: `/usr/bin` })[name] }
    const run = usageRun(env, ([program]) => {
      programs.push(program)
      return Promise.resolve({ success: true, code: 0, stdout: ``, stderr: `` })
    })
    await readAccountUsage(run, { account: `plan`, command: [`claude-as`, `plan`] })
    await readAccountUsage(run, { account: `keyed`, command: null })
    await readAgyQuota((argv, signal) =>
      run({ account: `team`, command: null, agyPrimary: `team` }, argv, { signal })
    )
    await expect(
      codexAppServer(env, (program) => {
        programs.push(program)
        throw new Error(`captured`)
      })(`team`),
    ).rejects.toThrow(`captured`)
  })
  expect(programs.length).toBe(4)

  const { tasks } = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const allowed = tasks[`engine:dispatch`].command.match(/--allow-run=(\S+)/)![1].split(`,`)
  expect(
    programs.filter((program) => !allowed.includes(program)),
    `engine:dispatch must allow every program a usage reader starts: add the ones listed below ` +
      `to the --allow-run list of the engine:dispatch task in deno.jsonc`,
  ).toEqual([])
})

Deno.test(`a usage ping with an explicit API key runs claude with that key only`, async () => {
  await inTempDir(async (home) => {
    await Deno.mkdir(join(home, `.config/claude-team`), { recursive: true })
    await Deno.writeTextFile(join(home, `.config/claude-team/api-key`), `sk-ant-api-fake`)
    const env = { get: (name: string) => ({ HOME: home, PATH: `/usr/bin:/bin` })[name] }
    const run = usageRun(env, (argv, options) => {
      expect(argv).toEqual([`claude`, `-p`])
      expect(options?.env).toEqual({
        HOME: home,
        PATH: `/usr/bin:/bin`,
        ANTHROPIC_API_KEY: `sk-ant-api-fake`,
      })
      return runCommand([ENV_BIN], options)
    })
    expect(
      (await run({ account: `team`, command: null }, [`claude-as`, `team`, `-p`], {
        signal: AbortSignal.timeout(10_000),
      })).success,
    ).toBe(true)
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

Deno.test(`the review's dry run gives its child only the variables it is given`, async () => {
  await withApiKey(async () => {
    const { code, text } = await answer([ENV_BIN], `/`, 10_000, { ONLY: `1` })
    expect(code).toBe(0)
    expect(names(text)).toEqual([`ONLY`])
  })
})

Deno.test(`a run's folder and files are readable by their owner only, even over wider ones`, async () => {
  await inTempDir(async (dir) => {
    const folder = join(dir, `run`)
    const plain = join(folder, `plain`)
    const atomic = join(folder, `atomic`)
    const modes = async () => {
      await hostFiles.makePrivateDir(folder)
      await hostFiles.writePrivate(plain, `text`)
      await hostFiles.writePrivateAtomic(atomic, `text`)
      return await Promise.all(
        [folder, plain, atomic].map(async (path) => (await Deno.stat(path)).mode! & 0o777),
      )
    }
    expect(await modes()).toEqual([0o700, 0o600, 0o600])
    // A write that stopped before its rename leaves the `.tmp`.
    await Deno.writeTextFile(`${atomic}.tmp`, `left`)
    await Deno.chmod(folder, 0o755)
    for (const path of [plain, atomic, `${atomic}.tmp`]) await Deno.chmod(path, 0o644)
    expect(await modes()).toEqual([0o700, 0o600, 0o600])
  })
})

Deno.test(`agy discovery ignores this checkout's shim folder, which is no installed agy`, async () => {
  const bin = fromFileUrl(new URL(`../bin`, import.meta.url))
  expect(await agyOnPath(`${bin}:${bin}/:/missing`)).toBe(false)
  await inTempDir(async (dir) => {
    await Deno.writeTextFile(join(dir, `agy`), ``, { mode: 0o700 })
    expect(await agyOnPath(`${bin}:${dir}`)).toBe(true)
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

/**
 * A stand-in for `codex`: it notes its environment and its processes, answers the two requests and
 * then, unlike the real one, stays. Each process ends by itself after {@link OWN_END_S}.
 */
const FAKE_CODEX = `#!/bin/sh
[ "$1" = app-server ] || exit 1
tr '\\0' '\\n' < /proc/$$/environ > "$CODEX_HOME/env"
sleep ${OWN_END_S} &
echo "$$ $!" > "$CODEX_HOME/pids"
read -r initialize
echo '{"id":1,"result":{}}'
read -r initialized
read -r request
echo '{"id":2,"result":{"rateLimits":{"secondary":{"usedPercent":1,"windowDurationMins":10080}}}}'
wait
`

/** Whether process `pid` still exists. */
const running = async (pid: string) =>
  (await runCommand([`/usr/bin/test`, `-d`, `/proc/${pid}`])).success

/** Starts what the engine would, through `env`, which this test may run, after checking it. */
const throughEnv: SpawnPiped = (command, options) => {
  expect([command, ...options.args]).toEqual([
    `timeout`,
    `--kill-after=5`,
    `20`,
    `codex`,
    `app-server`,
  ])
  expect(options.cwd).toBe(`/`)
  return new Deno.Command(ENV_BIN, {
    ...options,
    args: [command, ...options.args],
    stdin: `piped`,
    stdout: `piped`,
    stderr: `null`,
  }).spawn()
}

Deno.test(`the limits read runs codex app-server with its CODEX_HOME and no API key, and ends it all`, async () => {
  await inTempDir(async (home) => {
    const signIn = join(home, `.config/codex-personal`)
    await Deno.mkdir(signIn, { recursive: true })
    await Deno.writeTextFile(join(signIn, `auth.json`), `{}`)
    await Deno.writeTextFile(join(home, `codex`), FAKE_CODEX, { mode: 0o700 })
    // No real `codex` is on this PATH.
    const PATH = `${home}:/usr/bin:/bin`
    const env = { get: (name: string) => ({ HOME: home, PATH, OPENAI_API_KEY: `sk-fake` })[name] }
    await withApiKey(async () => {
      const read = await readRateLimits(() => codexAppServer(env, throughEnv)(`personal`))
      expect(read.success && read.output.reading.weekly?.percent).toBe(1)
    })
    const set = await Deno.readTextFile(join(signIn, `env`))
    expect(names(set).sort()).toEqual([`CODEX_HOME`, `HOME`, `PATH`])
    expect(set).toContain(`CODEX_HOME=${signIn}\n`)
    const pids = (await Deno.readTextFile(join(signIn, `pids`))).trim().split(` `)
    expect(pids).toHaveLength(2)
    // The launcher's own child is reaped by another process, so it may take a moment.
    for (const pid of pids) {
      for (let tries = 0; tries < 100 && await running(pid); tries++) await delay(20)
      expect(await running(pid)).toBe(false)
    }
  })
})

Deno.test(`the limits read of an account without a sign-in starts nothing`, async () => {
  await inTempDir(async (home) => {
    const env = { get: (name: string) => ({ HOME: home, PATH: `/usr/bin:/bin` })[name] }
    await expect(codexAppServer(env)(`personal`)).rejects.toThrow(`no sign-in`)
  })
})
