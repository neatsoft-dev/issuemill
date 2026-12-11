import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { milestoneFirst, toolingWaits } from "./milestone-first.ts"
import { QueueStatus } from "./queue.ts"
import { inputs, item, running } from "./testing/inputs.ts"

const fix = item(`acme/ringmaster#279`, { source: `p1-tooling` })
const milestone = (ref: string, over = {}) =>
  item(ref, { source: `milestone:Now`, rank: 5, ...over })
const none = inputs()

Deno.test(`only p1-tooling and tooling items are held`, () => {
  const work = milestone(`acme/ringmaster#268`)
  expect(milestoneFirst(fix, [fix, work], none)).toBe(`acme/ringmaster#268`)
  const tooling = { ...fix, source: `tooling` }
  expect(milestoneFirst(tooling, [tooling, work], none)).toBe(`acme/ringmaster#268`)
  for (const source of [`p1`, `backlog`, `milestone:Now`, `unblock:spy4x/seed#1`]) {
    const other = { ...fix, source }
    expect(milestoneFirst(other, [other, work], none)).toBe(null)
  }
})

Deno.test(`a tooling item with no milestone work in its project is not held`, () => {
  expect(milestoneFirst(fix, [fix], none)).toBe(null)
  const backlog = item(`acme/ringmaster#2`)
  const dropped = milestone(`acme/ringmaster#3`, { status: QueueStatus.Dropped })
  expect(milestoneFirst(fix, [fix, backlog, dropped], none)).toBe(null)
})

Deno.test(`a claimed milestone item holds a tooling item`, () => {
  const claimed = milestone(`acme/ringmaster#268`, { status: QueueStatus.Claimed })
  expect(milestoneFirst(fix, [fix, claimed], none)).toBe(`acme/ringmaster#268`)
})

Deno.test(`another project's milestone work does not hold a tooling item`, () => {
  const seed = milestone(`spy4x/seed#513`)
  expect(milestoneFirst(fix, [fix, seed], none)).toBe(null)
})

Deno.test(`a claimed milestone item holds, through the old queue's claim or a running run`, () => {
  const work = milestone(`acme/ringmaster#268`, { status: QueueStatus.Dropped })
  expect(milestoneFirst(fix, [fix, work], inputs({ taken: [work.issue] }))).toBe(work.issue)
  const run = running({ issue: work.issue, project: `ringmaster` })
  expect(milestoneFirst(fix, [fix, work], inputs({ running: [run] }))).toBe(work.issue)
})

Deno.test(`a milestone item a finished run once took does not hold`, () => {
  const work = milestone(`acme/ringmaster#268`, { status: QueueStatus.Dropped })
  expect(milestoneFirst(fix, [fix, work], inputs({ claimed: [work.issue] }))).toBe(null)
})

Deno.test(`a queued milestone item the old queue holds as blocked or done does not hold`, () => {
  const work = milestone(`acme/ringmaster#268`)
  expect(milestoneFirst(fix, [fix, work], inputs({ blockedOrDone: [work.issue] }))).toBe(null)
  const claimed = { ...work, status: QueueStatus.Claimed }
  expect(milestoneFirst(fix, [fix, claimed], inputs({ blockedOrDone: [work.issue] })))
    .toBe(work.issue)
})

Deno.test(`a waiting milestone item holds only while it waits on an issue or a JSR version`, () => {
  const blocked = milestone(`acme/ringmaster#268`, {
    status: QueueStatus.Waiting,
    waitsOn: [`acme/dotfiles#9`],
  })
  expect(milestoneFirst(fix, [fix, blocked], none)).toBe(blocked.issue)
  const onJsr = { ...blocked, waitsOn: [`jsr:@spy4x/preact-ui@16.6.0`] }
  expect(milestoneFirst(fix, [fix, onJsr], none)).toBe(blocked.issue)
  const pipelines = `pipelines spy4x/seed pull_request_metadata 20 after 2231`
  const mixed = { ...blocked, waitsOn: [`not before 2026-12-01`, pipelines, `acme/dotfiles#9`] }
  expect(milestoneFirst(fix, [fix, mixed], none)).toBe(blocked.issue)
  for (const waitsOn of [[], [`not before 2026-12-01`], [pipelines]]) {
    const free = { ...blocked, waitsOn }
    expect([waitsOn, milestoneFirst(fix, [fix, free], none)]).toEqual([waitsOn, null])
  }
})

const seedStopped = inputs({ stops: new Map([[`seed`, `paused by the owner`]]) })
const waiting = (...waitsOn: string[]) =>
  milestone(`acme/ringmaster#268`, { status: QueueStatus.Waiting, waitsOn })

