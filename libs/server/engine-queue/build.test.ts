import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { aliasMap, asIs, canonOf } from "./aliases.ts"
import {
  anyIssueClosed,
  BLOCKER_STATES_MAX,
  dropClosedWaiting,
  hasRetiredBacklog,
  queueBlockers,
  refreshBlockers,
  replan,
  requeueReason,
  requeueWaiting,
  type Rows,
  syncExclusive,
  waitOnBlockers,
} from "./build.ts"
import { ghCli, ISSUES_MAX } from "./github.ts"
import { type QueueItem, QueueStatus } from "./queue.ts"
import { readOnlyGitHub } from "./read-only.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { item } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)
const REGISTERED = new Set([`shop`, `seed`, `oko`, `new`, `old`])
const rowsOf = (...items: QueueItem[]): Rows => ({
  items: new Map(items.map((i) => [i.issue, i])),
  changed: new Set(),
  handoffGone: new Set(),
})
const plan = (...refs: string[]) => refs.map((ref) => ({ issue: ref, title: `new`, source: `p1` }))
const NO_MERGES = { mergeAfter: [], mergeStopped: [] }
/** A client for passes that list no issue, so no change is read. */
const GH = ghCli(fakeGh().exec)
const UNCHANGED = () => Promise.resolve(null)

Deno.test(`a planned queued item that finishes a merge keeps its reason and waits, and gets its rank`, () => {
  const kept = { reason: `the merge stopped`, waitsOn: [`acme/seed#9`], rank: 7 }
  const rows = rowsOf(
    item(`acme/seed#1`, kept),
    item(`acme/seed#2`, kept),
    item(`acme/seed#3`, kept),
  )
  replan(rows, plan(`acme/seed#1`, `acme/seed#2`, `acme/seed#3`), {
    mergeAfter: [`acme/seed#1`],
    mergeStopped: [`acme/seed#2`],
  })
  const get = (ref: string) => rows.items.get(ref)!
  for (const [ref, rank] of [[`acme/seed#1`, 1], [`acme/seed#2`, 2]] as const) {
    expect(get(ref)).toMatchObject({
      status: QueueStatus.Queued,
      reason: `the merge stopped`,
      waitsOn: [`acme/seed#9`],
      rank,
      title: `new`,
    })
  }
  expect(get(`acme/seed#3`).waitsOn).toEqual([])
})

Deno.test(`a plan that no longer lists an item keeps it for merge_after, not for merge_stopped alone`, () => {
  const rows = rowsOf(item(`acme/seed#1`), item(`acme/seed#2`), item(`acme/seed#3`))
  replan(rows, plan(), {
    mergeAfter: [`acme/seed#1`, `acme/seed#3`],
    mergeStopped: [`acme/seed#2`, `acme/seed#3`],
  })
  const get = (ref: string) => rows.items.get(ref)!
  expect(get(`acme/seed#1`).status).toBe(QueueStatus.Queued)
  expect(get(`acme/seed#3`).status).toBe(QueueStatus.Queued)
  expect(get(`acme/seed#2`)).toMatchObject({
    status: QueueStatus.Dropped,
    reason: `no longer a candidate`,
  })
  expect([...rows.changed]).toEqual([`acme/seed#2`])
})

/** `repo`'s open issues as read: `count` of them, numbered from 2. */
const listOf = (repo: string, count: number) => ({
  repo,
  issues: Array.from({ length: count }, (_, i) => issue(i + 2)),
})
const LEFT = { rank: 7, handoff: `Next: open the PR.`, source: `p1`, reason: `kept` }

for (const repo of [`acme/seed`, `Acme/Seed`]) {
  Deno.test(`a plan keeps a queued item that the full list of ${repo} does not hold`, () => {
    const left = { ...LEFT, waitsOn: [`acme/seed#9`], status: QueueStatus.Queued }
    const rows = rowsOf(item(`acme/seed#1`, left))
    replan(rows, plan(), NO_MERGES, [], new Set(), [listOf(repo, ISSUES_MAX)])
    expect(rows.items.get(`acme/seed#1`)).toMatchObject(left)
    expect([...rows.changed]).toEqual([])
  })
}

for (
  const [why, ref, list] of [
    [`its full list holds`, `acme/seed#2`, listOf(`acme/seed`, ISSUES_MAX)],
    [`a list one short of full does not hold`, `acme/seed#1`, listOf(`acme/seed`, ISSUES_MAX - 1)],
    [`only another repository's full list lacks`, `acme/seed#1`, listOf(`acme/oko`, ISSUES_MAX)],
  ] as const
) {
  Deno.test(`a plan drops a queued item that ${why}`, () => {
    const rows = rowsOf(item(ref, LEFT))
    replan(rows, plan(), NO_MERGES, [], new Set(), [list])
    expect(rows.items.get(ref)).toMatchObject({
      status: QueueStatus.Dropped,
      reason: `no longer a candidate`,
      handoff: null,
    })
  })
}

for (
  const [why, ref, count, exclusive] of [
    [`its full list does not hold`, `acme/seed#1`, ISSUES_MAX, true],
    [`its full list holds without the label`, `acme/seed#2`, ISSUES_MAX, false],
    [`a list one short of full does not hold`, `acme/seed#1`, ISSUES_MAX - 1, false],
  ] as const
) {
  Deno.test(`an exclusive item that ${why} is left ${exclusive ? `` : `not `}exclusive`, () => {
    const rows = rowsOf(item(ref, { exclusive: true }))
    syncExclusive(rows, [listOf(`acme/seed`, count)])
    expect(rows.items.get(ref)!.exclusive).toBe(exclusive)
  })
}

Deno.test(`a plan that no longer lists a parked item with stored merges keeps it queued`, () => {
  const merges = [{ pr: `acme/seed#8`, head: `a`.repeat(40) }]
  const rows = rowsOf(item(`acme/seed#1`, { rank: 0, merges }), item(`acme/seed#2`))
  replan(rows, plan(), NO_MERGES)
  expect(rows.items.get(`acme/seed#1`)).toMatchObject({
    status: QueueStatus.Queued,
    reason: null,
    merges,
  })
  expect(rows.items.get(`acme/seed#2`)?.status).toBe(QueueStatus.Dropped)
  expect([...rows.changed]).toEqual([`acme/seed#2`])
})

Deno.test(`a plan that no longer lists an item drops its handoff, a listed item keeps its own`, () => {
  const rows = rowsOf(
    item(`acme/seed#1`, { handoff: `H` }),
    item(`acme/seed#2`, { handoff: `H` }),
  )
  replan(rows, plan(`acme/seed#2`), NO_MERGES)
  expect(rows.items.get(`acme/seed#1`)).toMatchObject({
    status: QueueStatus.Dropped,
    handoff: null,
  })
  expect(rows.items.get(`acme/seed#2`)).toMatchObject({
    status: QueueStatus.Queued,
    handoff: `H`,
  })
})

Deno.test(`a queued item whose release the tick cuts stays when the plan no longer holds it`, () => {
  const reason = `its PRs merged; the tick cuts its release`
  const rows = rowsOf(
    item(`acme/seed#1`, { reason, handoff: `H` }),
    item(`acme/seed#2`, { reason, handoff: `H` }),
  )
  replan(rows, plan(), NO_MERGES, [`acme/seed#1`])
  expect(rows.items.get(`acme/seed#1`)).toMatchObject({ status: QueueStatus.Queued, reason })
  expect(rows.items.get(`acme/seed#2`)).toMatchObject({
    status: QueueStatus.Dropped,
    reason: `no longer a candidate`,
  })
})

Deno.test(`a plan that no longer lists an item keeps it when its PRs cannot merge on green`, () => {
  const stuck = `its PR acme/seed#8 cannot merge on green`
  const rows = rowsOf(
    item(`acme/seed#1`, { reason: stuck, handoff: `H` }),
    item(`acme/seed#2`, { reason: `its PR acme/seed#8 was closed unmerged`, handoff: `H` }),
  )
  replan(rows, plan(), NO_MERGES)
  expect(rows.items.get(`acme/seed#1`)).toMatchObject({
    status: QueueStatus.Queued,
    reason: stuck,
    handoff: `H`,
  })
  expect(rows.items.get(`acme/seed#2`)?.status).toBe(QueueStatus.Dropped)
})

Deno.test(`a plan that no longer lists an item keeps it when a closed PR left steps`, () => {
  const reason = `its PR acme/seed#8 was closed unmerged; steps of its merges are left`
  const rows = rowsOf(item(`acme/seed#1`, { reason, handoff: `H` }))
  replan(rows, plan(), NO_MERGES)
  expect(rows.items.get(`acme/seed#1`)).toMatchObject({
    status: QueueStatus.Queued,
    reason,
    handoff: `H`,
  })
})

Deno.test(`a queued item with a pipeline watch stays, with its handoff, when the plan no longer holds it`, () => {
  const rows = rowsOf(
    item(`acme/seed#1`, { handoff: `H` }),
    item(`acme/seed#2`, { handoff: `H` }),
  )
  replan(rows, plan(), NO_MERGES, [], new Set([`acme/seed#1`]))
  expect(rows.items.get(`acme/seed#1`)).toMatchObject({ status: QueueStatus.Queued, handoff: `H` })
  expect(rows.items.get(`acme/seed#2`)).toMatchObject({
    status: QueueStatus.Dropped,
    reason: `no longer a candidate`,
  })
})

