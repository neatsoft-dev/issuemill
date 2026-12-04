/// <reference lib="deno.ns" />
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { Exec } from "@server/engine-queue/github.ts"
import { memoryDir, readMemory } from "./memory.ts"

const DIR = `/home/u/sync/code/memory`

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

Deno.test(`the memory checkout is the installation's`, () => {
  expect(memoryDir()).toBe(TEST_INSTALL.memoryDir)
})
