import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import type { CommandSpawner } from "@spy4x/platform/server/run-command"
import { scrubbedRun } from "../../libs/server/engine-queue/+lib.ts"
import { landGitHub, PERMISSIONS } from "./engine-land.ts"

Deno.test(`the engine:land task permissions match PERMISSIONS exactly`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const command = config.tasks[`engine:land`].command
  expect(command).toContain(
    `--env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod)`,
  )
  const words = command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`))
  expect(flags).toEqual([...PERMISSIONS])
  expect([...PERMISSIONS]).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT`,
    `-R=/tmp,$HOME/.local/state/issuemill/pins`,
    `-W=/tmp,$HOME/.local/state/issuemill/pins`,
    `--allow-run=gh,git,timeout,gitleaks`,
  ])
})

Deno.test(`engine:land scrubs DB_* from git, gitleaks and timeout and passes GH_TOKEN only to gh`, async () => {
  const install: Record<string, string> = {
    PATH: `/usr/bin:/bin`,
    HOME: `/home/engine`,
    DB_HOST: `127.0.0.1`,
    DB_PORT: `5442`,
    DB_USER: `engine`,
    DB_PASS: `db-pass`,
    DB_NAME: `engine`,
    GH_TOKEN: `gh-token`,
  }
  const env = { get: (name: string) => install[name] }
  const seen: { command: string; env: Record<string, string>; clearEnv?: boolean }[] = []
  const spawn: CommandSpawner = (command, options) => ({
    output() {
      seen.push({ command, env: options.env ?? {}, clearEnv: options.clearEnv })
      const stdout = command === `gh` ? `${`a`.repeat(40)}\n` : ``
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: new TextEncoder().encode(stdout),
        stderr: new Uint8Array(),
      })
    },
  })

  const github = landGitHub(env, spawn)
  expect(await github.branchTip(`acme/shop`, `feat/widget`)).toBe(`a`.repeat(40))

  const run = scrubbedRun(env, spawn)
  const signal = AbortSignal.timeout(5_000)
  await run([`git`, `status`], { signal })
  await run([`gitleaks`, `detect`], { signal })
  await run([`timeout`, `10s`, `deno`, `task`, `check:fast`], { signal })

  expect(seen.map(({ command }) => command)).toEqual([`gh`, `git`, `gitleaks`, `timeout`])
  const scrubbed = {
    PATH: `/usr/bin:/bin`,
    HOME: `/home/engine`,
    LANG: `en_US.UTF-8`,
    LC_ALL: `en_US.UTF-8`,
  }
  expect(seen[0].env).toEqual({ ...scrubbed, GH_TOKEN: `gh-token` })
  expect(seen[1].env).toEqual(scrubbed)
  expect(seen[2].env).toEqual(scrubbed)
  expect(seen[3].env).toEqual(scrubbed)
  expect(seen.map(({ clearEnv }) => clearEnv)).toEqual([true, true, true, true])
})