Deno.test(`a dropped item that finishes a merge is queued again by a plan that lists it`, () => {
  const rows = rowsOf(item(`acme/seed#1`, { status: QueueStatus.Dropped, reason: `closed` }))
  replan(rows, plan(`acme/seed#1`), { mergeAfter: [`acme/seed#1`], mergeStopped: [] })
  expect(rows.items.get(`acme/seed#1`)).toMatchObject({ status: QueueStatus.Queued, reason: null })
})

Deno.test(`a plan never puts an item that finishes a merge in waiting, nor reads its blockers`, async () => {
  const fake = fakeGh()
  const open = {
    number: 9,
    state: `open`,
    repository_url: `https://api.github.com/repos/acme/seed`,
  }
  for (const n of [1, 2, 3]) fake.blockedBy.set(`acme/seed#${n}`, [open])
  const rows = rowsOf(item(`acme/seed#1`), item(`acme/seed#2`), item(`acme/seed#3`))
  const refs = plan(`acme/seed#1`, `acme/seed#2`, `acme/seed#3`)
  const lines = await waitOnBlockers(rows, ghCli(fake.exec), refs, {
    mergeAfter: [`acme/seed#1`],
    mergeStopped: [`acme/seed#2`],
  })
  expect(lines).toEqual([`acme/seed#3 waits: blocked by acme/seed#9`])
  expect(rows.items.get(`acme/seed#1`)?.status).toBe(QueueStatus.Queued)
  expect(rows.items.get(`acme/seed#2`)?.status).toBe(QueueStatus.Queued)
  expect(rows.items.get(`acme/seed#3`)?.status).toBe(QueueStatus.Waiting)
  expect(fake.calls.length).toBe(1)
})

Deno.test(`a waiting item on a published JSR version is queued, and GitHub is not asked about it`, async () => {
  const met = `jsr:@spy4x/platform@1.2.3`
  const unmet = `jsr:@spy4x/platform@1.2.4`
  const waiting = (number: number, waitsOn: string[]) =>
    item(`acme/seed#${number}`, { status: QueueStatus.Waiting, waitsOn })
  const rows = rowsOf(waiting(1, [unmet, met]), waiting(2, [unmet]))
  const fake = fakeGh()
  const { states } = await refreshBlockers(rows, ghCli(fake.exec))
  const lines = await requeueWaiting(rows, states, [], new Map([[met, met]]), NOW, GH)
  expect(lines).toEqual([`queued acme/seed#1 again: ${met} is published`])
  expect(rows.items.get(`acme/seed#2`)?.status).toBe(QueueStatus.Waiting)
  expect(fake.calls).toEqual([])
})

Deno.test(`a waiting item is queued on its start date, and GitHub is not asked about it`, async () => {
  const waiting = (number: number, date: string) =>
    item(`acme/seed#${number}`, { status: QueueStatus.Waiting, waitsOn: [`not before ${date}`] })
  const rows = rowsOf(waiting(1, `2026-11-12`), waiting(2, `2026-11-13`))
  const fake = fakeGh()
  const { states } = await refreshBlockers(rows, ghCli(fake.exec))
  const lines = await requeueWaiting(rows, states, [], new Map(), NOW, GH)
  expect(lines).toEqual([`queued acme/seed#1 again: its start date 2026-11-12 arrived`])
  expect(rows.items.get(`acme/seed#2`)?.status).toBe(QueueStatus.Waiting)
  expect(fake.calls).toEqual([])
})

/** {@link requeueReason} for a waiting row of `waitsOn`, with only `published` published. */
const reasonOf = (waitsOn: string[], published: string[] = []) =>
  requeueReason(
    anyIssueClosed(ghCli(fakeGh().exec)),
    item(`acme/seed#1`, { status: QueueStatus.Waiting, waitsOn }),
    UNCHANGED,
    new Map(published.map((ref) => [ref, ref])),
    NOW,
  )
const ARRIVED = `not before 2026-11-12`
const VERSION = `jsr:@spy4x/platform@1.2.3`

Deno.test(`an arrived start date with no JSR wait queues the item again`, async () => {
  expect(await reasonOf([ARRIVED])).toBe(`its start date 2026-11-12 arrived`)
})

Deno.test(`an arrived start date whose JSR version is published queues it again, first entry named`, async () => {
  expect(await reasonOf([ARRIVED, VERSION], [VERSION])).toBe(`its start date 2026-11-12 arrived`)
})

Deno.test(`an arrived start date keeps waiting on a JSR version not counted as published`, async () => {
  // A version that is unpublished, whose read failed or whose release is unfinished never reaches
  // `published`: the caller leaves all three out.
  expect(await reasonOf([ARRIVED, VERSION])).toBeNull()
  expect(await reasonOf([VERSION, ARRIVED])).toBeNull()
})

Deno.test(`with one of two versions published, the published one names the requeue, not the date`, async () => {
  const other = `jsr:@spy4x/other@2.0.0`
  expect(await reasonOf([ARRIVED, VERSION, other], [VERSION])).toBe(`${VERSION} is published`)
})

Deno.test(`a JSR version met by a newer one queues the item again, the newer one named`, async () => {
  const newer = `jsr:@spy4x/platform@99.0.0`
  const row = item(`acme/seed#1`, { status: QueueStatus.Waiting, waitsOn: [VERSION] })
  const github = anyIssueClosed(ghCli(fakeGh().exec))
  expect(await requeueReason(github, row, UNCHANGED, new Map([[VERSION, newer]]), NOW))
    .toBe(`${newer} is published, newer than the awaited ${VERSION}`)
})

Deno.test(`closed issues queue no item again that still waits on an unpublished version`, async () => {
  const closed = () => `every issue it waits on is closed`
  const row = item(`acme/seed#1`, {
    status: QueueStatus.Waiting,
    waitsOn: [`acme/seed#2`, VERSION],
  })
  expect(await requeueReason(closed, row, UNCHANGED, new Map(), NOW)).toBe(null)
  expect(await requeueReason(closed, row, UNCHANGED, new Map([[VERSION, VERSION]]), NOW))
    .toBe(`${VERSION} is published`)
})

Deno.test(`a pipelines hold never asks GitHub, and alone queues nothing again`, async () => {
  const hold = `pipelines acme/seed pull_request_metadata 20 after 2231`
  const asked: string[] = []
  const github = {
    ...ghCli(fakeGh().exec),
    isOpen: (ref: string) => {
      asked.push(ref)
      return Promise.resolve(false)
    },
  }
  const row = item(`acme/seed#1`, { status: QueueStatus.Waiting, waitsOn: [hold] })
  const sample = { ...row, waitsOn: [`sample acme/seed 600 after 8676`] }
  expect(await requeueReason(anyIssueClosed(github), sample, UNCHANGED, new Map(), NOW)).toBe(null)
  expect(await requeueReason(anyIssueClosed(github), row, UNCHANGED, new Map(), NOW)).toBe(null)
  expect(asked).toEqual([])
  const both = { ...row, waitsOn: [hold, `acme/seed#2`] }
  expect(await requeueReason(anyIssueClosed(github), both, UNCHANGED, new Map(), NOW))
    .toBe(`an issue it waits on is closed`)
  expect(asked).toEqual([`acme/seed#2`])
})

Deno.test(`the first entry of waits_on that holds names why an item is queued again`, async () => {
  const met = `jsr:@spy4x/platform@1.2.3`
  const date = `not before 2026-11-12`
  const waiting = (number: number, waitsOn: string[]) =>
    item(`acme/seed#${number}`, { status: QueueStatus.Waiting, waitsOn })
  const rows = rowsOf(waiting(1, [date, met]), waiting(2, [met, date]))
  const lines = await requeueWaiting(rows, new Map(), [], new Map([[met, met]]), NOW, GH)
  expect(lines).toEqual([
    `queued acme/seed#1 again: its start date 2026-11-12 arrived`,
    `queued acme/seed#2 again: ${met} is published`,
  ])
})

Deno.test(`a plan queues new issues by rank and drops queued ones it no longer holds`, () => {
  const rows = rowsOf(item(`acme/seed#1`, { rank: 4 }), item(`acme/seed#2`, { rank: 5 }))
  replan(rows, plan(`acme/seed#3`, `acme/seed#1`), NO_MERGES)
  const get = (ref: string) => rows.items.get(ref)!
  expect(get(`acme/seed#3`)).toMatchObject({ rank: 1, status: QueueStatus.Queued, title: `new` })
  expect(get(`acme/seed#1`)).toMatchObject({ rank: 2, source: `p1` })
  expect(get(`acme/seed#2`)).toMatchObject({
    status: QueueStatus.Dropped,
    reason: `no longer a candidate`,
  })
  expect([...rows.changed].sort()).toEqual([`acme/seed#1`, `acme/seed#2`, `acme/seed#3`])
})

