import { expect } from "@std/expect"
import { ghCli, type GitHub } from "./github.ts"
import {
  GITHUB_READS,
  GITHUB_WRITES,
  notingGitHub,
  readOnlyGitHub,
  stoppingGitHub,
} from "./read-only.ts"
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

Deno.test(`a read-only GitHub turns into a string with Object.prototype's own methods`, () => {
  const github = readOnlyGitHub(ghCli(fakeGh().exec))
  expect(String(github)).toBe(`[object Object]`)
  expect(`${github}`).toBe(`[object Object]`)
  expect(github.valueOf()).toBe(github)
})

Deno.test(`a read-only GitHub still refuses a write inherited from a class prototype`, async () => {
  class ClassGitHub {
    viewIssue() {
      return Promise.resolve(`read`)
    }
    mergePull() {
      return Promise.resolve(`merged`)
    }
  }
  const github = readOnlyGitHub(new ClassGitHub() as unknown as GitHub)
  await expect(github.viewIssue(`acme/rostok#1`)).resolves.toBe(`read`)
  await expect(github.mergePull(`acme/rostok#1`, `abc`)).rejects.toThrow(
    `a dry run writes nothing to GitHub: mergePull`,
  )
})

Deno.test(`a read-only GitHub refuses an own toString that is not Object.prototype's`, async () => {
  const github = readOnlyGitHub(
    { ...ghCli(fakeGh().exec), toString: () => `written` } as unknown as GitHub,
  )
  const call = (github as unknown as { toString: () => unknown }).toString
  await expect(call()).rejects.toThrow(`a dry run writes nothing to GitHub: toString`)
})

/** A method of `github` by its name, callable with any arguments. */
const method = (github: GitHub, name: string) =>
  (github as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[name]

Deno.test(`a stopping GitHub passes reads and writes through while its signal has not aborted`, () => {
  const inner = ghCli(fakeGh().exec)
  const github = stoppingGitHub(inner, new AbortController().signal)
  for (const name of [...GITHUB_READS, ...GITHUB_WRITES]) expect(github[name]).toBe(inner[name])
})

Deno.test(`a stopping GitHub refuses every read once its signal aborted, and still writes`, async () => {
  const fake = fakeGh()
  const stop = new AbortController()
  const github = stoppingGitHub(ghCli(fake.exec), stop.signal)
  stop.abort()
  for (const name of GITHUB_READS) {
    await expect(method(github, name)(`acme/rostok`, 1, `x`)).rejects.toThrow(
      `the dispatcher is stopping: ${name} not read`,
    )
  }
  expect(fake.calls).toEqual([])
  await github.commentIssue(`acme/rostok#1`, `a comment`).catch(() => {})
  expect(fake.calls.length).toBe(1)
  expect(fake.calls[0].slice(0, 3)).toEqual([`gh`, `issue`, `comment`])
})

Deno.test(`a read-only GitHub is not thenable`, () => {
  const github = readOnlyGitHub(ghCli(fakeGh().exec))
  expect((github as unknown as { then?: unknown }).then).toBeUndefined()
})

for (
  const [what, name, rejection, notes] of [
    [`a read that answers`, `viewIssue`, null, []],
    [`a read that rejects`, `viewIssue`, `HTTP 502`, [false]],
    [`a merge GitHub refuses`, `mergePull`, `Pull Request is not mergeable`, [true]],
    [`a merge that fails on the network`, `mergePull`, `HTTP 502`, [false]],
    [`another write that rejects`, `commentPull`, `HTTP 502`, []],
  ] as const
) {
  Deno.test(`a noting GitHub notes ${notes.length ? `` : `nothing for `}${what}`, async () => {
    const error = rejection === null ? null : new Error(rejection)
    const call = () => error ? Promise.reject(error) : Promise.resolve(`answer`)
    const noted: boolean[] = []
    const github = notingGitHub({ [name]: call } as unknown as GitHub, (refused) => {
      noted.push(refused)
    })
    const got = await method(github, name)(`acme/rostok#1`).catch((thrown) => thrown)
    expect(got).toBe(error ?? `answer`)
    expect(noted).toEqual([...notes])
  })
}
