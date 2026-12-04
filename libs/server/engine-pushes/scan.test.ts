/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { gitleaksScan, type ScanDeps } from "./scan.ts"

/** Scan deps over a map of files; `answer` is what the fake `gitleaks` does. */
function world(answer: (argv: string[], signal: AbortSignal) => Promise<RunCommandResult>) {
  const files = new Map<string, string>()
  const seen: { argv: string[]; text: string | undefined }[] = []
  const deps: ScanDeps = {
    dir: `/state/runs`,
    writePrivate: (path, text) => Promise.resolve(void files.set(path, text)),
    remove: (path) => Promise.resolve(void files.delete(path)),
    exec(argv, signal) {
      seen.push({ argv, text: files.get(argv.at(-1)!) })
      return answer(argv, signal)
    },
  }
  return { deps, files, seen }
}

const exit = (code: number) =>
  Promise.resolve({ success: code === 0, code, stdout: ``, stderr: `` } as RunCommandResult)

Deno.test(`a clean text passes, scanned from a file in the engine's folder that is then removed`, async () => {
  const w = world(() => exit(0))
  expect(await gitleaksScan(w.deps)(`title\nbody`)).toBe(true)
  const [{ argv, text }] = w.seen
  expect(argv.slice(0, -1)).toEqual(
    [`gitleaks`, `detect`, `--no-git`, `--no-banner`, `--exit-code`, `1`, `--source`],
  )
  expect(argv.at(-1)).toMatch(/^\/state\/runs\/push-[0-9a-f-]{36}\.txt$/)
  expect(text).toBe(`title\nbody`)
  expect(w.files.size).toBe(0)
})

Deno.test(`a finding, a missing binary, a timeout or an unwritable file all hold the text`, async () => {
  expect(await gitleaksScan(world(() => exit(1)).deps)(`x`)).toBe(false)
  expect(await gitleaksScan(world(() => Promise.reject(new Error(`ENOENT`))).deps)(`x`)).toBe(false)
  const slow = world((_argv, signal) =>
    new Promise((resolve) => signal.addEventListener(`abort`, () => resolve(exit(143))))
  )
  expect(await gitleaksScan({ ...slow.deps, timeoutMs: 10 })(`x`)).toBe(false)
  expect(slow.files.size).toBe(0)
  const readOnly = world(() => exit(0))
  readOnly.deps.writePrivate = () => Promise.reject(new Error(`EACCES`))
  expect(await gitleaksScan(readOnly.deps)(`x`)).toBe(false)
  expect(readOnly.seen).toEqual([])
})