Deno.test(`a plan queues a dropped item again, keeps a waiting one, and never drops an unblock item`, () => {
  const rows = rowsOf(
    item(`acme/seed#1`, { status: QueueStatus.Dropped, reason: `closed` }),
    item(`acme/seed#2`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#9`] }),
    item(`acme/oko#3`, { source: `unblock:acme/seed#2`, rank: 0 }),
    item(`acme/oko#4`, { source: `unblock:acme/seed#2`, rank: 0 }),
  )
  replan(rows, plan(`acme/seed#1`, `acme/seed#2`, `acme/oko#3`), NO_MERGES)
  const get = (ref: string) => rows.items.get(ref)!
  expect(get(`acme/seed#1`)).toMatchObject({ status: QueueStatus.Queued, reason: null, rank: 1 })
  expect(get(`acme/seed#2`)).toMatchObject({
    status: QueueStatus.Waiting,
    waitsOn: [`acme/seed#9`],
  })
  expect(get(`acme/oko#3`)).toMatchObject({ rank: 0, source: `unblock:acme/seed#2` })
  expect(get(`acme/oko#4`).status).toBe(QueueStatus.Queued)
})

Deno.test(`#1907 replan keeps a queued unfinished item, in the plan or not, and re-sources a dropped one`, () => {
  const kept = { source: `unfinished`, rank: 0, handoff: `Continue on fix/x.` }
  const rows = rowsOf(
    item(`acme/seed#1`, kept),
    item(`acme/seed#2`, kept),
    item(`acme/seed#3`, { ...kept, status: QueueStatus.Dropped, reason: `closed` }),
    item(`acme/seed#4`, { ...kept, status: QueueStatus.Dropped, reason: `closed` }),
  )
  replan(rows, plan(`acme/seed#1`, `acme/seed#3`), NO_MERGES)
  const get = (ref: string) => rows.items.get(ref)!
  for (const ref of [`acme/seed#1`, `acme/seed#2`]) {
    expect(get(ref)).toMatchObject({ ...kept, status: QueueStatus.Queued })
  }
  expect(get(`acme/seed#3`)).toMatchObject({ status: QueueStatus.Queued, source: `p1`, rank: 2 })
  expect(get(`acme/seed#4`)).toMatchObject({ status: QueueStatus.Dropped, reason: `closed` })
})

Deno.test(`what a focus item waits on in another repository is queued first, through waiting chains`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/oko#5`, fake.view(issue(5, [`p4-low`]), `acme/oko`))
  fake.views.set(`acme/seed#7`, fake.view(issue(7), `acme/seed`))
  fake.views.set(`acme/seed#8`, { ...fake.view(issue(8), `acme/seed`), state: `CLOSED` })
  const rows = rowsOf(
    item(`acme/shop#1`, {
      status: QueueStatus.Waiting,
      waitsOn: [`acme/oko#4`, `acme/shop#2`, `stranger/x#1`],
    }),
    item(`acme/oko#4`, { status: QueueStatus.Waiting, waitsOn: [`acme/oko#5`] }),
    item(`acme/shop#2`, {
      status: QueueStatus.Waiting,
      waitsOn: [`acme/seed#7`, `acme/seed#8`],
    }),
  )
  const lines = await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)
  expect(lines).toEqual([
    `queued acme/seed#7 first: acme/shop#2 waits on it`,
    `queued acme/oko#5 first: acme/shop#1 waits on it`,
  ])
  expect(rows.items.get(`acme/seed#7`)).toMatchObject({
    rank: 0,
    source: `unblock:acme/shop#2`,
    status: QueueStatus.Queued,
  })
  expect(rows.items.has(`acme/seed#8`)).toBe(false)
  expect(fake.calls.some((argv) => argv.includes(`stranger/x`))).toBe(false)
})

Deno.test(`a waiting item's blocker labelled needs-consumer is still queued as an unblock item`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/seed#7`, fake.view(issue(7, [`needs-consumer`]), `acme/seed`))
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#7`] }),
  )
  await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)
  expect(rows.items.get(`acme/seed#7`)).toMatchObject({
    source: `unblock:acme/shop#1`,
    status: QueueStatus.Queued,
  })
})

Deno.test(`a waiting needs-consumer item does not promote its blocker and releases an existing unblock row`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/seed#7`, fake.view(issue(7, [`needs-consumer`]), `acme/seed`))
  fake.views.set(`acme/seed#8`, fake.view(issue(8, [`needs-consumer`]), `acme/seed`))
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#7`, `acme/seed#8`] }),
    item(`acme/seed#8`, { source: `unblock:acme/shop#1`, rank: 0, status: QueueStatus.Queued }),
  )
  const needsConsumer = new Set([`acme/shop#1`, `acme/seed#7`, `acme/seed#8`])
  const lines = await queueBlockers(
    rows,
    ghCli(fake.exec),
    [`acme/shop`],
    REGISTERED,
    NOW,
    asIs,
    new Set(),
    null,
    new Set(),
    new Map(),
    needsConsumer,
  )
  expect(rows.items.has(`acme/seed#7`)).toBe(false)
  expect(rows.items.get(`acme/seed#8`)).toMatchObject({
    source: `backlog`,
    status: QueueStatus.Queued,
  })
  expect(rows.items.get(`acme/seed#8`)!.rank).toBeGreaterThan(0)
  expect(lines).toEqual([`released acme/seed#8: acme/shop#1 no longer waits on it`])
})

Deno.test(`a waiting needs-consumer item matched via alias and case does not promote its blocker`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/seed#7`, fake.view(issue(7, [`needs-consumer`]), `acme/seed`))
  const canon = canonOf(aliasMap([{ repo: `acme/old`, id: 7, name: `acme/new` }]))
  const rows = rowsOf(
    item(`Acme/New#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#7`] }),
  )
  const needsConsumer = new Set([`acme/old#1`])
  const lines = await queueBlockers(
    rows,
    ghCli(fake.exec),
    [`Acme/New`],
    REGISTERED,
    NOW,
    canon,
    new Set(),
    null,
    new Set(),
    new Map(),
    needsConsumer,
  )
  expect(rows.items.has(`acme/seed#7`)).toBe(false)
  expect(lines).toEqual([])
})

Deno.test(`a real waiting item queues a needs-consumer blocker transitively through a waiting needs-consumer item`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/seed#8`, fake.view(issue(8, [`needs-consumer`]), `acme/seed`))
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#7`] }),
    item(`acme/seed#7`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#8`] }),
  )
  const needsConsumer = new Set([`acme/seed#7`, `acme/seed#8`])
  const lines = await queueBlockers(
    rows,
    ghCli(fake.exec),
    [`acme/shop`, `acme/seed`],
    REGISTERED,
    NOW,
    asIs,
    new Set(),
    null,
    new Set(),
    new Map(),
    needsConsumer,
  )
  expect(lines).toEqual([`queued acme/seed#8 first: acme/shop#1 waits on it`])
  expect(rows.items.get(`acme/seed#8`)).toMatchObject({
    source: `unblock:acme/shop#1`,
    rank: 0,
    status: QueueStatus.Queued,
  })
})

Deno.test(`a released waiting needs-consumer unblock item does not re-seed work to promote its blockers`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/seed#7`, fake.view(issue(7, [`needs-consumer`]), `acme/seed`))
  const rows = rowsOf(
    item(`acme/shop#1`, {
      source: `unblock:acme/shop#5`,
      rank: 0,
      status: QueueStatus.Waiting,
      waitsOn: [`acme/seed#7`],
    }),
  )
  const needsConsumer = new Set([`acme/shop#1`, `acme/seed#7`])
  const lines = await queueBlockers(
    rows,
    ghCli(fake.exec),
    [`acme/shop`],
    REGISTERED,
    NOW,
    asIs,
    new Set(),
    null,
    new Set(),
    new Map(),
    needsConsumer,
  )
  expect(lines).toEqual([`released acme/shop#1: acme/shop#5 no longer waits on it`])
  expect(rows.items.get(`acme/shop#1`)).toMatchObject({
    source: `backlog`,
    status: QueueStatus.Waiting,
  })
  expect(rows.items.has(`acme/seed#7`)).toBe(false)
})

Deno.test(`#1907 an unfinished item keeps its place and handoff after the item it blocks stops waiting`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/seed#7`, fake.view(issue(7), `acme/seed`))
  const kept = { source: `unfinished`, rank: 0, handoff: `Continue on fix/x.` }
  const root = item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#7`] })
  const rows = rowsOf(root, item(`acme/seed#7`, kept))
  const pass = () => queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)
  await pass()
  Object.assign(root, { status: QueueStatus.Queued, waitsOn: [] })
  await pass()
  replan(rows, [], NO_MERGES)
  expect(rows.items.get(`acme/seed#7`)).toMatchObject({ ...kept, status: QueueStatus.Queued })
})

