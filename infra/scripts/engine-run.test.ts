/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { engineEnv, PERMISSIONS, runsDir } from "./engine-run.ts"

const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })

Deno.test(`the engine:run task has the permissions the units' commands get`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:run`].command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
})

Deno.test(`runs live under ringmaster-next, never in the old instance's state`, () => {
  expect(runsDir(env({ HOME: `/home/me` }))).toBe(`/home/me/.local/state/ringmaster-next/runs`)
  expect(runsDir(env({ HOME: `/home/me`, ENGINE_RUNS_DIR: `/tmp/runs/` }))).toBe(`/tmp/runs`)
  for (const dir of [`/home/me/.local/state/agent-run`, `/home/me/.local/state/agent-run/x`]) {
    expect(() => runsDir(env({ HOME: `/home/me`, ENGINE_RUNS_DIR: dir }))).toThrow(`old instance`)
  }
  expect(() => runsDir(env({ ENGINE_RUNS_DIR: `runs` }))).toThrow(`absolute`)
  expect(() => runsDir(env({}))).toThrow(`absolute`)
})

Deno.test(`a unit gets where Postgres is, never its login`, () => {
  const passed = engineEnv(
    env({ HOME: `/h`, DB_HOST: `127.0.0.1`, DB_PORT: `5442`, DB_PASS: `p`, DB_USER: `u` }),
  )
  expect(Object.keys(passed).sort()).toEqual(
    [`DB_HOST`, `DB_PORT`, `ENGINE_ENV_FILE`, `ENGINE_RUNS_DIR`],
  )
})
