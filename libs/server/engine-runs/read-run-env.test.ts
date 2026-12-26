import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { EnvReader } from "@spy4x/platform/server/process"
import { Provider, RunMode } from "@domain/engine"
import { agentOf } from "./agent.ts"
import { childEnv, readRunEnv } from "./lifecycle.ts"
import type { Run } from "./run.ts"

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

const BATCH = `batch design ${`a`.repeat(40)} ${`b`.repeat(40)}`
const CACHE = `DISABLE_PROMPT_CACHING`
const cacheSetting = (provider: Provider, mode: RunMode, name: string) => {
  const run = { id: `run`, provider, mode, name } as Run
  const paths = { dir: `/runs/x`, stopFlag: `/runs/x/stop`, messages: `/runs/x/messages` }
  return childEnv(env, run, agentOf(run), `/home/test/sign-in`, paths)[CACHE]
}

const READERS = {
  "design reader": BATCH,
  "code reader": BATCH.replace(`design`, `code`),
  "second run with files": `${BATCH} files`,
}

for (const [reader, name] of Object.entries(READERS)) {
  Deno.test(`#2342 a Claude batch ${reader} writes no prompt cache`, () => {
    expect(cacheSetting(Provider.Claude, RunMode.Read, name)).toBe(`1`)
  })
}

Deno.test(`#2342 every other run keeps the prompt cache`, () => {
  expect(cacheSetting(Provider.Claude, RunMode.Read, `digest summary`)).toBeUndefined()
  expect(cacheSetting(Provider.Claude, RunMode.Write, BATCH)).toBeUndefined()
  expect(cacheSetting(Provider.Codex, RunMode.Read, BATCH)).toBeUndefined()
  expect(cacheSetting(Provider.Antigravity, RunMode.Read, BATCH)).toBeUndefined()
})