Deno.test(`a blocker gh cannot read is reported as not read`, async () => {
  const fake = fakeGh()
  fake.failing.add(`acme/seed#7`)
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#7`] }),
  )
  const unread = new Set<string>()
  const gh = ghCli(fake.exec)
  await queueBlockers(rows, gh, [`acme/shop`], REGISTERED, NOW, asIs, new Set(), null, unread)
  expect([...unread]).toEqual([`acme/seed#7`])
  expect(rows.items.has(`acme/seed#7`)).toBe(false)
})

Deno.test(`a blocker of a project that is not registered is not queued`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/gone#4`, fake.view(issue(4), `acme/gone`))
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/gone#4`] }),
  )
  expect(await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)).toEqual([])
  expect([...rows.items.keys()]).toEqual([`acme/shop#1`])
  expect([...rows.changed]).toEqual([])
})

Deno.test(`a queued unblock row of a project that is not registered is dropped, not kept as unblock`, async () => {
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/gone#4`] }),
    item(`acme/gone#4`, { source: `unblock:acme/shop#1`, rank: 0 }),
  )
  const lines = await queueBlockers(rows, ghCli(fakeGh().exec), [`acme/shop`], REGISTERED, NOW)
  expect(lines).toEqual([`dropped acme/gone#4: its project gone is not registered`])
  expect(rows.items.get(`acme/gone#4`)).toMatchObject({
    status: QueueStatus.Dropped,
    reason: `no longer a candidate`,
    source: `unblock:acme/shop#1`,
  })
  expect([...rows.changed]).toEqual([`acme/gone#4`])
})

Deno.test(`a dropped row of a project that is not registered stays dropped`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/gone#4`, fake.view(issue(4), `acme/gone`))
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/gone#4`] }),
    item(`acme/gone#4`, { status: QueueStatus.Dropped, reason: `no longer a candidate` }),
  )
  expect(await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW))
    .toEqual([])
  expect(rows.items.get(`acme/gone#4`)).toMatchObject({
    status: QueueStatus.Dropped,
    source: `backlog`,
  })
  expect([...rows.changed]).toEqual([])
})

Deno.test(`a plan keeps a claimed item claimed and only gives it the new title`, () => {
  const claimed = item(`acme/seed#1`, { status: QueueStatus.Claimed, rank: 4, source: `p2` })
  const rows = rowsOf(claimed)
  replan(rows, plan(`acme/seed#1`), NO_MERGES)
  expect(rows.items.get(`acme/seed#1`)).toMatchObject({
    status: QueueStatus.Claimed,
    title: `new`,
    rank: 4,
    source: `p2`,
  })
})

Deno.test(`a plan that no longer holds a claimed item leaves it claimed`, () => {
  const rows = rowsOf(item(`acme/seed#1`, { status: QueueStatus.Claimed }))
  replan(rows, plan(), NO_MERGES)
  expect(rows.items.get(`acme/seed#1`)?.status).toBe(QueueStatus.Claimed)
  expect([...rows.changed]).toEqual([])
})

Deno.test(`a claimed blocker is not turned into a queued unblock item`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/seed#7`, fake.view(issue(7), `acme/seed`))
  const claimed = item(`acme/seed#7`, { status: QueueStatus.Claimed, rank: 4, source: `p2` })
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#7`] }),
    claimed,
  )
  expect(await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)).toEqual([])
  expect(rows.items.get(`acme/seed#7`)).toMatchObject({
    status: QueueStatus.Claimed,
    rank: 4,
    source: `p2`,
  })
  expect([...rows.changed]).toEqual([])
})

Deno.test(`a claimed unblock item no walk reaches is not released`, async () => {
  const source = `unblock:acme/shop#1`
  const rows = rowsOf(item(`acme/seed#7`, { status: QueueStatus.Claimed, rank: 0, source }))
  expect(await queueBlockers(rows, ghCli(fakeGh().exec), [`acme/shop`], REGISTERED, NOW)).toEqual(
    [],
  )
  expect(rows.items.get(`acme/seed#7`)).toMatchObject({ rank: 0, source })
  expect([...rows.changed]).toEqual([])
})

Deno.test(`a blocker nothing queued is queued in the root's own repository too, an unreadable one at the next tick`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/shop#3`, fake.view(issue(3), `acme/shop`))
  const rows = rowsOf(
    item(`acme/shop#1`, {
      status: QueueStatus.Waiting,
      waitsOn: [`acme/shop#3`, `acme/seed#4`],
    }),
  )
  expect(await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)).toEqual([
    `queued acme/shop#3 first: acme/shop#1 waits on it`,
  ])
  expect([...rows.items.keys()]).toEqual([`acme/shop#1`, `acme/shop#3`])
})

Deno.test(`a blocker its plan already queued in the root's own repository keeps its place`, async () => {
  const fake = fakeGh()
  const planned = item(`acme/shop#3`, { rank: 4, source: `p2` })
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/shop#3`] }),
    planned,
  )
  expect(await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)).toEqual([])
  expect(planned).toMatchObject({ rank: 4, source: `p2` })
  expect(fake.calls).toEqual([])
})

Deno.test(`a blocker this pass read as closed, a pull request or the owner's is not queued, without a read`, async () => {
  const fake = fakeGh()
  const refs = [2, 3, 4, 5].map((n) => `acme/shop#${n}`)
  const rows = rowsOf(item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: refs }))
  const states = new Map([
    [refs[0], { open: false, title: null }],
    [refs[1], { open: true, title: null, updatedAt: NOW.toISOString() }],
    [refs[2], { open: true, title: null, labels: [`manual`] }],
    [refs[3], { open: true, title: null, labels: [`needs-decision`] }],
  ])
  const lines = await queueBlockers(
    rows,
    ghCli(fake.exec),
    [`acme/shop`],
    REGISTERED,
    NOW,
    asIs,
    new Set(),
    states,
  )
  expect(lines).toEqual([])
  expect(fake.calls).toEqual([])
})

Deno.test(`an unblock item no waiting item reaches is released behind the queue`, async () => {
  const rows = rowsOf(
    item(`acme/seed#1`, { rank: 7 }),
    item(`acme/oko#2`, { source: `unblock:acme/shop#1`, rank: 0 }),
  )
  const lines = await queueBlockers(rows, ghCli(fakeGh().exec), [`acme/shop`], REGISTERED, NOW)
  expect(lines).toEqual([`released acme/oko#2: acme/shop#1 no longer waits on it`])
  expect(rows.items.get(`acme/oko#2`)).toMatchObject({ source: `backlog`, rank: 8 })
})

Deno.test(`what a released unblock item waits on is queued in the same pass`, async () => {
  const rows = rowsOf(
    item(`acme/shop#1`, {
      source: `unblock:acme/shop#5`,
      rank: 0,
      status: QueueStatus.Waiting,
      waitsOn: [`acme/seed#7`],
    }),
  )
  const fake = fakeGh()
  fake.views.set(`acme/seed#7`, fake.view(issue(7), `acme/seed`))
  const lines = await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)
  expect(lines).toEqual([
    `released acme/shop#1: acme/shop#5 no longer waits on it`,
    `queued acme/seed#7 first: acme/shop#1 waits on it`,
  ])
  expect(rows.items.get(`acme/seed#7`)).toMatchObject({ source: `unblock:acme/shop#1`, rank: 0 })
})

for (const status of [QueueStatus.Blocked, QueueStatus.Done]) {
  const name = QueueStatus[status].toLowerCase()

  Deno.test(`a planned ${name} item keeps its status, reason and waits and gets the new title`, () => {
    const kept = { status, reason: `kept`, waitsOn: [`acme/seed#9`], rank: 4 }
    const rows = rowsOf(item(`acme/seed#1`, kept))
    replan(rows, plan(`acme/seed#1`), NO_MERGES)
    expect(rows.items.get(`acme/seed#1`)).toMatchObject({ ...kept, title: `new` })
  })

  Deno.test(`a ${name} blocker is never queued as an unblock item`, async () => {
    const fake = fakeGh()
    fake.views.set(`acme/oko#4`, fake.view(issue(4), `acme/oko`))
    const rows = rowsOf(
      item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/oko#4`] }),
      item(`acme/oko#4`, { status, reason: `kept` }),
    )
    expect(await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)).toEqual([])
    expect(rows.items.get(`acme/oko#4`)).toMatchObject({
      status,
      reason: `kept`,
      source: `backlog`,
    })
  })
}

Deno.test(`a planned queued item at rank 0 keeps the waits its parked run named`, () => {
  const rows = rowsOf(item(`acme/seed#1`, { rank: 0, waitsOn: [`acme/oko#4`] }))
  replan(rows, plan(`acme/seed#1`), NO_MERGES)
  expect(rows.items.get(`acme/seed#1`)?.waitsOn).toEqual([`acme/oko#4`])
})

Deno.test(`a planned queued item behind rank 0 loses its waits`, () => {
  const rows = rowsOf(item(`acme/seed#1`, { rank: 3, waitsOn: [`acme/oko#4`] }))
  replan(rows, plan(`acme/seed#1`), NO_MERGES)
  expect(rows.items.get(`acme/seed#1`)?.waitsOn).toEqual([])
})