Deno.test(`a milestone item waiting only on an issue of a stopped project does not hold`, () => {
  const work = waiting(`acme/seed#1180`)
  expect(milestoneFirst(fix, [fix, work], seedStopped)).toBe(null)
})

Deno.test(`a milestone item waiting on an issue of a live project holds`, () => {
  const work = waiting(`acme/seed#1180`)
  expect(milestoneFirst(fix, [fix, work], none)).toBe(work.issue)
})

Deno.test(`a milestone item waiting on several issues of a stopped project does not hold`, () => {
  const work = waiting(`acme/seed#1180`, `acme/seed#1181`)
  expect(milestoneFirst(fix, [fix, work], seedStopped)).toBe(null)
})

Deno.test(`a milestone item waiting on a stopped and a live project's issue holds`, () => {
  const work = waiting(`acme/seed#1180`, `acme/other#2`)
  expect(milestoneFirst(fix, [fix, work], seedStopped)).toBe(work.issue)
})

Deno.test(`a milestone item waiting on a stopped project's issue and a JSR version holds`, () => {
  const work = waiting(`acme/seed#1180`, `jsr:@spy4x/platform@1.2.3`)
  expect(milestoneFirst(fix, [fix, work], seedStopped)).toBe(work.issue)
})

Deno.test(`a milestone item waiting on a stopped project's issue and pipelines does not hold`, () => {
  const work = waiting(`acme/seed#1180`, `pipelines spy4x/seed pull_request_metadata 20 after 2231`)
  expect(milestoneFirst(fix, [fix, work], seedStopped)).toBe(null)
})

Deno.test(`a queued milestone item holds whatever project is stopped`, () => {
  const work = milestone(`acme/ringmaster#268`, { waitsOn: [`acme/seed#1180`] })
  expect(milestoneFirst(fix, [fix, work], seedStopped)).toBe(work.issue)
})

Deno.test(`a milestone item waiting on an issue of its own stopped project does not hold`, () => {
  const work = waiting(`acme/ringmaster#5`)
  const stopped = inputs({ stops: new Map([[`ringmaster`, `paused by the owner`]]) })
  expect(milestoneFirst(fix, [fix, work], stopped)).toBe(null)
})

Deno.test(`a tooling item the milestone needs through a chain of waits is never held`, () => {
  const work = milestone(`acme/ringmaster#268`, {
    status: QueueStatus.Waiting,
    waitsOn: [`acme/ringmaster#300`],
  })
  const link = item(`acme/ringmaster#300`, {
    status: QueueStatus.Waiting,
    waitsOn: [fix.issue],
  })
  expect(milestoneFirst(fix, [fix, work, link], none)).toBe(null)
  const direct = { ...work, waitsOn: [fix.issue] }
  expect(milestoneFirst(fix, [fix, direct], none)).toBe(null)
})

Deno.test(`a tooling item with a handoff or a merge to finish is never held`, () => {
  const work = milestone(`acme/ringmaster#268`)
  const held = (over: Parameters<typeof inputs>[0]) =>
    milestoneFirst(fix, [fix, work], inputs(over))
  expect(held({ handoffs: new Map([[fix.issue, `Next: open the PR.`]]) })).toBe(null)
  expect(held({ mergeAfter: [fix.issue] })).toBe(null)
  expect(held({ mergeStopped: [fix.issue] })).toBe(null)
})

Deno.test(`a tooling item with a stored handoff is never held`, () => {
  const stored = { ...fix, handoff: `Next: open the PR.` }
  expect(milestoneFirst(stored, [stored, milestone(`acme/ringmaster#268`)], none)).toBe(null)
})

Deno.test(`another item's handoff or merge to finish does not free a tooling item`, () => {
  const work = milestone(`acme/ringmaster#268`)
  const other = `acme/ringmaster#1`
  const over = {
    handoffs: new Map([[other, `Next: open the PR.`]]),
    mergeAfter: [other],
    mergeStopped: [other],
  }
  expect(milestoneFirst(fix, [fix, work], inputs(over))).toBe(work.issue)
})

Deno.test(`the reason names the first milestone item by rank`, () => {
  const later = milestone(`acme/ringmaster#10`, { rank: 7 })
  const first = milestone(`acme/ringmaster#268`, { rank: 3 })
  const held = milestoneFirst(fix, [fix, later, first], none)
  expect(held).toBe(`acme/ringmaster#268`)
  expect(toolingWaits(held!)).toBe(`tooling waits while acme/ringmaster#268 is open`)
})
