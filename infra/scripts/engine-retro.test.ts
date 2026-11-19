/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-retro.ts"
import { RETRO_TEMPLATE, SHADOW_COMMANDS } from "../../libs/server/engine-lessons/retro.ts"

Deno.test(`the engine:retro task reaches only Postgres, runs no program and writes no file`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:retro`].command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags).toEqual([`--no-prompt`, `-E`, `-N=$DB_HOST:$DB_PORT`, `-R`])
})

Deno.test(`the retro unit reads this repository's brief, which names only tasks defined here`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/ringmaster-next-engine-retro.service`)
  const dir = unit.match(/^Environment=ENGINE_BRIEFS_DIR=%h\/apps\/ringmaster-next\/(.+)$/m)?.[1]
  expect(dir).toBe(`libs/server/engine-lessons`)
  const brief = await Deno.readTextFile(`${dir}/${RETRO_TEMPLATE}`)
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as { tasks: Record<string, unknown> }
  const tasks = [...`${brief}\n${SHADOW_COMMANDS}`.matchAll(/deno task ([\w:-]+)/g)].map((m) => m[1])
  expect(tasks.length).toBeGreaterThan(0)
  expect(tasks.filter((task) => !(task in config.tasks))).toEqual([])
  // The old engine's commands and database, which this engine does not have.
  for (const old of [/(^|[^:])agent-run (gh-post|experiment|report|lesson)/m, /sqlite3/, /\bv_\w+/]) {
    expect(brief).not.toMatch(old)
  }
})