Deno.test(`what a parked run waits on in another repository is queued first`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/oko#4`, fake.view(issue(4), `acme/oko`))
  const rows = rowsOf(item(`acme/shop#1`, { rank: 0, waitsOn: [`acme/oko#4`] }))
  expect(await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)).toEqual([
    `queued acme/oko#4 first: acme/shop#1 waits on it`,
  ])
})

Deno.test(`a done unblock item no walk reaches is not released to the backlog`, async () => {
  const done = { source: `unblock:acme/shop#1`, status: QueueStatus.Done, rank: 0 }
  const rows = rowsOf(item(`acme/oko#2`, done))
  expect(await queueBlockers(rows, ghCli(fakeGh().exec), [`acme/shop`], REGISTERED, NOW)).toEqual(
    [],
  )
  expect(rows.items.get(`acme/oko#2`)).toMatchObject(done)
})

Deno.test(`the exclusive label is mirrored for the repositories read, others keep theirs`, () => {
  const rows = rowsOf(
    item(`acme/seed#1`),
    item(`acme/seed#2`, { exclusive: true }),
    item(`acme/oko#3`, { exclusive: true }),
  )
  syncExclusive(rows, [{ repo: `acme/seed`, issues: [issue(1, [`exclusive`])] }])
  expect([...rows.items.values()].map((i) => i.exclusive)).toEqual([true, false, true])
})

Deno.test(`a waiting item is queued again when its issue changed or its last blocker closed on GitHub`, async () => {
  const fake = fakeGh()
  const github = ghCli(fake.exec)
  const at = new Date(`2026-11-10T00:00:00Z`)
  const waiting = (n: number, waitsOn: string[] = [], rank = n) =>
    item(`acme/seed#${n}`, {
      status: QueueStatus.Waiting,
      reason: `blocked by ${waitsOn.join(`, `)}`,
      waitsOn,
      updatedAt: at,
      rank,
    })
  const changed = { ...issue(1), updatedAt: `2026-11-10T00:00:01Z` }
  const same = { ...issue(2), updatedAt: at.toISOString() }
  const closed = (n: number) => ({ ...fake.view(issue(n), `acme/oko`), state: `CLOSED` })
  fake.views.set(`acme/oko#8`, closed(8))
  fake.views.set(`acme/oko#10`, closed(10))
  fake.views.set(`acme/OKO#10`, closed(10))
  fake.views.set(`acme/oko#9`, fake.view(issue(9), `acme/oko`))
  const rows = rowsOf(
    waiting(1, [`acme/oko#9`]),
    waiting(2, [`acme/oko#9`]),
    // 3 waits on an issue GitHub cannot find, which counts as open; 4 on one closed of two open.
    waiting(3, [`acme/oko#7`]),
    waiting(4, [`acme/oko#9`, `acme/oko#8`], 0),
    // 6 waits on two issues, both closed, the second in another letter case.
    waiting(6, [`acme/oko#8`, `acme/OKO#10`]),
    item(`acme/seed#5`),
  )
  const refreshed = await refreshBlockers(rows, github)
  expect(refreshed.lines).toEqual([])
  const lists = [{ repo: `acme/seed`, issues: [changed, same] }]
  fake.changes.set(`acme/seed#1`, {
    lastEditedAt: changed.updatedAt,
    editor: { login: `acme` },
  })
  const lines = await requeueWaiting(
    rows,
    refreshed.states,
    lists,
    new Map(),
    NOW,
    github,
  )
  expect(lines).toEqual([
    `queued acme/seed#1 again: its issue changed`,
    `queued acme/seed#6 again: every issue it waits on is closed`,
  ])
  expect(rows.items.get(`acme/seed#6`)).toMatchObject({
    status: QueueStatus.Queued,
    reason: null,
    waitsOn: [],
  })
  for (const n of [2, 3, 4]) {
    expect(rows.items.get(`acme/seed#${n}`)?.status).toBe(QueueStatus.Waiting)
  }
  expect([...rows.changed].sort()).toEqual([`acme/seed#1`, `acme/seed#6`])
  // The blockers, then who changed the one updated issue, then replacement checks on closed blockers.
  expect(fake.calls.map((argv) => argv.slice(0, 3))).toEqual([
    [`gh`, `api`, `graphql`],
    [`gh`, `api`, `graphql`],
    [`gh`, `issue`, `view`],
    [`gh`, `issue`, `view`],
  ])
})

/** 150 waiting items, each on its own closed blocker, and a GitHub that counts the refs per call. */
function manyBlockers() {
  const fake = fakeGh()
  const count = 150
  const rows = rowsOf(
    ...Array.from({ length: count }, (_, i) =>
      item(`acme/seed#${i + 1}`, {
        status: QueueStatus.Waiting,
        waitsOn: [`acme/oko#${i + 1}`],
        rank: i + 1,
      })),
  )
  for (let n = 1; n <= count; n++) {
    fake.views.set(`acme/oko#${n}`, { ...fake.view(issue(n), `acme/oko`), state: `CLOSED` })
  }
  const real = ghCli(fake.exec)
  const sizes: number[] = []
  const github = {
    blockerStates: (refs: readonly string[]) => {
      sizes.push(refs.length)
      return real.blockerStates(refs)
    },
  }
  return { fake, rows, github, sizes, count }
}

Deno.test(`every waiting item's blockers are read each tick, at most the cap per GitHub call`, async () => {
  const { fake, rows, github, sizes, count } = manyBlockers()
  const { states, lines } = await refreshBlockers(rows, github)
  expect(lines).toEqual([])
  expect(sizes).toEqual([BLOCKER_STATES_MAX, count - BLOCKER_STATES_MAX])
  expect(states?.size).toBe(count)
  expect(states?.get(`acme/oko#${count}`)?.open).toBe(false)
  expect((await requeueWaiting(rows, states, [], new Map(), NOW, ghCli(fake.exec))).length).toBe(
    count,
  )
})

Deno.test(`a failed blocker chunk logs one line and leaves only its blockers unread`, async () => {
  const { fake, rows, github, count } = manyBlockers()
  fake.failing.add(`acme/oko#${count}`)
  const { states, lines } = await refreshBlockers(rows, github)
  expect(lines).toEqual([`could not refresh blocker states: gh api graphql failed: HTTP 502`])
  expect(states?.size).toBe(BLOCKER_STATES_MAX)
  expect(states?.has(`acme/oko#${count}`)).toBe(false)
  // An unread blocker counts as open, so only the read items are queued again.
  expect((await requeueWaiting(rows, states, [], new Map(), NOW, ghCli(fake.exec))).length).toBe(
    BLOCKER_STATES_MAX,
  )
})

Deno.test(`a blocker refresh whose every chunk fails has no states and one line per chunk`, async () => {
  const { fake, rows, github, count } = manyBlockers()
  fake.failing.add(`acme/oko#1`)
  fake.failing.add(`acme/oko#${count}`)
  const { states, lines } = await refreshBlockers(rows, github)
  expect(states).toBe(null)
  expect(lines).toEqual([
    `could not refresh blocker states: gh api graphql failed: HTTP 502`,
    `could not refresh blocker states: gh api graphql failed: HTTP 502`,
  ])
})

Deno.test(`a blocker refresh with no blockers has empty states and calls GitHub for nothing`, async () => {
  const fake = fakeGh()
  const { states, lines } = await refreshBlockers(rowsOf(item(`acme/seed#1`)), ghCli(fake.exec))
  expect(states?.size).toBe(0)
  expect(lines).toEqual([])
  expect(fake.calls).toEqual([])
})

Deno.test(`a failed blocker refresh logs one line and queues nothing again`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/oko#8`, { ...fake.view(issue(8), `acme/oko`), state: `CLOSED` })
  fake.views.set(`acme/oko#9`, { ...fake.view(issue(9), `acme/oko`), state: `CLOSED` })
  fake.failing.add(`acme/oko#9`)
  const waiting = (n: number, waitsOn: string[]) =>
    item(`acme/seed#${n}`, { status: QueueStatus.Waiting, waitsOn })
  const rows = rowsOf(waiting(1, [`acme/oko#8`]), waiting(2, [`acme/oko#8`, `acme/oko#9`]))
  const refreshed = await refreshBlockers(rows, ghCli(fake.exec))
  expect(refreshed.states).toBe(null)
  expect(refreshed.lines).toEqual([
    `could not refresh blocker states: gh api graphql failed: HTTP 502`,
  ])
  expect(await requeueWaiting(rows, refreshed.states, [], new Map(), NOW, GH)).toEqual(
    [],
  )
  expect(rows.changed.size).toBe(0)
})

Deno.test(`a blocker with a stale in-progress claim is queued first, a live claim is not`, async () => {
  const fake = fakeGh()
  // Adding a label updates the issue.
  const claimed = (n: number) =>
    fake.view({ ...issue(n, [`in-progress`]), updatedAt: `2026-11-12T04:00:00Z` }, `acme/oko`)
  fake.views.set(`acme/oko#4`, claimed(4))
  fake.views.set(`acme/oko#5`, claimed(5))
  fake.labeled.set(`acme/oko#4`, [[`2026-11-10T00:00:00Z`]])
  fake.labeled.set(`acme/oko#5`, [[`2026-11-12T04:00:00Z`]])
  const rows = rowsOf(
    item(`acme/shop#1`, {
      status: QueueStatus.Waiting,
      waitsOn: [`acme/oko#4`, `acme/oko#5`],
    }),
  )
  expect(await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)).toEqual([
    `queued acme/oko#4 first: acme/shop#1 waits on it`,
  ])
})

