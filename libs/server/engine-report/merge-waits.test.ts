import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { Exec } from "@server/engine-queue/github.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { readMergeWaits } from "./merge-waits.ts"

const HEAD = `a`.repeat(40)
const OLD = `b`.repeat(40)
const SINCE = new Date(`2026-11-10T09:00:00.123Z`)
const NOW = new Date(`2026-11-11T09:00:00.456Z`)
const MERGED = `2026-11-11T08:00:00Z`
const MINUTE = 60_000

/** A comment written `minutes` before the merge. */
const comment = (
  body: string,
  minutes: number,
  author: { __typename: string; login: string } | null = { __typename: `User`, login: `acme` },
) => ({
  author,
  body,
  createdAt: new Date(Date.parse(MERGED) - minutes * MINUTE).toISOString(),
})

const passed = (minutes: number, head = HEAD) =>
  comment(`<!-- agent -->\nGate passed.\n<!-- gate-passed ${head} -->`, minutes)

const pull = (comments: unknown[], over: Record<string, unknown> = {}) => ({
  title: `feat: thing`,
  headRefName: `feat/thing`,
  headRefOid: HEAD,
  mergedAt: MERGED,
  repository: { nameWithOwner: `acme/shop` },
  comments: { nodes: comments },
  ...over,
})

const page = (nodes: unknown[], issueCount = nodes.length) => ({
  data: { search: { issueCount, pageInfo: { hasNextPage: false, endCursor: `x` }, nodes } },
})

const answering = (stdout: string, success = true): Exec => () =>
  Promise.resolve({ success, code: success ? 0 : 1, stdout, stderr: `` })

const read = (...pages: unknown[]) => readMergeWaits(answering(JSON.stringify(pages)), SINCE, NOW)

const one = (...comments: unknown[]) => read(page([pull(comments)]))

const gatedAfter = (minutes: number) => [{
  repo: `acme/shop`,
  merged: 1,
  gated: 1,
  medianMs: minutes * MINUTE,
  p90Ms: minutes * MINUTE,
}]

const NOT_GATED = [{ repo: `acme/shop`, merged: 1, gated: 0, medianMs: null, p90Ms: null }]

Deno.test(`one paginated search asks for the owner's PRs merged in the window`, async () => {
  const calls: string[][] = []
  const exec: Exec = (argv, options) => {
    calls.push(argv)
    return answering(JSON.stringify([page([])]))(argv, options)
  }
  await readMergeWaits(exec, SINCE, NOW)
  expect(calls.map((argv) => argv.slice(0, 5))).toEqual([
    [`gh`, `api`, `graphql`, `--paginate`, `--slurp`],
  ])
  const [, query, , search] = calls[0].slice(5)
  expect(query).toContain(`$endCursor:String`)
  expect(query).toContain(`after:$endCursor`)
  expect(search).toBe(
    `q=is:pr is:merged author:acme user:acme merged:2026-11-10T09:00:00Z..2026-11-11T09:00:00Z`,
  )
})

Deno.test(`with mapped checkouts the search is not held to the owner's repositories`, async () => {
  const calls: string[][] = []
  const exec: Exec = (argv, options) => {
    calls.push(argv)
    return answering(JSON.stringify([page([])]))(argv, options)
  }
  setInstall({
    ...TEST_INSTALL,
    checkouts: new Map([[`shop`, { repo: `other/shop`, folder: `shop` }]]),
  })
  try {
    await readMergeWaits(exec, SINCE, NOW)
  } finally {
    setInstall(TEST_INSTALL)
  }
  expect(calls[0].at(-1)).toBe(
    `q=is:pr is:merged author:acme merged:2026-11-10T09:00:00Z..2026-11-11T09:00:00Z`,
  )
})

Deno.test(`a wait runs from the gate comment of the merged head to the merge`, async () => {
  expect(await one(passed(30))).toEqual(gatedAfter(30))
})

Deno.test(`a new head after the gate counts from the gate of the merged head`, async () => {
  expect(await one(passed(300, OLD), passed(20))).toEqual(gatedAfter(20))
})

Deno.test(`a gate on an old head only leaves the PR merged and not gated`, async () => {
  expect(await one(passed(300, OLD))).toEqual(NOT_GATED)
})

Deno.test(`of two gate comments for the merged head the first counts`, async () => {
  expect(await one(passed(50), passed(10))).toEqual(gatedAfter(50))
})

