import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type Push, PushKind, type PushOutcome } from "@server/engine-pushes/+lib.ts"
import type { Milestone } from "./github.ts"
import {
  doneKey,
  type MilestoneDeps,
  milestonePushes,
  stuckKey,
  stuckMilestones,
} from "./milestone-pushes.ts"
import type { FocusState } from "./plan.ts"
import { type QueueItem, QueueStatus } from "./queue.ts"
import { notBeforeEntry, pipelinesEntry } from "./refs.ts"
import { item } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"

const NOW = new Date(`2026-11-20T05:00:00.000Z`)
const REPO = `acme/shop`
const LIVE = new Set([`shop`])
const ref = (n: number) => `${REPO}#${n}`
const BLOCKER = `spy4x/seed#9`

const milestone = (open = 1, closed = 0, title = `Now`): Milestone => ({
  number: 1,
  title,
  due_on: null,
  open_issues: open,
  closed_issues: closed,
})

/** acme/shop with open issues 1 and 2 in milestone `Now`, as the tick read it. */
const focus = (milestones = [milestone()], issues = [issue(1, [], `Now`), issue(2, [], `Now`)]) =>
  [{ repo: REPO, issues, milestones }] satisfies FocusState[]

const waiting = (issue: string, waitsOn: string[]) =>
  item(issue, { status: QueueStatus.Waiting, waitsOn, reason: `waits on ${waitsOn.join(`, `)}` })

/** Issues 1 and 2 both waiting on {@link BLOCKER}, with `end` its row (none when `null`). */
const chain = (end: QueueItem | null): QueueItem[] => [
  waiting(ref(1), [BLOCKER]),
  waiting(ref(2), [BLOCKER]),
  ...end ? [end] : [],
]
const dropped = item(BLOCKER, { status: QueueStatus.Dropped, reason: `labelled needs-decision` })

/** Fake deps with marks in a map; `sent` says whether the fake pusher's push went out. */
function fake(options: { live?: string[]; sent?: boolean; throws?: `push` | `marks` } = {}) {
  const marks = new Map<string, string>()
  const pushes: Push[] = []
  const log: string[] = []
  const deps: MilestoneDeps = {
    marks: {
      get: (key) =>
        options.throws === `marks` && key.startsWith(`stuck`)
          ? Promise.reject(new Error(`marks down`))
          : Promise.resolve(marks.get(key) ?? null),
      set: (key, value) => Promise.resolve(void marks.set(key, value)),
      clear: (key) => Promise.resolve(void marks.delete(key)),
    },
    live: () => Promise.resolve(new Set(options.live ?? [`shop`])),
    push: (push): Promise<PushOutcome> => {
      if (options.throws === `push` && push.kind === PushKind.Urgent) {
        return Promise.reject(new Error(`ntfy down`))
      }
      pushes.push(push)
      const sent = options.sent ?? true
      return Promise.resolve({ sent, detail: sent ? `sent` : `ntfy refused` })
    },
    now: () => NOW,
    log: (text) => log.push(text),
  }
  return { deps, marks, pushes, log }
}

Deno.test(`a milestone whose every issue waits on a dropped row sends one urgent push`, async () => {
  const { deps, marks, pushes, log } = fake()
  await milestonePushes(focus(), chain(dropped), deps)
  expect(pushes).toEqual([{
    kind: PushKind.Urgent,
    title: `shop: milestone "Now" stuck on ${BLOCKER}`,
    body: [
      `Every open issue of the milestone waits, and the chain ends at ${BLOCKER}.`,
      `The queue cannot take it: dropped: labelled needs-decision`,
      `Waiting on it: ${ref(1)}, ${ref(2)}`,
    ].join(`\n`),
  }])
  expect(marks.get(stuckKey(REPO, `Now`, BLOCKER))).toBe(NOW.toISOString())
  expect(log).toEqual([`milestone-push: ${REPO} "Now" stuck on ${BLOCKER}: sent`])
})

Deno.test(`a chain end with no queue row is stuck as not in the queue`, () => {
  expect(stuckMilestones(focus(), chain(null), LIVE)).toEqual([
    {
      repo: REPO,
      milestone: `Now`,
      blocker: BLOCKER,
      why: `not in the queue`,
      waiters: [ref(1), ref(2)],
    },
  ])
})

