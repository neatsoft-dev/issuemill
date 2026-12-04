/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { KINDS } from "./cli.ts"
import { DecisionKind } from "./queue.ts"
import {
  type ChainItem,
  heldReleases,
  MAX_HOLD_MS,
  type MirroredRelease,
  releaseSteps,
} from "./releases.ts"

const REPO = `spy4x/ts-libs`
const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const ROOT = `unblock:acme/shop#9`

const release = (
  id: number,
  stage: string,
  over: Partial<MirroredRelease> = {},
): MirroredRelease => ({
  id,
  repo: REPO,
  issue: `${REPO}#${id}`,
  version: null,
  stage,
  joinedTo: null,
  createdAt: NOW,
  ...over,
})

const sibling = (over: Partial<ChainItem> = {}): ChainItem => ({
  issue: `${REPO}#50`,
  source: ROOT,
  unmerged: true,
  ...over,
})

/** The chain of release 1: its own row and one unmerged sibling. */
const chainOfOne = (over: Partial<ChainItem> = {}) => [
  sibling({ issue: `${REPO}#1`, unmerged: false }),
  sibling(over),
]

const reasons = (
  releases: MirroredRelease[],
  chain: ChainItem[] = [],
  now = NOW,
) => heldReleases(releases, chain, now).map(({ issue, reason }) => [issue, reason])

const stagesOf = (rows: MirroredRelease[], recorded: [number, string][] = []) =>
  releaseSteps(rows, recorded.map(([releaseId, stage]) => ({ releaseId, stage })))
    .write.map(({ releaseId, stage }) => [releaseId, stage])

Deno.test(`the output names the two release kinds`, () => {
  expect(KINDS[DecisionKind.WouldHoldRelease]).toBe(`would_hold_release`)
  expect(KINDS[DecisionKind.WouldReleaseStep]).toBe(`would_release_step`)
})

Deno.test(`a failed release holds a queued one of its repository, naming its version`, () => {
  expect(reasons([release(1, `failed`, { version: `1.2.3` }), release(2, `queued`)])).toEqual([
    [`${REPO}#2`, `held release of ${REPO}: release 1.2.3 failed and is not resolved`],
  ])
})

Deno.test(`a younger failed release holds an older queued one too`, () => {
  expect(reasons([release(1, `queued`), release(2, `failed`)])).toEqual([
    [`${REPO}#1`, `held release of ${REPO}: release for ${REPO}#2 failed and is not resolved`],
  ])
})

Deno.test(`a resolved or done release holds nothing`, () => {
  for (const stage of [`resolved`, `done`]) {
    expect(reasons([release(1, stage), release(2, `queued`)])).toEqual([])
  }
})

for (const stage of [`bump-pr`, `checks`, `tag-build`, `publish`]) {
  Deno.test(`a release at ${stage} holds a queued one of its repository`, () => {
    expect(reasons([release(1, stage, { version: `1.2.3` }), release(2, `queued`)])).toEqual([
      [`${REPO}#2`, `held release of ${REPO}: release 1.2.3 is in flight (${stage})`],
    ])
  })
}

Deno.test(`a failed release is named before one in flight`, () => {
  const rows = [
    release(1, `checks`),
    release(2, `failed`, { version: `2.0.0` }),
    release(3, `queued`),
  ]
  expect(reasons(rows)).toEqual([
    [`${REPO}#3`, `held release of ${REPO}: release 2.0.0 failed and is not resolved`],
  ])
})

Deno.test(`a busy repository holds no queued release of another repository`, () => {
  const other = release(2, `queued`, { repo: `spy4x/seed`, issue: `spy4x/seed#2` })
  expect(reasons([release(1, `failed`), other])).toEqual([])
})

Deno.test(`a joined release does not make its repository busy`, () => {
  expect(reasons([release(1, `joined`, { joinedTo: 3 }), release(2, `queued`)])).toEqual([])
})

Deno.test(`the oldest queued release goes and the younger ones wait behind it`, () => {
  expect(reasons([release(3, `queued`), release(1, `queued`), release(2, `queued`)])).toEqual([
    [`${REPO}#2`, `held release of ${REPO}: the older queued release for ${REPO}#1 goes first`],
    [`${REPO}#3`, `held release of ${REPO}: the older queued release for ${REPO}#1 goes first`],
  ])
})

Deno.test(`each repository has a turn of its own`, () => {
  const other = release(2, `queued`, { repo: `spy4x/seed`, issue: `spy4x/seed#2` })
  expect(reasons([release(1, `queued`), other])).toEqual([])
})

Deno.test(`a leader held by its chain still keeps the younger release behind it`, () => {
  expect(reasons([release(1, `queued`), release(2, `queued`)], chainOfOne())).toEqual([
    [`${REPO}#1`, `held release of ${REPO}: the other blockers of acme/shop#9 are unmerged`],
    [`${REPO}#2`, `held release of ${REPO}: the older queued release for ${REPO}#1 goes first`],
  ])
})

Deno.test(`the chain holds its leader until just before 30 minutes pass`, () => {
  const justBefore = new Date(NOW.getTime() + MAX_HOLD_MS - 1)
  expect(reasons([release(1, `queued`)], chainOfOne(), justBefore)).toHaveLength(1)
})

