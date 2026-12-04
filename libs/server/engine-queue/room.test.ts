/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { QueueStatus } from "./queue.ts"
import { ceilingFull, noLeadRoom, NoSlot, noSlotIn } from "./room.ts"
import { item, running } from "./testing/inputs.ts"

const limits = new Map([[`seed`, 2]])
const run = (issue: string | null, lead = true) => running({ issue, project: `seed`, lead })

Deno.test(`the ceiling stops the pass, the project limit skips, an unblock item passes the limit`, () => {
  const a = item(`spy4x/seed#1`)
  const inputs = { ceiling: 3, limits, running: [run(null), run(null)] }
  expect(noLeadRoom(a, [a], inputs, [])).toEqual({
    why: `seed has 2 of 2 lead runs`,
    total: false,
  })
  const unblock = item(`spy4x/seed#2`, { source: `unblock:acme/shop#1` })
  expect(noLeadRoom(unblock, [unblock], inputs, [])).toBe(null)
  expect(noLeadRoom(a, [a], inputs, [item(`acme/oko#9`)])).toEqual({
    why: `3 of 3 lead runs are active overall`,
    total: true,
  })
  expect(noLeadRoom(a, [a], { ...inputs, running: [run(null, false)] }, [])).toBe(null)
})

Deno.test(`an exclusive claimed item holds its project, also against another exclusive item`, () => {
  const claimed = item(`spy4x/seed#1`, { exclusive: true, status: QueueStatus.Claimed })
  const inputs = { ceiling: null, limits, running: [] }
  const why = { why: `seed runs alone: spy4x/seed#1`, total: false }
  const plain = item(`spy4x/seed#2`)
  expect(noLeadRoom(plain, [claimed, plain], inputs, [])).toEqual(why)
  const exclusive = item(`spy4x/seed#3`, { exclusive: true })
  expect(noLeadRoom(exclusive, [claimed, exclusive], inputs, [])).toEqual(why)
})

for (const status of [QueueStatus.Blocked, QueueStatus.Waiting]) {
  const name = QueueStatus[status].toLowerCase()
  const inputs = { ceiling: null, limits, running: [] }

  Deno.test(`an exclusive ${name} item a run left holds its project`, () => {
    const left = item(`spy4x/seed#1`, { exclusive: true, status, runId: `run-1` })
    const plain = item(`spy4x/seed#2`)
    expect(noLeadRoom(plain, [left, plain], inputs, [])).toEqual({
      why: `seed runs alone: spy4x/seed#1`,
      total: false,
    })
  })

  Deno.test(`an exclusive ${name} item no run started holds nothing`, () => {
    const idle = item(`spy4x/seed#1`, { exclusive: true, status })
    const plain = item(`spy4x/seed#2`)
    expect(noLeadRoom(plain, [idle, plain], inputs, [])).toBe(null)
  })
}

Deno.test(`a claimed item that is not exclusive holds nothing`, () => {
  const claimed = item(`spy4x/seed#1`, { status: QueueStatus.Claimed })
  const plain = item(`spy4x/seed#2`)
  expect(noLeadRoom(plain, [claimed, plain], { ceiling: null, limits, running: [] }, [])).toBe(null)
})

Deno.test(`a merge run passes its project's limit, but not the ceiling or an exclusive item`, () => {
  const merge = item(`spy4x/seed#1`)
  const full = { ceiling: null, limits, running: [run(null), run(null)] }
  expect(noLeadRoom(merge, [merge], full, [], true)).toBe(null)
  expect(noLeadRoom(merge, [merge], { ...full, ceiling: 2 }, [], true)).toEqual({
    why: `2 of 2 lead runs are active overall`,
    total: true,
  })
  const exclusive = { ...merge, exclusive: true }
  expect(noLeadRoom(exclusive, [exclusive], full, [], true)).toEqual({
    why: `waits for 2 running leads to finish`,
    total: false,
  })
  const alone = item(`spy4x/seed#2`, { exclusive: true })
  expect(noLeadRoom(merge, [merge, alone], full, [], true)).toEqual({
    why: `seed runs alone: spy4x/seed#2`,
    total: false,
  })
})

Deno.test(`an exclusive item waits for its project's leads and holds the project while queued`, () => {
  const inputs = { ceiling: null, limits, running: [run(null)] }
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
  const after = {
    ...inputs,
    running: [running({ issue: first.issue, project: `oko`, lead: false })],
  }
  expect(noLeadRoom(second, [parked, second], after, [])).toEqual({
    why: `seed runs alone: spy4x/seed#1`,
    total: false,
  })
})

Deno.test(`two queued exclusive items with an old run id do not hold each other back`, () => {
  const inputs = { ceiling: null, limits, running: [] }
  const first = item(`spy4x/seed#1`, { exclusive: true, runId: `run-1` })
  const second = item(`spy4x/seed#2`, { exclusive: true, rank: 2, runId: `run-2` })
  expect(noLeadRoom(first, [first, second], inputs, [])).toBe(null)
  expect(noLeadRoom(second, [first, second], inputs, [])).toBe(null)
})

Deno.test(`the ceiling counts the running leads and what the pass would start, and none is unset`, () => {
  const inputs = { ceiling: 2, running: [run(null), run(null, false)] }
  expect(ceilingFull(inputs, [])).toBe(null)
  expect(ceilingFull(inputs, [item(`acme/oko#1`)])).toBe(`2 of 2 lead runs are active overall`)
  expect(ceilingFull({ ...inputs, ceiling: null }, [item(`acme/oko#1`)])).toBe(null)
})

Deno.test(`a run on no issue is held by its project's queued exclusive item`, () => {
  const inputs = { ceiling: null, limits, running: [] }
  const planning = { project: `seed`, issue: null, exclusive: false, source: `` }
  const own = item(`spy4x/seed#1`, { exclusive: true })
  expect(noLeadRoom(planning, [own], inputs, [])).toEqual({
    why: `seed runs alone: spy4x/seed#1`,
    total: false,
  })
  expect(noLeadRoom(planning, [], inputs, [planning, planning])).toEqual({
    why: `seed has 2 of 2 lead runs`,
    total: false,
  })
})

Deno.test(`a no-slot reason is recognized exactly, from what noLeadRoom wrote and nothing else`, () => {
  const a = item(`spy4x/seed#1`)
  const inputs = { ceiling: 3, limits, running: [run(null), run(null)] }
  const project = noLeadRoom(a, [a], inputs, [])!.why
  const ceiling = noLeadRoom(a, [a], inputs, [item(`acme/oko#9`)])!.why
  expect(noSlotIn(project, `seed`)).toBe(NoSlot.Project)
  expect(noSlotIn(ceiling, null)).toBe(NoSlot.Ceiling)
  expect(noSlotIn(project, `oko`)).toBe(null)
  expect(noSlotIn(project, null)).toBe(null)
  for (
    const other of [
      `seed has 02 of 2 lead runs`,
      `seed has 2 of 2 lead runs, held`,
      `continue 01a1: seed has 2 of 2 lead runs`,
      `waits for 1 running lead to finish`,
      `seed runs alone: spy4x/seed#3`,
      `3 of 3 lead runs are active overall.`,
    ]
  ) expect([other, noSlotIn(other, `seed`)]).toEqual([other, null])
})
