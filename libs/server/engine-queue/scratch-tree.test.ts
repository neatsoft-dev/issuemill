import { expect } from "@std/expect"
import type { CommandSpawner, SpawnOptions } from "@spy4x/platform/server/run-command"
import { scratchEnv, scrubbedRun, stepsOf } from "./scratch-tree.ts"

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