Deno.test(`only the owner's own agent comment gates a PR`, async () => {
  const body = `<!-- agent -->\n<!-- gate-passed ${HEAD} -->`
  for (
    const other of [
      comment(body, 30, { __typename: `User`, login: `mallory` }),
      comment(body, 30, { __typename: `Bot`, login: `acme` }),
      comment(`<!-- gate-passed ${HEAD} -->`, 30),
      comment(body, 30, null),
    ]
  ) expect(await one(other)).toEqual(NOT_GATED)
})

Deno.test(`a gate comment written after the merge gates nothing`, async () => {
  expect(await one(passed(-5))).toEqual(NOT_GATED)
})

Deno.test(`a batch PR is not counted and its member PRs are`, async () => {
  expect(
    await read(page([
      pull([passed(1)], { title: `[Batch] two fixes` }),
      pull([passed(2)], { headRefName: `batch/two-fixes` }),
      pull([passed(30)]),
    ])),
  ).toEqual(gatedAfter(30))
  // A repository whose only merge is a batch has no merge to count, so it takes no line.
  expect(await read(page([pull([], { title: `[Batch] two fixes` })]))).toEqual([])
})

Deno.test(`the median and 90th percentile are right for odd, even and single counts`, async () => {
  const of = (minutes: number[]) => read(page(minutes.map((m) => pull([passed(m)]))))
  expect((await of([50, 10, 30, 20, 40]))?.[0]).toMatchObject({
    medianMs: 30 * MINUTE,
    p90Ms: 46 * MINUTE,
  })
  expect((await of([40, 10, 30, 20]))?.[0]).toMatchObject({
    medianMs: 25 * MINUTE,
    p90Ms: 37 * MINUTE,
  })
  expect(await of([7])).toEqual(gatedAfter(7))
})

Deno.test(`PRs of two pages are both counted, the busiest repository first`, async () => {
  const at = (repo: string) => pull([], { repository: { nameWithOwner: repo } })
  const waits = await read(
    page([at(`acme/zoo`), at(`acme/b`)], 4),
    page([at(`acme/zoo`), at(`acme/a`)], 4),
  )
  expect(waits?.map((w) => [w.repo, w.merged])).toEqual([
    [`acme/zoo`, 2],
    [`acme/a`, 1],
    [`acme/b`, 1],
  ])
})

Deno.test(`a repository that is not the owner's is left out`, async () => {
  const theirs = pull([passed(5)], { repository: { nameWithOwner: `mallory/shop` } })
  expect(await read(page([theirs, pull([passed(30)])]))).toEqual(gatedAfter(30))
})

Deno.test(`no merge in the window gives an empty list`, async () => {
  expect(await read(page([]))).toEqual([])
})

Deno.test(`a search GitHub cuts at 1,000 results gives no partial count`, async () => {
  expect(await read(page([pull([])], 1001))).toBeNull()
  const full = await read(page(Array.from({ length: 1000 }, () => pull([]))))
  expect(full).toEqual([{ ...NOT_GATED[0], merged: 1000 }])
})

Deno.test(`a search that returns fewer PRs than it counted gives no partial count`, async () => {
  expect(await read(page([pull([])], 2))).toBeNull()
  expect(await read(page([pull([])], 3), page([pull([])], 3))).toBeNull()
  expect(await read()).toBeNull()
})

Deno.test(`a gh that fails, prints no JSON or answers another shape gives null`, async () => {
  const of = (exec: Exec) => readMergeWaits(exec, SINCE, NOW)
  const good = JSON.stringify([page([pull([])])])
  expect(await of(answering(good, false))).toBeNull()
  expect(await of(answering(`no`))).toBeNull()
  expect(await of(answering(`{}`))).toBeNull()
  expect(await of(answering(JSON.stringify([{ ...page([]), errors: [{}] }])))).toBeNull()
  expect(await of(() => Promise.reject(new Error(`gone`)))).toBeNull()
})

Deno.test(`a gh that outlasts its deadline is stopped and gives null`, async () => {
  const hanging: Exec = (_, { signal }) =>
    new Promise((_, reject) => signal.addEventListener(`abort`, () => reject(signal.reason)))
  // A reader that ignores the deadline would leave this promise pending and fail the test.
  expect(await readMergeWaits(hanging, SINCE, NOW, 1)).toBeNull()
})
