/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type { Rows } from "./build.ts"
import { carryHolds, fromOldQueue, OLD_QUEUE_FIELDS, withoutLiveOldQueue } from "./carry-over.ts"
import type { HeldItem, Inputs } from "./mirror.ts"
import { QueueStatus } from "./queue.ts"
import type { MirroredRelease } from "./releases.ts"
import { inputs, item } from "./testing/inputs.ts"

const OLD = new Date(`2026-11-10T05:00:00.000Z`)
const LIVE = new Set([`pursekin`])

/** An old queue row of `ref` holding `status`. */
const hold = (ref: string, status: string, waitsOn: string[] = []): HeldItem => ({
  issue: ref,
  title: `old ${ref}`,
  source: `milestone:Now`,
  rank: 7,
  status,
  reason: status === `waiting` ? `blocked by ${waitsOn.join(`, `)}` : null,
  updatedAt: OLD,
  waitsOn,
})

const rowsOf = (...items: ReturnType<typeof item>[]): Rows => ({
  items: new Map(items.map((each) => [each.issue, each])),
  changed: new Set(),
  handoffGone: new Set(),
})

const heldOf = (...holds: HeldItem[]) => new Map(holds.map((each) => [each.issue, each]))

Deno.test(`an old waiting hold makes a queued row wait on the same refs, stamped as the old row`, () => {
  const rows = rowsOf(item(`spy4x/pursekin#300`))
  const waiting = hold(`spy4x/pursekin#300`, `waiting`, [
    `spy4x/pursekin#370`,
    `jsr:@spy4x/a@1.0.0`,
  ])
  expect(carryHolds(rows, heldOf(waiting), LIVE)).toEqual([`spy4x/pursekin#300`])
  const row = rows.items.get(`spy4x/pursekin#300`)!
  expect([row.status, row.waitsOn, row.updatedAt, row.reason]).toEqual([
    QueueStatus.Waiting,
    [`spy4x/pursekin#370`, `jsr:@spy4x/a@1.0.0`],
    OLD,
    fromOldQueue(waiting),
  ])
  expect(row.reason).toBe(
    `carried from the old queue, waiting: blocked by spy4x/pursekin#370, ` +
      `jsr:@spy4x/a@1.0.0`,
  )
})

Deno.test(`old blocked and done holds give a queued row their new statuses and no waits`, () => {
  const rows = rowsOf(item(`spy4x/pursekin#1`), item(`spy4x/pursekin#2`))
  carryHolds(
    rows,
    heldOf(hold(`spy4x/pursekin#1`, `blocked`), hold(`spy4x/pursekin#2`, `done`)),
    LIVE,
  )
  expect([...rows.items.values()].map((row) => [row.status, row.waitsOn, row.reason])).toEqual([
    [QueueStatus.Blocked, [], `carried from the old queue, blocked`],
    [QueueStatus.Done, [], `carried from the old queue, done`],
  ])
})

Deno.test(`a hold with no new row creates one from the old row's title, source and rank`, () => {
  const rows = rowsOf()
  const carried = carryHolds(
    rows,
    heldOf(
      hold(`spy4x/pursekin#1`, `waiting`, [`spy4x/seed#4`]),
      hold(`spy4x/pursekin#2`, `blocked`),
      hold(`spy4x/pursekin#3`, `done`),
    ),
    LIVE,
  )
  expect(carried).toEqual([`spy4x/pursekin#1`, `spy4x/pursekin#2`, `spy4x/pursekin#3`])
  expect([...rows.items.values()].map((row) => [row.title, row.source, row.rank, row.status]))
    .toEqual([
      [`old spy4x/pursekin#1`, `milestone:Now`, 7, QueueStatus.Waiting],
      [`old spy4x/pursekin#2`, `milestone:Now`, 7, QueueStatus.Blocked],
      [`old spy4x/pursekin#3`, `milestone:Now`, 7, QueueStatus.Done],
    ])
})