Deno.test(`a stuck milestone already pushed sends nothing on the next pass`, async () => {
  const { deps, pushes } = fake()
  await milestonePushes(focus(), chain(dropped), deps)
  await milestonePushes(focus(), chain(dropped), deps)
  expect(pushes).toHaveLength(1)
})

Deno.test(`a stuck push that was not sent sets no mark and goes out next pass`, async () => {
  const refused = fake({ sent: false })
  await milestonePushes(focus(), chain(dropped), refused.deps)
  expect(refused.pushes).toHaveLength(1)
  expect(refused.marks.size).toBe(0)
  const next = fake()
  for (const [key, value] of refused.marks) next.marks.set(key, value)
  await milestonePushes(focus(), chain(dropped), next.deps)
  expect(next.pushes).toHaveLength(1)
})

Deno.test(`two blockers send one push each, with their own waiters`, async () => {
  const { deps, pushes } = fake()
  const items = [waiting(ref(1), [BLOCKER]), waiting(ref(2), [`spy4x/seed#10`]), dropped]
  await milestonePushes(focus(), items, deps)
  expect(pushes.map((push) => push.title)).toEqual([
    `shop: milestone "Now" stuck on ${BLOCKER}`,
    `shop: milestone "Now" stuck on spy4x/seed#10`,
  ])
  expect(pushes[0].body).toContain(`Waiting on it: ${ref(1)}`)
  expect(pushes[1].body).toContain(`Waiting on it: ${ref(2)}`)
  expect(pushes[1].body).toContain(`The queue cannot take it: not in the queue`)
})

Deno.test(`a milestone with a root that is queued or has no row is moving`, () => {
  const queuedRoot = [item(ref(1)), waiting(ref(2), [BLOCKER]), dropped]
  expect(stuckMilestones(focus(), queuedRoot, LIVE)).toEqual([])
  expect(stuckMilestones(focus(), [waiting(ref(2), [BLOCKER]), dropped], LIVE)).toEqual([])
})

for (
  const status of [QueueStatus.Queued, QueueStatus.Claimed, QueueStatus.Blocked, QueueStatus.Done]
) {
  Deno.test(`a chain end that is ${QueueStatus[status]} keeps the milestone moving`, () => {
    // The other root ends at a dropped row: one takeable end is enough.
    const items = [
      waiting(ref(1), [BLOCKER]),
      waiting(ref(2), [`spy4x/seed#10`]),
      dropped,
      item(`spy4x/seed#10`, { status }),
    ]
    expect(stuckMilestones(focus(), items, LIVE)).toEqual([])
  })
}

Deno.test(`a chain through a waiting middle row names its end, not the middle`, () => {
  const middle = `spy4x/seed#5`
  const items = [
    waiting(ref(1), [middle]),
    waiting(ref(2), [middle]),
    waiting(middle, [BLOCKER]),
    dropped,
  ]
  expect(stuckMilestones(focus(), items, LIVE).map(({ blocker }) => blocker)).toEqual([BLOCKER])
})

Deno.test(`a waiting cycle ends the walk with no push`, () => {
  const items = [waiting(ref(1), [ref(2)]), waiting(ref(2), [ref(1)])]
  expect(stuckMilestones(focus(), items, LIVE)).toEqual([])
})

Deno.test(`a wait on a JSR version, a start date or pipelines is no blocker`, () => {
  for (
    const wake of [
      `jsr:@spy4x/platform@1.2.3`,
      notBeforeEntry(`2026-12-01`),
      pipelinesEntry(`spy4x/seed`, `push`, 2, 10),
      `sample acme/shop 600 after 8676`,
    ]
  ) {
    const items = [waiting(ref(1), [wake]), waiting(ref(2), [wake])]
    expect(stuckMilestones(focus(), items, LIVE)).toEqual([])
  }
})

Deno.test(`a milestone with no open issue in the list sends no stuck push`, () => {
  expect(stuckMilestones(focus([milestone()], [issue(1)]), chain(dropped), LIVE)).toEqual([])
})