/** A blocked-by entry for `repo#n`, open unless `state` says otherwise. */
const blocker = (repo: string, n: number, state = `open`) => ({
  number: n,
  state,
  repository_url: `https://api.github.com/repos/${repo}`,
})

const emptyList = { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] }
const repository = { nameWithOwner: `acme/store` }

Deno.test(`#1721 a dry replan batches hundreds of blocker lists, retaining registered names and plan order`, async () => {
  const refs = Array.from({ length: 369 }, (_, i) => `acme/shop#${i + 1}`)
  const rows = rowsOf(...refs.map((ref) => item(ref)))
  const queries: string[] = []
  const github = ghCli((args) => {
    const query = args[4] ?? ``
    queries.push(query)
    const data: Record<string, unknown> = {}
    for (
      const [, alias, n] of query.matchAll(
        /(r\d+): repository\(owner: "acme", name: "shop"\) \{ issue\(number: (\d+)\)/g,
      )
    ) {
      const nodes = [
        { repository, state: `OPEN`, number: Number(n) + 400 },
        { repository, state: `CLOSED`, number: 2 },
        { repository: { nameWithOwner: `acme/new` }, state: `OPEN`, number: 7 },
      ]
      data[alias] = { issue: { repository, blockedBy: { ...emptyList, totalCount: 3, nodes } } }
    }
    return Promise.resolve({ success: true, code: 0, stdout: JSON.stringify({ data }), stderr: `` })
  })
  const lines = await waitOnBlockers(
    rows,
    readOnlyGitHub(github),
    plan(...refs),
    NO_MERGES,
    RENAMED,
  )
  expect(queries.length).toBe(8)
  for (const query of queries) {
    expect(query.startsWith(`query=query {`)).toBe(true)
    expect(query.match(/blockedBy\(first: 100\)/g)!.length).toBeLessThanOrEqual(50)
  }
  expect(lines).toEqual(
    refs.map((ref, i) => `${ref} waits: blocked by acme/old#7, acme/shop#${i + 401}`),
  )
})

Deno.test(`#1721 only missing, private, failed or incomplete blocker lists need individual reads`, async () => {
  const refs = Array.from({ length: 8 }, (_, i) => `acme/shop#${i + 1}`)
  const rows = rowsOf(...refs.map((ref) => item(ref)))
  const fake = fakeGh()
  for (const ref of refs) fake.blockedBy.set(ref, [blocker(`acme/shop`, 10)])
  fake.failing.add(refs[7])
  const complete = { issue: { repository, blockedBy: emptyList } }
  const data = {
    r0: complete,
    r1: null,
    r2: { issue: null },
    r3: complete,
    r4: { issue: { repository, blockedBy: { ...emptyList, pageInfo: { hasNextPage: true } } } },
    r5: { issue: { repository, blockedBy: { ...emptyList, totalCount: 1 } } },
    r6: { issue: { repository, blockedBy: { ...emptyList, totalCount: 1, nodes: [null] } } },
  }
  const stdout = JSON.stringify({ data, errors: [{ path: [`r3`, `issue`, `blockedBy`] }] })
  const github = ghCli((args, options) =>
    args[2] === `graphql`
      ? Promise.resolve({ success: false, code: 1, stdout, stderr: `private` })
      : fake.exec(args, options)
  )
  const lines = await waitOnBlockers(rows, github, plan(...refs), NO_MERGES)
  expect(fake.calls.length).toBe(7)
  expect(lines).toEqual(refs.slice(1, 7).map((ref) => `${ref} waits: blocked by acme/shop#10`))
  expect(rows.items.get(refs[7])?.status).toBe(QueueStatus.Queued)
})

Deno.test(`a planned item with an open blocker waits on it at replan; an unreadable list keeps it queued`, async () => {
  const fake = fakeGh()
  fake.blockedBy.set(`acme/shop#1`, [
    blocker(`acme/seed`, 4),
    blocker(`acme/shop`, 3),
    blocker(`acme/oko`, 9, `closed`),
  ])
  fake.blockedBy.set(`acme/shop#5`, [blocker(`acme/seed`, 4)])
  fake.failing.add(`acme/shop#2`)
  const rows = rowsOf(
    item(`acme/shop#2`, { status: QueueStatus.Dropped, reason: `closed` }),
    item(`acme/shop#5`, { status: QueueStatus.Waiting, waitsOn: [`acme/shop#3`] }),
  )
  const refs = [`acme/shop#1`, `acme/shop#2`, `acme/shop#5`, `acme/shop#6`]
  replan(rows, plan(...refs), NO_MERGES)
  rows.changed.clear()
  const lines = await waitOnBlockers(rows, ghCli(fake.exec), plan(...refs), NO_MERGES)
  expect(lines).toEqual([`acme/shop#1 waits: blocked by acme/seed#4, acme/shop#3`])
  const get = (ref: string) => rows.items.get(ref)!
  expect(get(`acme/shop#1`)).toMatchObject({
    status: QueueStatus.Waiting,
    waitsOn: [`acme/seed#4`, `acme/shop#3`],
    reason: `blocked by acme/seed#4, acme/shop#3`,
  })
  expect(get(`acme/shop#2`)).toMatchObject({ status: QueueStatus.Queued, waitsOn: [] })
  expect(get(`acme/shop#5`).waitsOn).toEqual([`acme/shop#3`])
  expect(get(`acme/shop#6`).status).toBe(QueueStatus.Queued)
  expect([...rows.changed]).toEqual([`acme/shop#1`])
  const read = fake.calls.filter((call) => call.some((arg) => arg.includes(`blocked_by`)))
  expect(read.length).toBe(3)
})

Deno.test(`an open blocker holds a closed-unmerged item only when no steps are left`, async () => {
  const fake = fakeGh()
  const refs = [`acme/shop#1`, `acme/shop#2`]
  for (const ref of refs) fake.blockedBy.set(ref, [blocker(`acme/seed`, 4)])
  const reason = `its PR acme/shop#8 was closed unmerged`
  const rows = rowsOf(
    item(refs[0], { reason: `${reason}; steps of its merges are left` }),
    item(refs[1], { reason }),
  )
  await waitOnBlockers(rows, ghCli(fake.exec), plan(...refs), NO_MERGES)
  expect(rows.items.get(refs[0])?.status).toBe(QueueStatus.Queued)
  expect(rows.items.get(refs[1])?.status).toBe(QueueStatus.Waiting)
})

Deno.test(`a focus item replan puts in waiting gets its blocker in another repository queued first`, async () => {
  const fake = fakeGh()
  fake.blockedBy.set(`acme/shop#1`, [blocker(`acme/seed`, 4)])
  fake.views.set(`acme/seed#4`, fake.view(issue(4), `acme/seed`))
  const rows = rowsOf()
  const github = ghCli(fake.exec)
  replan(rows, plan(`acme/shop#1`), NO_MERGES)
  await waitOnBlockers(rows, github, plan(`acme/shop#1`), NO_MERGES)
  expect(await queueBlockers(rows, github, [`acme/shop`], REGISTERED, NOW)).toEqual([
    `queued acme/seed#4 first: acme/shop#1 waits on it`,
  ])
  expect(rows.items.get(`acme/seed#4`)).toMatchObject({
    source: `unblock:acme/shop#1`,
    rank: 0,
    status: QueueStatus.Queued,
  })
})

Deno.test(`a renamed repository's issue waits on a same-repository blocker GitHub lists under the new name, and queues it under the registered one`, async () => {
  const fake = fakeGh()
  fake.renames.set(`acme/shop`, `acme/store`)
  fake.blockedBy.set(`acme/shop#1`, [blocker(`acme/store`, 3)])
  fake.views.set(`acme/shop#3`, fake.view(issue(3), `acme/shop`))
  const rows = rowsOf()
  const github = ghCli(fake.exec)
  replan(rows, plan(`acme/shop#1`), NO_MERGES)
  await waitOnBlockers(rows, github, plan(`acme/shop#1`), NO_MERGES)
  expect(rows.items.get(`acme/shop#1`)).toMatchObject({
    status: QueueStatus.Waiting,
    waitsOn: [`acme/shop#3`],
  })
  expect(await queueBlockers(rows, github, [`acme/shop`], REGISTERED, NOW)).toEqual([
    `queued acme/shop#3 first: acme/shop#1 waits on it`,
  ])
  expect([...rows.items.keys()]).toEqual([`acme/shop#1`, `acme/shop#3`])
})

/** An `issueState` that answers from `states` (a missing ref throws) and records each ref asked. */
const issueStates = (states: Record<string, `open` | `closed` | `gone`>) => {
  const asked: string[] = []
  const issueState = (ref: string) => {
    asked.push(ref)
    const state = states[ref]
    return state ? Promise.resolve(state) : Promise.reject(new Error(`HTTP 502 ${`x`.repeat(400)}`))
  }
  return { asked, github: { issueState } }
}

Deno.test(`a waiting item whose own issue is closed or gone is dropped, with its waits and handoff`, async () => {
  const waiting = (ref: string, rank: number, over: Partial<QueueItem> = {}) =>
    item(ref, {
      status: QueueStatus.Waiting,
      reason: `blocked by acme/seed#9`,
      waitsOn: [`acme/seed#9`],
      handoff: `half done`,
      rank,
      ...over,
    })
  const rows = rowsOf(
    waiting(`acme/seed#1`, 4),
    // Missing from the list of its repository's open issues: closed, or deleted.
    waiting(`acme/seed#2`, 3),
    waiting(`acme/SEED#3`, 2),
    // Kept: its repository was not read, a parked run stored merges, or it is not waiting.
    waiting(`acme/oko#4`, 1),
    waiting(`acme/seed#5`, 5, { merges: [{ pr: `acme/seed#50` }] } as Partial<QueueItem>),
    item(`acme/seed#6`),
  )
  const lists = [{ repo: `acme/seed`, issues: [issue(1), issue(9)] }]
  const { asked, github } = issueStates({ "acme/seed#2": `closed`, "acme/SEED#3": `gone` })
  expect(await dropClosedWaiting(rows, github, lists)).toEqual([
    `dropped acme/SEED#3: its issue is closed`,
    `dropped acme/seed#2: its issue is closed`,
  ])
  // Only the items the list leaves in doubt cost a call.
  expect(asked).toEqual([`acme/SEED#3`, `acme/seed#2`])
  for (const ref of [`acme/seed#2`, `acme/SEED#3`]) {
    expect(rows.items.get(ref)).toMatchObject({
      status: QueueStatus.Dropped,
      reason: `closed`,
      waitsOn: [],
      handoff: null,
    })
  }
  expect([...rows.changed].sort()).toEqual([`acme/SEED#3`, `acme/seed#2`])
  for (const ref of [`acme/seed#1`, `acme/oko#4`, `acme/seed#5`]) {
    expect(rows.items.get(ref)).toMatchObject({ status: QueueStatus.Waiting, handoff: `half done` })
  }
  expect(rows.items.get(`acme/seed#6`)!.status).toBe(QueueStatus.Queued)
})

Deno.test(`a waiting item whose issue moved to another repository and is open stays`, async () => {
  const kept = { status: QueueStatus.Waiting, waitsOn: [`acme/seed#9`], handoff: `half done` }
  const rows = rowsOf(item(`acme/seed#2`, kept))
  const { github } = issueStates({ "acme/seed#2": `open` })
  expect(await dropClosedWaiting(rows, github, [{ repo: `acme/seed`, issues: [issue(9)] }]))
    .toEqual([`kept acme/seed#2: its issue is open elsewhere (moved)`])
  expect(rows.items.get(`acme/seed#2`)).toMatchObject(kept)
  expect(rows.changed.size).toBe(0)
})

Deno.test(`a waiting item whose issue state cannot be read stays until the next tick`, async () => {
  const kept = { status: QueueStatus.Waiting, waitsOn: [`acme/seed#9`], handoff: `half done` }
  const rows = rowsOf(item(`acme/seed#2`, kept))
  const { github } = issueStates({})
  const lines = await dropClosedWaiting(rows, github, [{ repo: `acme/seed`, issues: [issue(9)] }])
  expect(lines).toEqual([`could not read acme/seed#2: HTTP 502 ${`x`.repeat(291)}`])
  expect(rows.items.get(`acme/seed#2`)).toMatchObject(kept)
  expect(rows.changed.size).toBe(0)
})

Deno.test(`a list of open issues that may be cut drops no waiting item`, async () => {
  const rows = rowsOf(item(`acme/seed#${ISSUES_MAX + 5}`, { status: QueueStatus.Waiting }))
  const full = Array.from({ length: ISSUES_MAX }, (_, i) => issue(i + 1))
  const { asked, github } = issueStates({})
  expect(await dropClosedWaiting(rows, github, [{ repo: `acme/seed`, issues: full }])).toEqual([])
  expect(asked).toEqual([])
  expect(rows.items.get(`acme/seed#${ISSUES_MAX + 5}`)!.status).toBe(QueueStatus.Waiting)
})

Deno.test(`a blocked item whose own issue is closed or gone is dropped, the others stay`, async () => {
  const blocked = (ref: string, rank: number, over: Partial<QueueItem> = {}) =>
    item(ref, {
      status: QueueStatus.Blocked,
      reason: `needs the owner`,
      waitsOn: [`acme/seed#9`],
      handoff: `half done`,
      rank,
      ...over,
    })
  const rows = rowsOf(
    blocked(`acme/seed#1`, 4),
    blocked(`acme/seed#2`, 3),
    blocked(`acme/SEED#3`, 2),
    // Kept: its repository was not read, a parked run stored merges, or the read answers open or fails.
    blocked(`acme/oko#4`, 1),
    blocked(`acme/seed#5`, 5, { merges: [{ pr: `acme/seed#50` }] } as Partial<QueueItem>),
    blocked(`acme/seed#6`, 6),
    blocked(`acme/seed#7`, 7),
    // Other statuses are not touched.
    item(`acme/seed#8`, { status: QueueStatus.Queued }),
    item(`acme/seed#10`, { status: QueueStatus.Claimed }),
    item(`acme/seed#11`, { status: QueueStatus.Done }),
    item(`acme/seed#12`, { status: QueueStatus.Dropped, reason: `old` }),
  )
  const lists = [{ repo: `acme/seed`, issues: [issue(1), issue(9)] }]
  const { asked, github } = issueStates({
    "acme/seed#2": `closed`,
    "acme/SEED#3": `gone`,
    "acme/seed#6": `open`,
  })
  expect(await dropClosedWaiting(rows, github, lists)).toEqual([
    `dropped acme/SEED#3: its issue is closed`,
    `dropped acme/seed#2: its issue is closed`,
    `kept acme/seed#6: its issue is open elsewhere (moved)`,
    `could not read acme/seed#7: HTTP 502 ${`x`.repeat(291)}`,
  ])
  expect(asked).toEqual([`acme/SEED#3`, `acme/seed#2`, `acme/seed#6`, `acme/seed#7`])
  for (const ref of [`acme/seed#2`, `acme/SEED#3`]) {
    expect(rows.items.get(ref)).toMatchObject({
      status: QueueStatus.Dropped,
      reason: `closed`,
      waitsOn: [],
      handoff: null,
    })
  }
  expect([...rows.changed].sort()).toEqual([`acme/SEED#3`, `acme/seed#2`])
  for (const ref of [`acme/seed#1`, `acme/oko#4`, `acme/seed#5`, `acme/seed#6`, `acme/seed#7`]) {
    expect(rows.items.get(ref)).toMatchObject({ status: QueueStatus.Blocked, handoff: `half done` })
  }
  expect(rows.items.get(`acme/seed#8`)!.status).toBe(QueueStatus.Queued)
  expect(rows.items.get(`acme/seed#10`)!.status).toBe(QueueStatus.Claimed)
  expect(rows.items.get(`acme/seed#11`)!.status).toBe(QueueStatus.Done)
  expect(rows.items.get(`acme/seed#12`)!.reason).toBe(`old`)
})

Deno.test(`a list of open issues that may be cut drops no blocked item`, async () => {
  const rows = rowsOf(item(`acme/seed#${ISSUES_MAX + 5}`, { status: QueueStatus.Blocked }))
  const full = Array.from({ length: ISSUES_MAX }, (_, i) => issue(i + 1))
  const { asked, github } = issueStates({})
  expect(await dropClosedWaiting(rows, github, [{ repo: `acme/seed`, issues: full }])).toEqual([])
  expect(asked).toEqual([])
  expect(rows.items.get(`acme/seed#${ISSUES_MAX + 5}`)!.status).toBe(QueueStatus.Blocked)
})

/** `acme/old` is registered; GitHub renamed it `acme/new`. */
const RENAMED = canonOf(aliasMap([{ repo: `acme/old`, id: 7, name: `acme/new` }]))

Deno.test(`a blocker under its repository's new name is queued under its registered name`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/old#5`, fake.view(issue(5), `acme/old`))
  const rows = rowsOf(
    item(`acme/old#6`, { status: QueueStatus.Waiting, waitsOn: [`acme/new#5`] }),
  )
  expect(await queueBlockers(rows, ghCli(fake.exec), [`acme/old`], REGISTERED, NOW, RENAMED))
    .toEqual([`queued acme/old#5 first: acme/old#6 waits on it`])
  expect([...rows.items.keys()]).toEqual([`acme/old#6`, `acme/old#5`])
})