Deno.test(`a waiting, claimed, blocked or done row, or one that names a run, keeps its state`, () => {
  const owned = [
    item(`spy4x/pursekin#1`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/seed#9`] }),
    item(`spy4x/pursekin#2`, { status: QueueStatus.Claimed }),
    item(`spy4x/pursekin#3`, { status: QueueStatus.Done }),
    item(`spy4x/pursekin#4`, { runId: `a-run` }),
  ]
  const rows = rowsOf(...owned.map((row) => ({ ...row })))
  const holds = heldOf(...[1, 2, 3, 4].map((n) => hold(`spy4x/pursekin#${n}`, `blocked`)))
  expect(carryHolds(rows, holds, LIVE)).toEqual([])
  expect([...rows.items.values()]).toEqual(owned)
})

Deno.test(`a dropped row takes a hold`, () => {
  const rows = rowsOf(item(`spy4x/pursekin#1`, { status: QueueStatus.Dropped }))
  carryHolds(rows, heldOf(hold(`spy4x/pursekin#1`, `done`)), LIVE)
  expect(rows.items.get(`spy4x/pursekin#1`)!.status).toBe(QueueStatus.Done)
})

Deno.test(`holds of a project not being carried change nothing`, () => {
  const rows = rowsOf(item(`spy4x/seed#1`))
  expect(carryHolds(rows, heldOf(hold(`spy4x/seed#1`, `blocked`)), LIVE)).toEqual([])
  expect(rows.items.get(`spy4x/seed#1`)!.status).toBe(QueueStatus.Queued)
})

const LIVE_ISSUE = `spy4x/pursekin#1`
const SHADOW_ISSUE = `spy4x/seed#2`

/** A release of `ref` as the mirror holds it. */
const release = (ref: string, id: number): MirroredRelease => ({
  id,
  repo: ref.split(`#`)[0],
  issue: ref,
  version: `1.0.0`,
  stage: `queued`,
  joinedTo: null,
  createdAt: OLD,
})

/**
 * One entry of each old-queue field for the live issue and one for the shadow issue. A field
 * missing here fails the test below, so a new old-queue field gets a sample.
 */
const SAMPLES: { [K in (typeof OLD_QUEUE_FIELDS)[number]]: Inputs[K] } = {
  claimed: [LIVE_ISSUE, SHADOW_ISSUE],
  taken: [LIVE_ISSUE, SHADOW_ISSUE],
  merging: [LIVE_ISSUE, SHADOW_ISSUE],
  releasing: [LIVE_ISSUE, SHADOW_ISSUE],
  watching: [LIVE_ISSUE, SHADOW_ISSUE],
  waitingMerges: [LIVE_ISSUE, SHADOW_ISSUE],
  blockedOrDone: [LIVE_ISSUE, SHADOW_ISSUE],
  mergeAfter: [LIVE_ISSUE, SHADOW_ISSUE],
  mergeStopped: [LIVE_ISSUE, SHADOW_ISSUE],
  held: heldOf(hold(LIVE_ISSUE, `waiting`), hold(SHADOW_ISSUE, `done`)),
  pendingMerges: [LIVE_ISSUE, SHADOW_ISSUE].map((issue) => ({ issue, merges: [{ pr: issue }] })),
  releases: [release(LIVE_ISSUE, 1), release(SHADOW_ISSUE, 2)],
  releaseChain: [LIVE_ISSUE, SHADOW_ISSUE].map((issue) => ({
    issue,
    source: `unblock:spy4x/seed#9`,
    unmerged: true,
  })),
  redMains: [`spy4x/pursekin`, `spy4x/seed`].map((repo) => ({ repo, pipeline: 7, issue: null })),
}

/** The issue, or for a red main the repository, each entry of `value` names. */
function namesOf(value: unknown): string[] {
  const entries = value instanceof Map
    ? [...value.keys()]
    : value as (string | { issue: string } | { repo: string; pipeline: number })[]
  return entries.map((entry) =>
    typeof entry === `string` ? entry : `pipeline` in entry ? entry.repo : entry.issue
  )
}

Deno.test(`every old-queue field drops a live project's entries and keeps a shadow one's`, () => {
  expect(OLD_QUEUE_FIELDS.toSorted()).toEqual(Object.keys(SAMPLES).toSorted())
  const mirrored = inputs(SAMPLES)
  const own = withoutLiveOldQueue(mirrored, LIVE)
  for (const field of OLD_QUEUE_FIELDS) {
    const kept = field === `redMains` ? [`spy4x/seed`] : [SHADOW_ISSUE]
    expect([field, namesOf(own[field])]).toEqual([field, kept])
    expect([field, namesOf(mirrored[field]).length]).toEqual([field, 2])
  }
})

Deno.test(`a live project keeps an old lead's handoff, as a shadow project does`, () => {
  const handoffs = new Map([[LIVE_ISSUE, `PR 3 waits on CI`], [SHADOW_ISSUE, `PR 4 is open`]])
  expect(withoutLiveOldQueue(inputs({ handoffs }), LIVE).handoffs).toEqual(handoffs)
})

Deno.test(`a row the new queue moved itself keeps its state when a hold is carried`, () => {
  const merges = [{ pr: `spy4x/pursekin#50`, head: `a`.repeat(40) }]
  const owned = [
    item(`spy4x/pursekin#1`, { handoff: `PR spy4x/pursekin#50 passed its gate`, merges }),
    item(`spy4x/pursekin#2`, { handoff: `PR spy4x/pursekin#51 is open` }),
    item(`spy4x/pursekin#3`, { merges }),
    item(`spy4x/pursekin#4`, { attempts: 1 }),
    item(`spy4x/pursekin#5`, { reason: `jsr:@spy4x/a@1.0.0 is published` }),
  ]
  const rows = rowsOf(...owned.map((row) => ({ ...row })))
  const holds = heldOf(
    ...[1, 2, 3, 4, 5].map((n) => hold(`spy4x/pursekin#${n}`, `waiting`, [`jsr:@spy4x/a@1.0.0`])),
  )
  expect(carryHolds(rows, holds, LIVE)).toEqual([])
  expect([...rows.items.values()]).toEqual(owned)
})

Deno.test(`a queued row with no run and nothing of its own takes the hold`, () => {
  const rows = rowsOf(item(`spy4x/pursekin#1`))
  expect(carryHolds(rows, heldOf(hold(`spy4x/pursekin#1`, `blocked`)), LIVE))
    .toEqual([`spy4x/pursekin#1`])
  expect(rows.items.get(`spy4x/pursekin#1`)!.status).toBe(QueueStatus.Blocked)
})
