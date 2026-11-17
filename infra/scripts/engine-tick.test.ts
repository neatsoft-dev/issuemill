/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-tick.ts"

Deno.test(`the engine:tick task may run gh and no other program`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:tick`].command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags.filter((flag) => flag.startsWith(`--allow-run`) || flag.startsWith(`-A`))).toEqual([
    `--allow-run=gh`,
  ])
})
