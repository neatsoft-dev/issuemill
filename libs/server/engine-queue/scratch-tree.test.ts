import { expect } from "@std/expect"
import type { CommandSpawner, SpawnOptions } from "@spy4x/platform/server/run-command"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { join } from "@std/path"
import { clearScratchTrees } from "./scratch-leftovers.ts"
import {
  inScratchTree,
  runtimeScratchFiles,
  scratchEnv,
  type ScratchPorts,
  scratchRoot,
  scrubbedRun,
  settleBunLock,
  stepsOf,
  StepStop,
  type TreeSpec,
} from "./scratch-tree.ts"

/** Ports over real files in a temporary home, with every command answering success unrun. */
async function withPorts(test: (ports: ScratchPorts, temps: () => Promise<string[]>) => unknown) {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `code`) })
  const ports: ScratchPorts = {
    run: () => Promise.resolve({ success: true, code: 0, stdout: ``, stderr: `` }),
    files: runtimeScratchFiles,
    home,
  }
  try {
    await test(
      ports,
      async () => (await runtimeScratchFiles.readDir(scratchRoot(home))).map((entry) => entry.name),
    )
  } finally {
    await Deno.remove(home, { recursive: true })
  }
}

const SPEC: TreeSpec = { repo: `o/shop`, fetch: [], refs: [], at: `HEAD`, fetchStep: `fetching` }

Deno.test(`the folder of running work is kept from the clearing, and removed after the work`, async () => {
  await withPorts(async (ports, temps) => {
    const lines = await inScratchTree(
      ports,
      stepsOf(ports.run),
      SPEC,
      () => clearScratchTrees(ports),
    )
    expect(lines).toEqual([expect.stringMatching(/^kept the scratch folder .*: a live process/)])
    expect(await temps()).toEqual([])
  })
})

Deno.test(`a lock that fails stops the work and still removes the folder`, async () => {
  await withPorts(async (ports, temps) => {
    const held = () => Promise.resolve(null)
    const thrown = () => Promise.reject(new Error(`no locks here`))
    for (const [lock, reason] of [[held, /another process/], [thrown, /no locks here/]] as const) {
      let worked = false
      const work = () => Promise.resolve(worked = true)
      const files = { ...ports.files, lock }
      await expect(inScratchTree({ ...ports, files }, stepsOf(ports.run), SPEC, work))
        .rejects.toThrow(reason)
      expect(worked).toBe(false)
      expect(await temps()).toEqual([])
    }
  })
})

/** The dispatcher's environment as the unit and its env file give it, values made up. */
const DISPATCHER: Record<string, string> = {
  PATH: `/usr/bin:/bin`,
  HOME: `/home/engine`,
  USER: `engine`,
  XDG_RUNTIME_DIR: `/run/user/1000`,
  DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/1000/bus`,
  DB_HOST: `127.0.0.1`,
  DB_PORT: `5442`,
  DB_USER: `engine`,
  DB_PASS: `db-pass`,
  GH_TOKEN: `gh-token`,
  STRIPE_SECRET_KEY: `stripe-key`,
  SSH_AUTH_SOCK: `/run/user/1000/ssh-agent`,
  LANG: `ru_RU.UTF-8`,
}
const env = { get: (name: string) => DISPATCHER[name] }

/** The env each spawned child was handed, and `clearEnv`: without it the child inherits more. */
function recording() {
  const seen: Record<string, string>[] = []
  const cleared: unknown[] = []
  const spawn: CommandSpawner = (_command, options: SpawnOptions) => ({
    output() {
      seen.push(options.env ?? {})
      cleared.push(options.clearEnv)
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
      })
    },
  })
  return { spawn, seen, cleared }
}

const KEPT = {
  PATH: `/usr/bin:/bin`,
  HOME: `/home/engine`,
  USER: `engine`,
  XDG_RUNTIME_DIR: `/run/user/1000`,
  DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/1000/bus`,
  LANG: `en_US.UTF-8`,
  LC_ALL: `en_US.UTF-8`,
}

Deno.test(`a push, its hook and deno install see a lead run's variables and no DB_* or token`, async () => {
  const { spawn, seen, cleared } = recording()
  const run = scrubbedRun(env, spawn)
  const signal = AbortSignal.timeout(1000)
  await run([`timeout`, `5s`, `git`, `-C`, `/tmp/tree`, `push`, `origin`, `HEAD:refs/heads/x`], {
    signal,
  })
  await run([`deno`, `install`], { signal, cwd: `/tmp/tree` })
  await run([`git`, `fetch`, `origin`], { signal })
  expect(seen).toEqual([KEPT, KEPT, KEPT])
  expect(cleared).toEqual([true, true, true])
})

