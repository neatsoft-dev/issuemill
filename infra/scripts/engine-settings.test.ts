/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-settings.ts"

Deno.test(`the engine:settings task reaches only Postgres, runs no program and touches no file`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:settings`].command.replace(/--env-file=\$\(.*?\) /, ``)
    .split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags).toEqual([`--no-prompt`, `-E`, `-N=$DB_HOST:$DB_PORT`])
})
