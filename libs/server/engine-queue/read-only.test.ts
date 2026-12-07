import { expect } from "@std/expect"
import { ghCli, type GitHub } from "./github.ts"
import { GITHUB_READS, GITHUB_WRITES, readOnlyGitHub } from "./read-only.ts"
import { fakeGh } from "./testing/fake-gh.ts"

const reads = new Set<string>(GITHUB_READS)
const writes = new Set<string>(GITHUB_WRITES)

Deno.test(`every method ghCli builds is listed as exactly one of a read or a write`, () => {
  const names = Object.keys(ghCli(fakeGh().exec))
  expect(names.length).toBeGreaterThan(0)
  for (const name of names) {
    expect({ name, listed: Number(reads.has(name)) + Number(writes.has(name)) })
      .toEqual({ name, listed: 1 })
  }
})

Deno.test(`a read-only GitHub refuses every method off the read list before it runs gh`, async () => {
  const fake = fakeGh()
  const inner = ghCli(fake.exec)
  const github = readOnlyGitHub({ ...inner, newWrite: () => Promise.resolve() } as GitHub)
  const refused = [...Object.keys(inner).filter((name) => !reads.has(name)), `newWrite`]
  expect(refused.length).toBeGreaterThan(1)
  for (const name of refused) {
    const call = (github as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[
      name
    ]
    await expect(call(`acme/rostok`, 1, `x`)).rejects.toThrow(
      `a dry run writes nothing to GitHub: ${name}`,
    )
  }
  expect(fake.calls).toEqual([])
})

Deno.test(`a read-only GitHub passes every read through to gh`, () => {
  const inner = ghCli(fakeGh().exec)
  const github = readOnlyGitHub(inner)
  for (const name of GITHUB_READS) expect(github[name]).toBe(inner[name])
})

Deno.test(`a read-only GitHub is not thenable`, () => {
  const github = readOnlyGitHub(ghCli(fakeGh().exec))
  expect((github as unknown as { then?: unknown }).then).toBeUndefined()
})