Deno.test(`a planned item waits on its blockers under their registered names`, async () => {
  const fake = fakeGh()
  fake.blockedBy.set(`acme/old#6`, [
    { number: 5, state: `open`, repository_url: `https://api.github.com/repos/acme/new` },
  ])
  const rows = rowsOf(item(`acme/old#6`))
  await waitOnBlockers(rows, ghCli(fake.exec), plan(`acme/old#6`), NO_MERGES, RENAMED)
  expect(rows.items.get(`acme/old#6`)?.waitsOn).toEqual([`acme/old#5`])
})

/** A fix issue waiting on `acme/shop#3`, whose `in-progress` label was put on 2 days ago. */
function sameRepoStaleClaim(...rest: QueueItem[]) {
  const fake = fakeGh()
  fake.views.set(`acme/shop#3`, fake.view(issue(3, [`in-progress`]), `acme/shop`))
  fake.labeled.set(`acme/shop#3`, [[`2026-11-10T00:00:00Z`]])
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/shop#3`] }),
    ...rest,
  )
  const run = (stale: string[]) =>
    queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW, asIs, new Set(stale))
  return { fake, rows, run }
}

Deno.test(`a dropped same-repository blocker with a stale claim is queued first, handoff cleared (spy4x/issuemill#1651)`, async () => {
  const dropped = item(`acme/shop#3`, {
    status: QueueStatus.Dropped,
    reason: `no longer a candidate`,
    handoff: `H`,
  })
  const { rows, run } = sameRepoStaleClaim(dropped)
  expect(await run([`acme/shop#3`])).toEqual([`queued acme/shop#3 first: acme/shop#1 waits on it`])
  expect(rows.items.get(`acme/shop#3`)).toMatchObject({
    status: QueueStatus.Queued,
    source: `unblock:acme/shop#1`,
    rank: 0,
    handoff: null,
  })
  expect(rows.handoffGone.has(`acme/shop#3`)).toBe(true)
})

