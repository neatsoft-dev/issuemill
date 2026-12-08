import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { Exec } from "@server/engine-queue/github.ts"
import { OBSTACLES_MAX, readObstacles } from "./obstacles.ts"

/** An `Exec` that prints `stdout` and exits with 0, or fails when `success` is false. */
const answering = (stdout: string, success = true): Exec => () =>
  Promise.resolve({ success, code: success ? 0 : 1, stdout, stderr: `` })

const issue = (repo: string | null, number: number, title = `t`) => ({
  repository: repo === null ? null : { nameWithOwner: repo },
  number,
  title,
})

Deno.test(`the open p1-tooling issues of every acme repository are read and sorted`, async () => {
  const calls: string[][] = []
  const exec: Exec = (argv) => {
    calls.push(argv)
    return answering(JSON.stringify([
      issue(`spy4x/seed`, 10),
      issue(`spy4x/seed`, 9, `Slow`),
      issue(`acme/dotfiles`, 1),
    ]))(argv, { signal: new AbortController().signal })
  }
  expect(await readObstacles(exec)).toEqual([
    { issue: `acme/dotfiles#1`, title: `t` },
    { issue: `spy4x/seed#9`, title: `Slow` },
    { issue: `spy4x/seed#10`, title: `t` },
  ])
  expect(calls).toEqual([[
    `gh`,
    `search`,
    `issues`,
    `--owner`,
    `acme`,
    `--label`,
    `p1-tooling`,
    `--state`,
    `open`,
    `--json`,
    `repository,number,title`,
    `--limit`,
    `101`,
  ]])
})

Deno.test(`an issue with no repository or a malformed one is skipped`, async () => {
  const found = [issue(null, 1), issue(`not a repo`, 2), issue(`spy4x/seed`, 3)]
  expect(await readObstacles(answering(JSON.stringify(found)))).toEqual([
    { issue: `spy4x/seed#3`, title: `t` },
  ])
})

Deno.test(`gh failing, printing no JSON or another shape reads as unreadable`, async () => {
  expect(await readObstacles(answering(`[]`, false))).toBeNull()
  expect(await readObstacles(answering(`not json`))).toBeNull()
  expect(await readObstacles(answering(JSON.stringify([{ number: `1`, title: `t` }])))).toBeNull()
  expect(await readObstacles(answering(JSON.stringify({ items: [] })))).toBeNull()
  const many = Array.from({ length: OBSTACLES_MAX + 2 }, (_, n) => issue(`spy4x/seed`, n + 1))
  expect(await readObstacles(answering(JSON.stringify(many)))).toBeNull()
  expect(await readObstacles(() => Promise.reject(new Error(`no gh`)))).toBeNull()
})

Deno.test(`one issue past the limit is kept, so the digest can say the list was cut`, async () => {
  const many = Array.from({ length: OBSTACLES_MAX + 1 }, (_, n) => issue(`spy4x/seed`, n + 1))
  expect(await readObstacles(answering(JSON.stringify(many)))).toHaveLength(OBSTACLES_MAX + 1)
})

Deno.test(`gh that does not answer is stopped at the deadline and reads as unreadable`, async () => {
  const hanging: Exec = (_argv, { signal }) =>
    new Promise((resolve) => {
      signal.addEventListener(`abort`, () =>
        resolve({ success: false, code: -1, stdout: ``, stderr: `aborted` }))
    })
  expect(await readObstacles(hanging, 10)).toBeNull()
})
