/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { focusBlockers, focusRepos, inFocus } from "./focus.ts"
import { QueueStatus } from "./queue.ts"
import { item } from "./testing/inputs.ts"

const FOCUS = new Set([`acme/shop`])

Deno.test(`the focus is the first planned repository plus every project focused today`, () => {
  expect([...focusRepos([`acme/shop`, `acme/seed`], [`acme/oko`])]).toEqual([
    `acme/shop`,
    `acme/oko`,
  ])
  expect([...focusRepos([], [`acme/oko`])]).toEqual([`acme/oko`])
  expect([...focusRepos([], [])]).toEqual([])
})

Deno.test(`an item in a focus repository is in the focus, one elsewhere is not`, () => {
  expect(inFocus(item(`acme/shop#1`), FOCUS)).toBe(true)
  expect(inFocus(item(`acme/seed#1`), FOCUS)).toBe(false)
})

Deno.test(`an unblock item is in the focus only when its root is`, () => {
  const unblocks = (root: string) => item(`acme/seed#1`, { source: `unblock:${root}` })
  expect(inFocus(unblocks(`acme/shop#9`), FOCUS)).toBe(true)
  expect(inFocus(unblocks(`acme/oko#9`), FOCUS)).toBe(false)
})

Deno.test(`an issue the focus waits on is in the focus through the blockers`, () => {
  expect(inFocus(item(`acme/seed#1`), FOCUS, new Set([`acme/seed#1`]))).toBe(true)
})

Deno.test(`the focus's blockers reach through every row between`, () => {
  const rows = [
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#2`] }),
    item(`acme/seed#2`, { status: QueueStatus.Waiting, waitsOn: [`acme/oko#3`] }),
    item(`acme/oko#3`, { waitsOn: [`acme/zond#4`] }),
  ]
  expect([...focusBlockers(rows, FOCUS)].sort()).toEqual([
    `acme/oko#3`,
    `acme/seed#2`,
    `acme/zond#4`,
  ])
})

Deno.test(`blockers that wait on each other end the walk`, () => {
  const rows = [
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#2`] }),
    item(`acme/seed#2`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#3`] }),
    item(`acme/seed#3`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#2`] }),
  ]
  expect([...focusBlockers(rows, FOCUS)].sort()).toEqual([`acme/seed#2`, `acme/seed#3`])
})

Deno.test(`a dropped row's old blockers do not count`, () => {
  const dropped = { status: QueueStatus.Dropped, waitsOn: [`acme/seed#2`] }
  expect([...focusBlockers([item(`acme/shop#1`, dropped)], FOCUS)]).toEqual([])
  const rows = [
    item(`acme/shop#1`, { status: QueueStatus.Waiting, waitsOn: [`acme/seed#2`] }),
    item(`acme/seed#2`, { status: QueueStatus.Dropped, waitsOn: [`acme/oko#3`] }),
  ]
  expect([...focusBlockers(rows, FOCUS)]).toEqual([`acme/seed#2`])
})

Deno.test(`work outside the focus adds no blockers`, () => {
  const rows = [item(`acme/seed#2`, { status: QueueStatus.Waiting, waitsOn: [`acme/oko#3`] })]
  expect([...focusBlockers(rows, FOCUS)]).toEqual([])
})