Deno.test(`a gh read gets GH_TOKEN as well, and still no DB_* variable`, async () => {
  const { spawn, seen } = recording()
  await scrubbedRun(env, spawn)([`gh`, `api`, `repos/o/r`], { signal: AbortSignal.timeout(1000) })
  expect(seen).toEqual([{ ...KEPT, GH_TOKEN: `gh-token` }])
})

Deno.test(`an unset kept variable is left out, not handed as empty`, () => {
  const only = { get: (name: string) => (name === `HOME` ? `/home/engine` : undefined) }
  expect(scratchEnv(only, [`gh`, `api`])).toEqual({
    HOME: `/home/engine`,
    LANG: `en_US.UTF-8`,
    LC_ALL: `en_US.UTF-8`,
  })
})

Deno.test(`a bun command gets BUN_INSTALL_CACHE_DIR directly and under timeout, and other tools do not`, () => {
  const cache = join(`/home/engine`, `.bun`, `install`, `cache`)
  expect(scratchEnv(env, [`bun`, `install`])).toEqual({ ...KEPT, BUN_INSTALL_CACHE_DIR: cache })
  expect(scratchEnv(env, [`timeout`, `--kill-after=5s`, `600s`, `bun`, `install`])).toEqual({
    ...KEPT,
    BUN_INSTALL_CACHE_DIR: cache,
  })
  expect(scratchEnv(env, [`timeout`, `-k`, `5s`, `600s`, `bun`, `run`, `unlink`])).toEqual({
    ...KEPT,
    BUN_INSTALL_CACHE_DIR: cache,
  })
  const noHome = { get: (name: string) => (name === `PATH` ? `/usr/bin` : undefined) }
  expect(scratchEnv(noHome, [`bun`, `install`])).toEqual({
    PATH: `/usr/bin`,
    LANG: `en_US.UTF-8`,
    LC_ALL: `en_US.UTF-8`,
    BUN_INSTALL_CACHE_DIR: `/tmp/bun-install-cache`,
  })
  expect(scratchEnv(env, [`deno`, `install`]).BUN_INSTALL_CACHE_DIR).toBeUndefined()
  expect(scratchEnv(env, [`git`, `status`]).BUN_INSTALL_CACHE_DIR).toBeUndefined()
  expect(scratchEnv(env, [`gh`, `api`]).BUN_INSTALL_CACHE_DIR).toBeUndefined()
})

Deno.test(`a failed step's reason holds no part of a hidden branch name, however two overlap`, async () => {
  for (
    const [head, base] of [
      [`feat/x`, `feat/x-gone`],
      [`refs/heads/release`, `release-gone`],
      [`gone-release`, `release/gone`],
    ]
  ) {
    for (const name of [head, base]) {
      const stderr = `fatal: couldn't find remote ref refs/heads/${name}`
      const steps = stepsOf(() =>
        Promise.resolve({ success: false, code: 128, stdout: ``, stderr })
      )
      steps.hide(head)
      steps.hide(base)
      await expect(steps.step(`fetching`, [`git`])).rejects.toThrow(
        /^fetching failed: fatal: couldn't find remote ref <branch>$/,
      )
    }
  }
})

Deno.test(`a hidden branch name cut by the length limit leaves no part of it`, async () => {
  const stderr = `${`gone`.repeat(60)} ${`x `.repeat(100)}`
  const steps = stepsOf(() => Promise.resolve({ success: false, code: 1, stdout: ``, stderr }))
  steps.hide(`gone`.repeat(60))
  await expect(steps.step(`fetching`, [`git`])).rejects.toThrow(/^fetching failed: [^g]*$/)
})

Deno.test(`settleBunLock stops on the first round when bun install removes bun.lock`, () =>
  withPorts(async (ports) => {
    const dir = join(ports.home, `tree`)
    await Deno.mkdir(dir, { recursive: true })
    await Deno.writeTextFile(join(dir, `bun.lock`), `{}\n`)
    let runs = 0
    const steps = stepsOf(async () => {
      runs++
      await Deno.remove(join(dir, `bun.lock`))
      return { success: true, code: 0, stdout: ``, stderr: `` }
    })
    await expect(settleBunLock(ports, steps, dir)).rejects.toThrow(StepStop)
    expect(runs).toBe(1)
  }))
