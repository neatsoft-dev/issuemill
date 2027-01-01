/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import type { CommandSpawner } from "@spy4x/platform/server/run-command"
import { main, PERMISSIONS, tempScan } from "./engine-issue.ts"

Deno.test(`gitleaks and gh get no DB_* variable from the install, and only gh gets GH_TOKEN`, async () => {
  const install: Record<string, string> = {
    PATH: `/usr/bin:/bin`,
    HOME: `/home/engine`,
    DB_HOST: `127.0.0.1`,
    DB_PORT: `5442`,
    DB_USER: `engine`,
    DB_PASS: `db-pass`,
    GH_TOKEN: `gh-token`,
  }
  const seen: { command: string; env: Record<string, string>; clearEnv?: boolean }[] = []
  const spawn: CommandSpawner = (command, options) => ({
    output() {
      seen.push({ command, env: options.env ?? {}, clearEnv: options.clearEnv })
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: new TextEncoder().encode(`https://github.com/o/r/issues/7#issuecomment-1\n`),
        stderr: new Uint8Array(),
      })
    },
  })
  const code = await main([`comment`, `7`, `-R`, `acme/issuemill`], {
    env: { get: (name) => install[name] },
    spawn,
    readStdin: () => Promise.resolve(new TextEncoder().encode(`<!-- agent -->\nA comment.\n`)),
  })
  expect(code).toBe(0)
  expect(seen.map(({ command }) => command)).toEqual([`gitleaks`, `gh`])
  const scrubbed = {
    PATH: `/usr/bin:/bin`,
    HOME: `/home/engine`,
    LANG: `en_US.UTF-8`,
    LC_ALL: `en_US.UTF-8`,
  }
  expect(seen[0].env).toEqual(scrubbed)
  expect(seen[1].env).toEqual({ ...scrubbed, GH_TOKEN: `gh-token` })
  expect(seen.map(({ clearEnv }) => clearEnv)).toEqual([true, true])
})

Deno.test(`the scan hands gitleaks a file in a /tmp folder of its own and the clean environment, and removes the folder`, async () => {
  for (const code of [0, 1]) {
    const seen: { command: string; path: string; env?: Record<string, string> }[] = []
    const scan = tempScan({ get: (name) => name === `DB_PASS` ? `db-pass` : undefined }, (
      command,
      options,
    ) => ({
      output() {
        seen.push({ command, path: options.args?.at(-1) ?? ``, env: options.env })
        return Promise.resolve({
          success: code === 0,
          code,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
        })
      },
    }))
    expect(await scan(`a text`)).toBe(code === 0)
    expect(seen.map(({ command }) => command)).toEqual([`gitleaks`])
    expect(Object.values(seen[0].env ?? {})).not.toContain(`db-pass`)
    const folder = seen[0].path.slice(0, seen[0].path.lastIndexOf(`/`))
    expect(folder).toMatch(/^\/tmp\/./)
    await expect(Deno.remove(folder)).rejects.toThrow(Deno.errors.NotFound)
  }
})

Deno.test(`the engine:issue task loads the install, reaches no network, writes only /tmp and runs only gh and gitleaks`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const command = config.tasks[`engine:issue`].command
  expect(command).toContain(
    `--env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod)`,
  )
  const words = command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  expect(words.filter((word) => word.startsWith(`-`))).toEqual([...PERMISSIONS])
  expect([...PERMISSIONS]).toEqual([
    `--no-prompt`,
    `-E`,
    `-W=/tmp`,
    `--allow-run=gh,gitleaks`,
  ])
})
