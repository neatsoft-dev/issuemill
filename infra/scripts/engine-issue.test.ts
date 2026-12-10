/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-issue.ts"

Deno.test(`the engine:issue task writes only /tmp, runs only gh and gitleaks and reads no env file`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:issue`].command.split(` `)
  expect(words.filter((word) => word.startsWith(`-`))).toEqual([...PERMISSIONS])
  expect([...PERMISSIONS]).toEqual([`--no-prompt`, `-W=/tmp`, `--allow-run=gh,gitleaks`])
})