Deno.test(`a shadow project sends neither push`, async () => {
  const { deps, pushes, marks } = fake({ live: [`seed`] })
  marks.set(doneKey(REPO, `Done`), NOW.toISOString())
  await milestonePushes(
    focus([milestone(), milestone(0, 3, `Done`), milestone(2, 1, `Done`)]),
    chain(dropped),
    deps,
  )
  expect(pushes).toEqual([])
  expect(marks.has(doneKey(REPO, `Done`))).toBe(true)
})

Deno.test(`a milestone with no open issue and a closed one sends one good push`, async () => {
  const { deps, pushes, marks } = fake()
  await milestonePushes(focus([milestone(0, 4)], []), [], deps)
  expect(pushes).toEqual([{
    kind: PushKind.Good,
    title: `Milestone done: Now`,
    body: `${REPO} milestone "Now" has no open issue left.`,
  }])
  expect(marks.get(doneKey(REPO, `Now`))).toBe(NOW.toISOString())
})

Deno.test(`a done milestone already pushed sends nothing`, async () => {
  const { deps, pushes, marks } = fake()
  marks.set(doneKey(REPO, `Now`), NOW.toISOString())
  await milestonePushes(focus([milestone(0, 4)], []), [], deps)
  expect(pushes).toEqual([])
})

Deno.test(`an open issue in a done milestone clears its mark and sends nothing`, async () => {
  const { deps, pushes, marks } = fake()
  marks.set(doneKey(REPO, `Now`), NOW.toISOString())
  await milestonePushes(focus([milestone(1, 4)]), [], deps)
  expect(pushes).toEqual([])
  expect(marks.has(doneKey(REPO, `Now`))).toBe(false)
})

Deno.test(`an empty new milestone sends no good push`, async () => {
  const { deps, pushes, marks } = fake()
  await milestonePushes(focus([milestone(0, 0)], []), [], deps)
  expect(pushes).toEqual([])
  expect(marks.size).toBe(0)
})

Deno.test(`a pusher that throws logs one line and the done push still runs`, async () => {
  const { deps, pushes, log } = fake({ throws: `push` })
  await milestonePushes(focus([milestone(), milestone(0, 1, `Done`)]), chain(dropped), deps)
  expect(pushes.map((push) => push.kind)).toEqual([PushKind.Good])
  expect(log).toContain(`milestone-push: the stuck push of ${BLOCKER} failed: ntfy down`)
})

Deno.test(`marks that throw log one line and the done push still runs`, async () => {
  const { deps, pushes, log } = fake({ throws: `marks` })
  await milestonePushes(focus([milestone(), milestone(0, 1, `Done`)]), chain(dropped), deps)
  expect(pushes.map((push) => push.kind)).toEqual([PushKind.Good])
  expect(log).toContain(`milestone-push: the stuck push of ${BLOCKER} failed: marks down`)
})

/** Waiting rows `#n` of {@link REPO}, each waiting on the issues listed for it. */
const waits = (edges: Record<number, number[]>) =>
  Object.entries(edges).map(([n, on]) => waiting(ref(Number(n)), on.map(ref)))
const WAIT_CYCLE_KEY = `wait_cycle_pushed:${ref(10)},${ref(11)}`

/** The pushes of one pass over `items` outside any milestone. */
async function cyclePushes(items: QueueItem[], options: Parameters<typeof fake>[0] = {}) {
  const faked = fake(options)
  await milestonePushes(focus([], []), items, faked.deps)
  return faked
}

Deno.test(`two issues waiting on each other send one push naming both, once`, async () => {
  const items = waits({ 10: [11], 11: [10] })
  const { deps, pushes, marks, log } = await cyclePushes(items)
  await milestonePushes(focus([], []), items, deps)
  const path = `${ref(10)} → ${ref(11)} → ${ref(10)}`
  expect(pushes).toEqual([{
    kind: PushKind.Urgent,
    title: `shop: issues wait on each other in a circle`,
    body: [
      `Each waits on the next: ${path}.`,
      `No run can start for them until one of these waits is removed.`,
    ].join(`\n`),
  }])
  expect([...marks]).toEqual([[WAIT_CYCLE_KEY, NOW.toISOString()]])
  expect(log).toEqual([`milestone-push: wait cycle ${path}: sent`])
})

