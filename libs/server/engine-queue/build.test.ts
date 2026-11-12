/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { queueBlockers, replan, type Rows, syncExclusive } from "./build.ts"
import { ghCli } from "./github.ts"
import { type QueueItem, QueueStatus } from "./queue.ts"
import { projectOf } from "./refs.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"
import { noLeadRoom } from "./tick.ts"

const item = (ref: string, over: Partial<QueueItem> = {}): QueueItem => ({
  id: ref,
  issue: ref,
  project: projectOf(ref),
  title: ref,
  source: `backlog`,
  rank: 1,
  status: QueueStatus.Queued,
  reason: null,
  waitsOn: [],
  exclusive: false,
  ...over,
})
const rowsOf = (...items: QueueItem[]): Rows => ({
  items: new Map(items.map((i) => [i.issue, i])),
  changed: new Set(),
})
const plan = (...refs: string[]) => refs.map((ref) => ({ issue: ref, title: `new`, source: `p1` }))

Deno.test(`a plan queues new issues by rank and drops queued ones it no longer holds`, () => {
  const rows = rowsOf(item(`spy4x/seed#1`, { rank: 4 }), item(`spy4x/seed#2`, { rank: 5 }))
  replan(rows, plan(`spy4x/seed#3`, `spy4x/seed#1`))
  const get = (ref: string) => rows.items.get(ref)!
  expect(get(`spy4x/seed#3`)).toMatchObject({ rank: 1, status: QueueStatus.Queued, title: `new` })
  expect(get(`spy4x/seed#1`)).toMatchObject({ rank: 2, source: `p1` })
  expect(get(`spy4x/seed#2`)).toMatchObject({
    status: QueueStatus.Dropped,
    reason: `no longer a candidate`,
  })
  expect([...rows.changed].sort()).toEqual([`spy4x/seed#1`, `spy4x/seed#2`, `spy4x/seed#3`])
})

