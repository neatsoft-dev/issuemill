/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { EnvReader } from "@spy4x/platform/server/process"
import { RunMode } from "@domain/engine"
import { readRunEnv } from "./lifecycle.ts"

const VALUES: Record<string, string> = {
  DB_HOST: `127.0.0.1`,
  DB_PORT: `5442`,
  HOME: `/home/test`,
  PATH: `/opt/engine/bin:/usr/bin`,
}
const env = { get: (name: string) => VALUES[name] } as EnvReader

Deno.test(`a read run gets the database address and the gh shim first on PATH`, () => {
  expect(readRunEnv(env, RunMode.Read)).toEqual({
    DB_HOST: `127.0.0.1`,
    DB_PORT: `5442`,
    PATH: `/home/test/.claude/mods/harness-rules/bin:/opt/engine/bin:/usr/bin`,
  })
})

for (const mode of [RunMode.Write, RunMode.Lead, RunMode.Plan]) {
  Deno.test(`a ${RunMode[mode]} run gets neither`, () => {
    expect(readRunEnv(env, mode)).toEqual({})
  })
}