Deno.test(`a same-repository blocker with a stale claim and no row becomes an unblock item`, async () => {
  const { rows, run } = sameRepoStaleClaim()
  expect(await run([`acme/shop#3`])).toEqual([`queued acme/shop#3 first: acme/shop#1 waits on it`])
  expect(rows.items.get(`acme/shop#3`)).toMatchObject({
    status: QueueStatus.Queued,
    source: `unblock:acme/shop#1`,
    rank: 0,
  })
})

Deno.test(`a same-repository blocker whose claim is fresh is not queued`, async () => {
  const { fake, rows, run } = sameRepoStaleClaim()
  // Adding a label updates the issue.
  const claimed = { ...issue(3, [`in-progress`]), updatedAt: `2026-11-12T04:00:00Z` }
  fake.views.set(`acme/shop#3`, fake.view(claimed, `acme/shop`))
  fake.labeled.set(`acme/shop#3`, [[`2026-11-12T04:00:00Z`]])
  expect(await run([])).toEqual([])
  expect([...rows.items.keys()]).toEqual([`acme/shop#1`])
})

Deno.test(`a p5-someday blocker a focus item waits on is still queued first as an unblock item`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/oko#5`, fake.view(issue(5, [`p5-someday`]), `acme/oko`))
  const rows = rowsOf(
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/oko#5`] }),
  )
  const lines = await queueBlockers(rows, ghCli(fake.exec), [`acme/shop`], REGISTERED, NOW)
  expect(lines).toEqual([`queued acme/oko#5 first: acme/shop#1 waits on it`])
  expect(rows.items.get(`acme/oko#5`)).toMatchObject({
    rank: 0,
    source: `unblock:acme/shop#1`,
    status: QueueStatus.Queued,
  })
})

Deno.test(`hasRetiredBacklog detects unstarted retired rows and stops once replan drops them`, () => {
  const rows = rowsOf(
    item(`acme/shop#1`, { source: `backlog:p4-low` }),
    item(`acme/shop#2`, { source: `backlog:p5-someday` }),
    item(`acme/shop#3`, { source: `backlog` }),
  )
  expect(hasRetiredBacklog(rows.items.values(), NO_MERGES)).toBe(true)
  replan(rows, [{ issue: `acme/shop#3`, title: `new`, source: `backlog` }], NO_MERGES)
  for (const ref of [`acme/shop#1`, `acme/shop#2`]) {
    expect(rows.items.get(ref)).toMatchObject({
      status: QueueStatus.Dropped,
      reason: `no longer a candidate`,
    })
  }
  expect(rows.items.get(`acme/shop#3`)!.status).toBe(QueueStatus.Queued)
  expect(hasRetiredBacklog(rows.items.values(), NO_MERGES)).toBe(false)
})

Deno.test(`hasRetiredBacklog ignores retired rows that replan keeps`, () => {
  const stuck = {
    source: `backlog:p4-low`,
    reason: `PR https://github.com/acme/shop/pull/9 cannot merge automatically`,
  }
  const rows = rowsOf(
    item(`acme/shop#1`, {
      source: `backlog:p4-low`,
      merges: [{ pr: `acme/shop#1`, head: `a`.repeat(40) }],
    }),
    item(`acme/shop#2`, { source: `backlog:p4-low` }),
    item(`acme/shop#3`, stuck),
    item(`acme/shop#4`, { source: `backlog:p4-low` }),
    item(`acme/shop#5`, { source: `backlog:p4-low` }),
    item(`acme/shop#6`, { source: `backlog:p5-someday`, status: QueueStatus.Claimed }),
    item(`acme/shop#7`, { source: `backlog:p4-low` }),
  )
  const merges = { mergeAfter: [`acme/shop#2`], mergeStopped: [] }
  const releasing = [`acme/shop#4`]
  const watching = new Set([`acme/shop#5`])
  const fullList = [{
    repo: `acme/shop`,
    issues: Array.from({ length: ISSUES_MAX }, (_, i) => issue(100 + i)),
  }]
  expect(hasRetiredBacklog(rows.items.values(), merges, releasing, watching, fullList)).toBe(false)
  replan(rows, [], merges, releasing, watching, fullList)
  for (const n of [1, 2, 3, 4, 5, 7]) {
    expect(rows.items.get(`acme/shop#${n}`)!.status, `#${n}`).toBe(QueueStatus.Queued)
  }
  expect(rows.items.get(`acme/shop#6`)!.status).toBe(QueueStatus.Claimed)
})

for (const status of [QueueStatus.Claimed, QueueStatus.Blocked, QueueStatus.Done]) {
  Deno.test(`a ${QueueStatus[status].toLowerCase()} same-repository blocker with a stale claim is left alone`, async () => {
    const { rows, run } = sameRepoStaleClaim(item(`acme/shop#3`, { status, source: `p2` }))
    expect(await run([`acme/shop#3`])).toEqual([])
    expect(rows.items.get(`acme/shop#3`)).toMatchObject({ status, source: `p2` })
  })
}

Deno.test(`requeueWaiting rewrites a non-focus item's replaced closed blocker and stays waiting`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/oko#2`, {
    ...fake.view(issue(2), `acme/oko`),
    state: `CLOSED`,
    comments: [{ author: { login: `acme` }, body: `Superseded by acme/oko#3` }],
  })
  fake.views.set(`acme/oko#3`, fake.view(issue(3), `acme/oko`))
  const row = item(`acme/seed#1`, {
    status: QueueStatus.Waiting,
    waitsOn: [`acme/oko#2`],
  })
  const rows = rowsOf(row)
  const states = new Map([[`acme/oko#2`, { open: false, title: `old` }]])
  const lines = await requeueWaiting(rows, states, [], new Map(), NOW, ghCli(fake.exec))
  expect(lines).toEqual([])
  expect(row.status).toBe(QueueStatus.Waiting)
  expect(row.waitsOn).toEqual([`acme/oko#3`])
  expect(rows.changed.has(`acme/seed#1`)).toBe(true)
})

Deno.test(`requeueWaiting keeps a non-focus item waiting when viewIssue fails on a closed blocker`, async () => {
  const fake = fakeGh()
  fake.failing.add(`acme/oko#2`)
  const row = item(`acme/seed#1`, {
    status: QueueStatus.Waiting,
    waitsOn: [`acme/oko#2`],
  })
  const rows = rowsOf(row)
  const states = new Map([[`acme/oko#2`, { open: false, title: `old` }]])
  const lines = await requeueWaiting(rows, states, [], new Map(), NOW, ghCli(fake.exec))
  expect(lines).toEqual([])
  expect(row.status).toBe(QueueStatus.Waiting)
  expect(row.waitsOn).toEqual([`acme/oko#2`])
})

Deno.test(`requeueWaiting requeues a non-focus item when its closed blocker is not replaced`, async () => {
  const fake = fakeGh()
  fake.views.set(`acme/oko#2`, {
    ...fake.view(issue(2), `acme/oko`),
    state: `CLOSED`,
    comments: [],
  })
  const row = item(`acme/seed#1`, {
    status: QueueStatus.Waiting,
    waitsOn: [`acme/oko#2`],
  })
  const rows = rowsOf(row)
  const states = new Map([[`acme/oko#2`, { open: false, title: `old` }]])
  const lines = await requeueWaiting(rows, states, [], new Map(), NOW, ghCli(fake.exec))
  expect(lines).toEqual([`queued acme/seed#1 again: every issue it waits on is closed`])
  expect(row.status).toBe(QueueStatus.Queued)
  expect(row.waitsOn).toEqual([])
})
