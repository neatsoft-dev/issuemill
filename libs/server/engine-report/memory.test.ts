/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type { Exec } from "@server/engine-queue/github.ts"
import { memoryDir, readMemory } from "./memory.ts"

const DIR = `/home/owner/sync/code/ai-memory`

/** A fake `git` answering by subcommand: `[success, stdout]`, success with no output when unset. */
function git(answers: Record<string, [boolean, string]>, calls: string[][] = []): Exec {
  return (argv) => {
    calls.push(argv)
    const [success, stdout] = answers[argv[3]] ?? [true, ``]
    return Promise.resolve({ success, code: success ? 0 : 1, stdout, stderr: `` })
  }
}

Deno.test(`the memory checkout's uncommitted changes and commits behind are counted`, async () => {
  const calls: string[][] = []
  const exec = git(
    { status: [true, ` M TASKS.md\n?? notes.md\n`], "rev-list": [true, `3\n`] },
    calls,
  )
  expect(await readMemory(exec, DIR)).toEqual({ dirty: 2, behind: 3 })
  expect(calls).toEqual([
    [`git`, `-C`, DIR, `fetch`, `-q`, `origin`, `main`],
    [`git`, `-C`, DIR, `status`, `--porcelain`],
    [`git`, `-C`, DIR, `rev-list`, `--count`, `HEAD..origin/main`],
  ])
})

Deno.test(`a failed fetch still counts against the last known origin/main`, async () => {
  const exec = git({ fetch: [false, ``], "rev-list": [true, `0`] })
  expect(await readMemory(exec, DIR)).toEqual({ dirty: 0, behind: 0 })
})

Deno.test(`a checkout git cannot read answers null`, async () => {
  expect(await readMemory(git({ status: [false, ``], "rev-list": [true, `0`] }), DIR)).toBeNull()
  expect(await readMemory(git({ "rev-list": [true, `fatal`] }), DIR)).toBeNull()
  expect(await readMemory(() => Promise.reject(new Error(`no git`)), DIR)).toBeNull()
})

Deno.test(`the memory checkout is ENGINE_MEMORY_DIR or the one under HOME, and absolute`, () => {
  const env = (vars: Record<string, string>) => ({ get: (name: string) => vars[name] })
  expect(memoryDir(env({ HOME: `/home/owner` }))).toBe(DIR)
  expect(memoryDir(env({ HOME: `/home/owner`, ENGINE_MEMORY_DIR: `/m/` }))).toBe(`/m`)
  expect(() => memoryDir(env({}))).toThrow(`must be absolute`)
  expect(() => memoryDir(env({ ENGINE_MEMORY_DIR: `ai-memory` }))).toThrow(`must be absolute`)
})