Deno.test(`a cycle of three issues sends one push`, async () => {
  const { pushes } = await cyclePushes(waits({ 10: [11], 11: [12], 12: [10] }))
  expect(pushes).toHaveLength(1)
})

Deno.test(`two separate cycles send one push each`, async () => {
  const { pushes } = await cyclePushes(waits({ 10: [11], 11: [10], 12: [13], 13: [12] }))
  expect(pushes).toHaveLength(2)
})

Deno.test(`an issue waiting on itself sends a push`, async () => {
  const { pushes } = await cyclePushes(waits({ 10: [10] }))
  expect(pushes.map((push) => push.body.split(`\n`)[0])).toEqual([
    `Each waits on the next: ${ref(10)} → ${ref(10)}.`,
  ])
})

Deno.test(`an issue that only leads into a cycle adds no push`, async () => {
  const { pushes } = await cyclePushes(waits({ 9: [10], 10: [11], 11: [10] }))
  expect(pushes).toHaveLength(1)
})

Deno.test(`waits written in another letter case still make one cycle, marked once`, async () => {
  const items = [
    waiting(ref(10), [ref(11).toUpperCase()]),
    waiting(`Acme/Shop#11`, [`ACME/shop#10`]),
  ]
  const { deps, pushes, marks } = await cyclePushes(items)
  await milestonePushes(focus([], []), waits({ 11: [10], 10: [11] }), deps)
  expect(pushes).toHaveLength(1)
  expect([...marks.keys()]).toEqual([WAIT_CYCLE_KEY])
})

Deno.test(`a cycle through a shadow project sends one push while one member is live`, async () => {
  const items = [waiting(`acme/api#2`, [ref(10)]), waiting(ref(10), [`acme/api#2`])]
  const { pushes } = await cyclePushes(items)
  expect(pushes.map((push) => push.title)).toEqual([
    `shop: issues wait on each other in a circle`,
  ])
})

Deno.test(`a cycle with no live member sends nothing`, async () => {
  const { pushes, log } = await cyclePushes(waits({ 10: [11], 11: [10] }), { live: [`api`] })
  expect(pushes).toEqual([])
  expect(log).toEqual([])
})

Deno.test(`a cycle whose member also waits on what wakes it sends nothing`, async () => {
  for (
    const wake of [
      `jsr:@scope/name@1.2.3`,
      notBeforeEntry(`2026-12-01`),
      pipelinesEntry(`acme/shop`, `push`, 3, 10),
      `sample acme/shop 600 after 8676`,
    ]
  ) {
    const items = [waiting(ref(10), [ref(11), wake]), waiting(ref(11), [ref(10)])]
    expect((await cyclePushes(items)).pushes).toEqual([])
  }
})

Deno.test(`a cycle push that was not sent sets no mark and goes out next pass`, async () => {
  const items = waits({ 10: [11], 11: [10] })
  const { marks } = await cyclePushes(items, { sent: false })
  expect(marks.size).toBe(0)
  expect((await cyclePushes(items)).pushes).toHaveLength(1)
})

Deno.test(`a cycle push that throws logs one line and the next cycle is still pushed`, async () => {
  const { deps, pushes, log } = fake()
  const send = deps.push
  let calls = 0
  deps.push = (push, run) =>
    ++calls === 1 ? Promise.reject(new Error(`ntfy down`)) : send(push, run)
  await milestonePushes(focus([], []), waits({ 10: [11], 11: [10], 12: [13], 13: [12] }), deps)
  expect(pushes).toHaveLength(1)
  expect(log[0]).toBe(
    `milestone-push: the wait cycle push of ${ref(10)} → ${ref(11)} → ${ref(10)} failed: ntfy down`,
  )
})

Deno.test(`live projects that cannot be read log one line and send nothing`, async () => {
  const { deps, pushes, log } = fake()
  deps.live = () => Promise.reject(new Error(`db down`))
  await milestonePushes(focus(), chain(dropped), deps)
  expect(pushes).toEqual([])
  expect(log).toEqual([`milestone-push: reading the live projects failed: db down`])
})
