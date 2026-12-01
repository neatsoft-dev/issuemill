/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { focusBlockers, focusRepos, inFocus } from "./focus.ts"
import { QueueStatus } from "./queue.ts"
import { item } from "./testing/inputs.ts"

const FOCUS = new Set([`spy4x/pursekin`])

Deno.test(`the focus is the first planned repository plus every project focused today`, () => {
  expect([...focusRepos([`spy4x/pursekin`, `spy4x/seed`], [`spy4x/oko`])]).toEqual([
    `spy4x/pursekin`,
    `spy4x/oko`,
  ])
  expect([...focusRepos([], [`spy4x/oko`])]).toEqual([`spy4x/oko`])
  expect([...focusRepos([], [])]).toEqual([])
})

Deno.test(`an item in a focus repository is in the focus, one elsewhere is not`, () => {
  expect(inFocus(item(`spy4x/pursekin#1`), FOCUS)).toBe(true)
  expect(inFocus(item(`spy4x/seed#1`), FOCUS)).toBe(false)
})

Deno.test(`an unblock item is in the focus only when its root is`, () => {
  const unblocks = (root: string) => item(`spy4x/seed#1`, { source: `unblock:${root}` })
  expect(inFocus(unblocks(`spy4x/pursekin#9`), FOCUS)).toBe(true)
  expect(inFocus(unblocks(`spy4x/oko#9`), FOCUS)).toBe(false)
})

Deno.test(`an issue the focus waits on is in the focus through the blockers`, () => {
  expect(inFocus(item(`spy4x/seed#1`), FOCUS, new Set([`spy4x/seed#1`]))).toBe(true)
})

Deno.test(`the focus's blockers reach through every row between`, () => {
  const rows = [
    item(`spy4x/pursekin#1`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/seed#2`] }),
    item(`spy4x/seed#2`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/oko#3`] }),
    item(`spy4x/oko#3`, { waitsOn: [`spy4x/zond#4`] }),
  ]
  expect([...focusBlockers(rows, FOCUS)].sort()).toEqual([
    `spy4x/oko#3`,
    `spy4x/seed#2`,
    `spy4x/zond#4`,
  ])
})

Deno.test(`blockers that wait on each other end the walk`, () => {
  const rows = [
    item(`spy4x/pursekin#1`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/seed#2`] }),
    item(`spy4x/seed#2`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/seed#3`] }),
    item(`spy4x/seed#3`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/seed#2`] }),
  ]
  expect([...focusBlockers(rows, FOCUS)].sort()).toEqual([`spy4x/seed#2`, `spy4x/seed#3`])
})

Deno.test(`a dropped row's old blockers do not count`, () => {
  const dropped = { status: QueueStatus.Dropped, waitsOn: [`spy4x/seed#2`] }
  expect([...focusBlockers([item(`spy4x/pursekin#1`, dropped)], FOCUS)]).toEqual([])
  const rows = [
    item(`spy4x/pursekin#1`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/seed#2`] }),
    item(`spy4x/seed#2`, { status: QueueStatus.Dropped, waitsOn: [`spy4x/oko#3`] }),
  ]
  expect([...focusBlockers(rows, FOCUS)]).toEqual([`spy4x/seed#2`])
})

Deno.test(`work outside the focus adds no blockers`, () => {
  const rows = [item(`spy4x/seed#2`, { status: QueueStatus.Waiting, waitsOn: [`spy4x/oko#3`] })]
  expect([...focusBlockers(rows, FOCUS)]).toEqual([])
})