Deno.test(`a plan queues a dropped item again, keeps a waiting one, and never drops an unblock item`, () => {
  const rows = rowsOf(
    item(`spy4x/seed#1`, { status: QueueStatus.Dropped, reason: `closed` }),
    item(`spy4x/seed#2`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/seed#9`] }),
    item(`spy4x/oko#3`, { source: `unblock:spy4x/seed#2`, rank: 0 }),
    item(`spy4x/oko#4`, { source: `unblock:spy4x/seed#2`, rank: 0 }),
  )
  replan(rows, plan(`spy4x/seed#1`, `spy4x/seed#2`, `spy4x/oko#3`))
  const get = (ref: string) => rows.items.get(ref)!
  expect(get(`spy4x/seed#1`)).toMatchObject({ status: QueueStatus.Queued, reason: null, rank: 1 })
  expect(get(`spy4x/seed#2`)).toMatchObject({
    status: QueueStatus.Waiting,
    waitsOn: [`spy4x/seed#9`],
  })
  expect(get(`spy4x/oko#3`)).toMatchObject({ rank: 0, source: `unblock:spy4x/seed#2` })
  expect(get(`spy4x/oko#4`).status).toBe(QueueStatus.Queued)
})

Deno.test(`what a focus item waits on in another repository is queued first, through waiting chains`, async () => {
  const fake = fakeGh()
  fake.views.set(`spy4x/oko#5`, fake.view(issue(5, [`p4-low`]), `spy4x/oko`))
  fake.views.set(`spy4x/seed#7`, fake.view(issue(7), `spy4x/seed`))
  fake.views.set(`spy4x/seed#8`, { ...fake.view(issue(8), `spy4x/seed`), state: `CLOSED` })
  const rows = rowsOf(
    item(`spy4x/financy#1`, {
      status: QueueStatus.Waiting,
      waitsOn: [`spy4x/oko#4`, `spy4x/financy#2`, `stranger/x#1`],
    }),
    item(`spy4x/oko#4`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/oko#5`] }),
    item(`spy4x/financy#2`, {
      status: QueueStatus.Waiting,
      waitsOn: [`spy4x/seed#7`, `spy4x/seed#8`],
    }),
  )
  const lines = await queueBlockers(rows, ghCli(fake.exec), [`spy4x/financy`])
  expect(lines).toEqual([
    `queued spy4x/seed#7 first: spy4x/financy#2 waits on it`,
    `queued spy4x/oko#5 first: spy4x/financy#1 waits on it`,
  ])
  expect(rows.items.get(`spy4x/seed#7`)).toMatchObject({
    rank: 0,
    source: `unblock:spy4x/financy#2`,
    status: QueueStatus.Queued,
  })
  expect(rows.items.has(`spy4x/seed#8`)).toBe(false)
  expect(fake.calls.some((argv) => argv.includes(`stranger/x`))).toBe(false)
})

Deno.test(`a blocker in the root's own repository is left to its plan, an unreadable one to the next tick`, async () => {
  const fake = fakeGh()
  fake.views.set(`spy4x/financy#3`, fake.view(issue(3), `spy4x/financy`))
  const rows = rowsOf(
    item(`spy4x/financy#1`, {
      status: QueueStatus.Waiting,
      waitsOn: [`spy4x/financy#3`, `spy4x/seed#4`],
    }),
  )
  expect(await queueBlockers(rows, ghCli(fake.exec), [`spy4x/financy`])).toEqual([])
  expect([...rows.items.keys()]).toEqual([`spy4x/financy#1`])
})

Deno.test(`an unblock item no waiting item reaches is released behind the queue`, async () => {
  const rows = rowsOf(
    item(`spy4x/seed#1`, { rank: 7 }),
    item(`spy4x/oko#2`, { source: `unblock:spy4x/financy#1`, rank: 0 }),
  )
  const lines = await queueBlockers(rows, ghCli(fakeGh().exec), [`spy4x/financy`])
  expect(lines).toEqual([`released spy4x/oko#2: spy4x/financy#1 no longer waits on it`])
  expect(rows.items.get(`spy4x/oko#2`)).toMatchObject({ source: `backlog`, rank: 8 })
})

Deno.test(`the exclusive label is mirrored for the repositories read, others keep theirs`, () => {
  const rows = rowsOf(
    item(`spy4x/seed#1`),
    item(`spy4x/seed#2`, { exclusive: true }),
    item(`spy4x/oko#3`, { exclusive: true }),
  )
  syncExclusive(rows, [{ repo: `spy4x/seed`, issues: [issue(1, [`exclusive`])] }])
  expect([...rows.items.values()].map((i) => i.exclusive)).toEqual([true, false, true])
})

const limits = new Map([[`seed`, 2]])
const running = (issue: string | null, lead = true) => ({ issue, project: `seed`, lead })

Deno.test(`the ceiling stops the pass, the project limit skips, an unblock item passes the limit`, () => {
  const a = item(`spy4x/seed#1`)
  const inputs = { ceiling: 3, limits, running: [running(null), running(null)] }
  expect(noLeadRoom(a, [a], inputs, [])).toEqual({
    why: `seed has 2 of 2 lead runs`,
    total: false,
  })
  const unblock = item(`spy4x/seed#2`, { source: `unblock:spy4x/financy#1` })
  expect(noLeadRoom(unblock, [unblock], inputs, [])).toBe(null)
  expect(noLeadRoom(a, [a], inputs, [item(`spy4x/oko#9`)])).toEqual({
    why: `3 of 3 lead runs are active overall`,
    total: true,
  })
  expect(noLeadRoom(a, [a], { ...inputs, running: [running(null, false)] }, [])).toBe(null)
})

Deno.test(`an exclusive item waits for its project's leads and holds the project while queued`, () => {
  const inputs = { ceiling: null, limits, running: [running(null)] }
  const own = item(`spy4x/seed#1`, { exclusive: true })
  expect(noLeadRoom(own, [own], inputs, [])).toEqual({
    why: `waits for 1 running lead to finish`,
    total: false,
  })
  const other = item(`spy4x/seed#2`)
  expect(noLeadRoom(other, [own, other], { ...inputs, running: [] }, [])).toEqual({
    why: `seed runs alone: spy4x/seed#1`,
    total: false,
  })
})

Deno.test(`a never-started exclusive item holds back no other exclusive item, a started one does`, () => {
  const inputs = { ceiling: null, limits, running: [] }
  const first = item(`spy4x/seed#1`, { exclusive: true })
  const second = item(`spy4x/seed#2`, { exclusive: true, rank: 2 })
  expect(noLeadRoom(second, [first, second], inputs, [])).toBe(null)
  expect(noLeadRoom(second, [first, second], inputs, [first])).toEqual({
    why: `waits for 1 running lead to finish`,
    total: false,
  })
  const parked = { ...first, status: QueueStatus.Waiting }
  const after = { ...inputs, running: [{ issue: first.issue, project: `oko`, lead: false }] }
  expect(noLeadRoom(second, [parked, second], after, [])).toEqual({
    why: `seed runs alone: spy4x/seed#1`,
    total: false,
  })
})