Deno.test(`the chain hold ends at 30 minutes`, () => {
  const atLimit = new Date(NOW.getTime() + MAX_HOLD_MS)
  expect(reasons([release(1, `queued`)], chainOfOne(), atLimit)).toEqual([])
})

Deno.test(`an unmerged sibling in another repository does not hold the leader`, () => {
  expect(reasons([release(1, `queued`)], chainOfOne({ issue: `spy4x/seed#50` }))).toEqual([])
})

Deno.test(`an unmerged item of another chain does not hold the leader`, () => {
  expect(reasons([release(1, `queued`)], chainOfOne({ source: `unblock:spy4x/seed#8` }))).toEqual(
    [],
  )
})

Deno.test(`a merged sibling does not hold the leader`, () => {
  expect(reasons([release(1, `queued`)], chainOfOne({ unmerged: false }))).toEqual([])
})

Deno.test(`a leader with a version gathers nothing, so its chain does not hold it`, () => {
  expect(reasons([release(1, `queued`, { version: `1.2.3` })], chainOfOne())).toEqual([])
})

Deno.test(`a leader whose queue row has no unblock source has no chain`, () => {
  const chain = [
    sibling({ issue: `${REPO}#1`, source: `p1`, unmerged: false }),
    sibling({ source: `p1` }),
  ]
  expect(reasons([release(1, `queued`)], chain)).toEqual([])
})

Deno.test(`a release with an unexpected stage neither holds nor is held`, () => {
  expect(reasons([release(1, `pipeline`), release(2, `queued`)])).toEqual([])
  expect(reasons([release(1, `failed`), release(2, `pipeline`)])).toEqual([])
})

Deno.test(`a hold row carries the release's issue and project`, () => {
  const [row] = heldReleases([release(1, `failed`), release(2, `queued`)], [], NOW)
  expect(row).toMatchObject({
    kind: DecisionKind.WouldHoldRelease,
    project: `ts-libs`,
    issue: `${REPO}#2`,
    rank: null,
    waitsOn: [],
  })
})

Deno.test(`a step row names the release's repository, issue, project and stage`, () => {
  expect(releaseSteps([release(1, `queued`)], []).decisions).toEqual([{
    kind: DecisionKind.WouldReleaseStep,
    reason: `release of ${REPO} reached queued`,
    project: `ts-libs`,
    issue: `${REPO}#1`,
    rank: null,
    waitsOn: [],
  }])
})

Deno.test(`a recorded stage is not recorded again`, () => {
  expect(stagesOf([release(1, `checks`)], [[1, `checks`]])).toEqual([])
})

Deno.test(`stages the mirror skipped are recorded in order, up to the one it shows`, () => {
  expect(stagesOf([release(1, `tag-build`)], [[1, `bump-pr`]])).toEqual([
    [1, `checks`],
    [1, `tag-build`],
  ])
})

Deno.test(`a release first seen further along records the path from queued`, () => {
  expect(stagesOf([release(1, `checks`)])).toEqual([[1, `queued`], [1, `bump-pr`], [1, `checks`]])
})

Deno.test(`a release seeded at a stage fills nothing before that stage`, () => {
  expect(stagesOf([release(1, `publish`)], [[1, `checks`]])).toEqual([
    [1, `tag-build`],
    [1, `publish`],
  ])
})

Deno.test(`a stage behind the furthest recorded one is recorded as itself`, () => {
  expect(stagesOf([release(1, `bump-pr`)], [[1, `checks`]])).toEqual([[1, `bump-pr`]])
})

for (const stage of [`joined`, `failed`, `resolved`]) {
  Deno.test(`${stage} is recorded as itself, with nothing filled in`, () => {
    expect(stagesOf([release(1, stage)])).toEqual([[1, stage]])
  })
}

Deno.test(`a joined release that ends done records done alone`, () => {
  const rows = [release(1, `done`, { joinedTo: 2 })]
  expect(stagesOf(rows, [[1, `queued`], [1, `joined`]])).toEqual([[1, `done`]])
})

Deno.test(`a release seen done for the first time after joining fills nothing`, () => {
  expect(stagesOf([release(1, `done`, { joinedTo: 2 })])).toEqual([[1, `done`]])
})

Deno.test(`a path stage after a recorded failure is recorded as itself`, () => {
  expect(stagesOf([release(1, `done`)], [[1, `bump-pr`], [1, `failed`]])).toEqual([[1, `done`]])
})

Deno.test(`an unexpected stage is ignored, recorded or shown`, () => {
  expect(stagesOf([release(1, `pipeline`)])).toEqual([])
  expect(stagesOf([release(1, `checks`)], [[1, `pipeline`], [1, `bump-pr`]])).toEqual([[
    1,
    `checks`,
  ]])
})

Deno.test(`steps come oldest release first and keep each release's own record`, () => {
  expect(stagesOf([release(2, `queued`), release(1, `bump-pr`)], [[1, `queued`]])).toEqual([
    [1, `bump-pr`],
    [2, `queued`],
  ])
})
