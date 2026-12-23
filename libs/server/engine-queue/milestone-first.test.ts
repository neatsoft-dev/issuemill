import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { milestoneFirst } from "./milestone-first.ts"
import { type QueueItem, QueueStatus } from "./queue.ts"
import { inputs, item } from "./testing/inputs.ts"

const ref = (n: number) => `acme/shop#${n}`
const tooling = (n: number, over: Partial<QueueItem> = {}) =>
  item(ref(n), { source: `p1-tooling`, ...over })
const milestone = (n: number, over: Partial<QueueItem> = {}) =>
  item(ref(n), { source: `milestone:Now`, ...over })

/** The issues in the order the pass tries them: `queued` by rank, `rest` the other rows. */
const order = (
  queued: QueueItem[],
  rest: QueueItem[] = [],
  over: Parameters<typeof inputs>[0] = {},
  mergeRun: (issue: string) => boolean = () => false,
) => milestoneFirst(queued, [...queued, ...rest], inputs(over), mergeRun).map((i) => i.issue)

Deno.test(`p1-tooling and tooling items go after their project's milestone item`, () => {
  const queued = [
    item(ref(1), { source: `p1` }),
    tooling(2),
    item(ref(3), { source: `unblock:acme/seed#1` }),
    tooling(4, { source: `tooling` }),
    item(ref(5)),
    milestone(6),
  ]
  expect(order(queued)).toEqual([1, 3, 5, 6, 2, 4].map(ref))
})

Deno.test(`tooling goes after the last milestone item and before what ranked after it`, () => {
  const queued = [tooling(1), milestone(2), tooling(3), milestone(4), item(ref(5))]
  expect(order(queued)).toEqual([2, 4, 1, 3, 5].map(ref))
})

Deno.test(`a milestone item that is not queued changes no order`, () => {
  const queued = [tooling(1), item(ref(2))]
  expect(order(queued)).toEqual([1, 2].map(ref))
  for (
    const status of [
      QueueStatus.Waiting,
      QueueStatus.Claimed,
      QueueStatus.Blocked,
      QueueStatus.Dropped,
      QueueStatus.Done,
    ]
  ) {
    expect([status, order(queued, [milestone(3, { status })])])
      .toEqual([status, [1, 2].map(ref)])
  }
})

Deno.test(`another project's milestone item changes no order`, () => {
  const queued = [tooling(1), item(`acme/seed#2`, { source: `milestone:Now` })]
  expect(order(queued)).toEqual([ref(1), `acme/seed#2`])
})

Deno.test(`a tooling item the milestone needs first keeps its place`, () => {
  const queued = [tooling(1), tooling(2), milestone(3)]
  for (
    const status of [
      QueueStatus.Queued,
      QueueStatus.Claimed,
      QueueStatus.Waiting,
      QueueStatus.Blocked,
    ]
  ) {
    const needs = milestone(4, { status, waitsOn: [ref(1)] })
    // A queued milestone item is ranked in the queue itself.
    const moved = status === QueueStatus.Queued ? order([...queued, needs]) : order(queued, [needs])
    const expected = status === QueueStatus.Queued ? [1, 3, 4, 2] : [1, 3, 2]
    expect([status, moved]).toEqual([status, expected.map(ref)])
  }
})

Deno.test(`a tooling item needed through a chain of waits keeps its place, cycle or not`, () => {
  const queued = [tooling(1), tooling(2), milestone(3)]
  const waiting = { status: QueueStatus.Waiting }
  const needs = milestone(4, { ...waiting, waitsOn: [ref(5)] })
  const link = item(ref(5), { ...waiting, waitsOn: [ref(1)] })
  expect(order(queued, [needs, link])).toEqual([1, 3, 2].map(ref))
  const cycle = { ...link, waitsOn: [ref(1), needs.issue] }
  expect(order(queued, [needs, cycle])).toEqual([1, 3, 2].map(ref))
})

Deno.test(`a tooling item only a dropped milestone row waits on moves`, () => {
  const dropped = milestone(3, { status: QueueStatus.Dropped, waitsOn: [ref(1)] })
  expect(order([tooling(1), milestone(2)], [dropped])).toEqual([2, 1].map(ref))
})

Deno.test(`a tooling item with half-done work keeps its place`, () => {
  const queued = [tooling(1), milestone(2)]
  const kept = [1, 2].map(ref)
  expect(order([tooling(1, { handoff: `Next: open the PR.` }), milestone(2)])).toEqual(kept)
  expect(order(queued, [], { handoffs: new Map([[ref(1), `Next: open the PR.`]]) })).toEqual(kept)
  expect(order(queued, [], { mergeAfter: [ref(1)] })).toEqual(kept)
  expect(order(queued, [], { mergeStopped: [ref(1)] })).toEqual(kept)
  expect(order(queued, [], {}, (issue) => issue === ref(1))).toEqual(kept)
})

Deno.test(`another item's half-done work does not keep a tooling item's place`, () => {
  const queued = [tooling(1), milestone(2)]
  const over = {
    handoffs: new Map([[ref(9), `Next: open the PR.`]]),
    mergeAfter: [ref(9)],
    mergeStopped: [ref(9)],
  }
  expect(order(queued, [], over, (issue) => issue === ref(9))).toEqual([2, 1].map(ref))
})

Deno.test(`a tooling item already after the milestone stays, and an empty queue is empty`, () => {
  expect(order([milestone(1), item(ref(2)), tooling(3)])).toEqual([1, 2, 3].map(ref))
  expect(order([])).toEqual([])
})

Deno.test(`reordering keeps the same items and leaves its input alone`, () => {
  const queued = [tooling(1), milestone(2), item(ref(3))]
  const before = [...queued]
  const result = milestoneFirst(queued, queued, inputs(), () => false)
  expect(queued).toEqual(before)
  expect(new Set(result)).toEqual(new Set(before))
  expect(result).toHaveLength(before.length)
})
