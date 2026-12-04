import { expect } from "@std/expect"
import { ghCli, type GitHub } from "./github.ts"
import { GITHUB_WRITES, readOnlyGitHub } from "./read-only.ts"
import { fakeGh } from "./testing/fake-gh.ts"

Deno.test(`a read-only GitHub refuses every write before it runs gh`, async () => {
  const fake = fakeGh()
  const github = readOnlyGitHub(ghCli(fake.exec))
  for (const name of GITHUB_WRITES) {
    const write = github[name] as (...args: unknown[]) => Promise<unknown>
    await expect(write(`spy4x/rostok`, 1, `x`)).rejects.toThrow(
      `a dry run writes nothing to GitHub: ${name}`,
    )
  }
  expect(fake.calls).toEqual([])
})

Deno.test(`a read-only GitHub passes reads through to gh`, async () => {
  const fake = fakeGh()
  const inner = ghCli(fake.exec)
  const github: GitHub = readOnlyGitHub(inner)
  expect(github.listIssues).toBe(inner.listIssues)
  expect(github.viewIssue).toBe(inner.viewIssue)
})
