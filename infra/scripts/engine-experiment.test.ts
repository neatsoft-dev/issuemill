/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS, tmpParent } from "./engine-experiment.ts"

Deno.test(`the engine:experiment task runs only git and gh and reaches no network itself`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const flags = config.tasks[`engine:experiment`].command.replace(/--env-file=\$\(.*?\) /, ``)
    .split(` `).filter((w) => w.startsWith(`-`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags).toEqual([`--no-prompt`, `-E`, `-R`, `-W`, `--allow-run=git,gh`])
})

Deno.test(`the temporary folder goes in TMPDIR or /tmp, never a relative path`, () => {
  const env = (vars: Record<string, string>) => ({ get: (name: string) => vars[name] })
  expect(tmpParent(env({}))).toBe(`/tmp`)
  expect(tmpParent(env({ TMPDIR: `/run/user/1000/` }))).toBe(`/run/user/1000`)
  expect(() => tmpParent(env({ TMPDIR: `tmp` }))).toThrow(`TMPDIR must be absolute`)
})
