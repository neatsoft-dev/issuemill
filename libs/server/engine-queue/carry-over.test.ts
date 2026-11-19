/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type { Rows } from "./build.ts"
import { carryHolds, fromOldQueue, withoutLiveHolds } from "./carry-over.ts"
import type { HeldItem } from "./mirror.ts"
import { QueueStatus } from "./queue.ts"
import { inputs, item } from "./testing/inputs.ts"

const OLD = new Date(`2026-11-10T05:00:00.000Z`)
const LIVE = new Set([`financy`])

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
  const rows = rowsOf(item(`spy4x/financy#300`))
  const waiting = hold(`spy4x/financy#300`, `waiting`, [`spy4x/financy#370`, `jsr:@spy4x/a@1.0.0`])
  expect(carryHolds(rows, heldOf(waiting), LIVE)).toEqual([`spy4x/financy#300`])
  const row = rows.items.get(`spy4x/financy#300`)!
  expect([row.status, row.waitsOn, row.updatedAt, row.reason]).toEqual([
    QueueStatus.Waiting,
    [`spy4x/financy#370`, `jsr:@spy4x/a@1.0.0`],
    OLD,
    fromOldQueue(waiting),
  ])
  expect(row.reason).toBe(
    `carried from the old queue, waiting: blocked by spy4x/financy#370, ` +
      `jsr:@spy4x/a@1.0.0`,
  )
})

Deno.test(`old blocked and done holds give a queued row their new statuses and no waits`, () => {
  const rows = rowsOf(item(`spy4x/financy#1`), item(`spy4x/financy#2`))
  carryHolds(
    rows,
    heldOf(hold(`spy4x/financy#1`, `blocked`), hold(`spy4x/financy#2`, `done`)),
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
      hold(`spy4x/financy#1`, `waiting`, [`spy4x/seed#4`]),
      hold(`spy4x/financy#2`, `blocked`),
      hold(`spy4x/financy#3`, `done`),
    ),
    LIVE,
  )
  expect(carried).toEqual([`spy4x/financy#1`, `spy4x/financy#2`, `spy4x/financy#3`])
  expect([...rows.items.values()].map((row) => [row.title, row.source, row.rank, row.status]))
    .toEqual([
      [`old spy4x/financy#1`, `milestone:Now`, 7, QueueStatus.Waiting],
      [`old spy4x/financy#2`, `milestone:Now`, 7, QueueStatus.Blocked],
      [`old spy4x/financy#3`, `milestone:Now`, 7, QueueStatus.Done],
    ])
})

Deno.test(`a waiting, claimed, blocked or done row, or one that names a run, keeps its state`, () => {
  const owned = [
    item(`spy4x/financy#1`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/seed#9`] }),
    item(`spy4x/financy#2`, { status: QueueStatus.Claimed }),
    item(`spy4x/financy#3`, { status: QueueStatus.Done }),
    item(`spy4x/financy#4`, { runId: `a-run` }),
  ]
  const rows = rowsOf(...owned.map((row) => ({ ...row })))
  const holds = heldOf(...[1, 2, 3, 4].map((n) => hold(`spy4x/financy#${n}`, `blocked`)))
  expect(carryHolds(rows, holds, LIVE)).toEqual([])
  expect([...rows.items.values()]).toEqual(owned)
})

Deno.test(`a dropped row takes a hold`, () => {
  const rows = rowsOf(item(`spy4x/financy#1`, { status: QueueStatus.Dropped }))
  carryHolds(rows, heldOf(hold(`spy4x/financy#1`, `done`)), LIVE)
  expect(rows.items.get(`spy4x/financy#1`)!.status).toBe(QueueStatus.Done)
})

Deno.test(`holds of a project not being carried change nothing`, () => {
  const rows = rowsOf(item(`spy4x/seed#1`))
  expect(carryHolds(rows, heldOf(hold(`spy4x/seed#1`, `blocked`)), LIVE)).toEqual([])
  expect(rows.items.get(`spy4x/seed#1`)!.status).toBe(QueueStatus.Queued)
})

Deno.test(`a live project's old holds leave the inputs; a shadow project's stay`, () => {
  const mirrored = inputs({
    held: heldOf(hold(`spy4x/financy#1`, `waiting`), hold(`spy4x/seed#2`, `done`)),
    blockedOrDone: [`spy4x/financy#3`, `spy4x/seed#2`],
  })
  const own = withoutLiveHolds(mirrored, LIVE)
  expect([...own.held.keys()]).toEqual([`spy4x/seed#2`])
  expect(own.blockedOrDone).toEqual([`spy4x/seed#2`])
  expect(mirrored.held.size).toBe(2)
})
