import { expect } from "@std/expect"
import { tickLine } from "./cli.ts"
import { type Decision, DecisionKind } from "./queue.ts"
import type { WaitingOutcome } from "../engine-waiting/+lib.ts"

const decision = (kind: DecisionKind, reason = `why`): Decision => ({
  kind,
  reason,
  project: `acme`,
  issue: `acme/shop#1`,
  rank: null,
  waitsOn: [],
})

const unread: WaitingOutcome = {
  read: false,
  repos: 0,
  rows: 0,
  opened: 0,
  closed: 0,
  stale: 0,
  errors: [],
}

const pass = {
  tickId: `t1`,
  decisions: [] as Decision[],
  lines: [] as string[],
  waiting: unread,
  hold: undefined,
}

Deno.test(`a quiet pass prints its id and no decisions`, () => {
  expect(tickLine(pass)).toBe(`tick t1: no decisions`)
})

Deno.test(`a pass prints counts per kind, in kind order, never each decision`, () => {
  const decisions = [
    decision(DecisionKind.Skipped),
    decision(DecisionKind.Start),
    decision(DecisionKind.Skipped),
    decision(DecisionKind.Waiting),
  ]
  expect(tickLine({ ...pass, decisions })).toBe(`tick t1: 2 skipped, 1 waiting, 1 start`)
})

Deno.test(`a pass prints each distinct stop reason once`, () => {
  const decisions = [
    decision(DecisionKind.Stopped, `paused`),
    decision(DecisionKind.Stopped, `paused`),
    decision(DecisionKind.Stopped, `ceiling`),
  ]
  expect(tickLine({ ...pass, decisions })).toBe(`tick t1: 3 stopped; stopped: paused | ceiling`)
})

Deno.test(`a held pass prints the hold`, () => {
  const hold = {
    signal: `cpu-pressure` as const,
    value: 61,
    limit: 60,
    why: `CPU pressure 61% over 60%`,
  }
  expect(tickLine({ ...pass, hold })).toBe(`tick t1: no decisions; held: CPU pressure 61% over 60%`)
  expect(tickLine({ ...pass, hold: null })).toBe(`tick t1: no decisions`)
})

Deno.test(`a pass prints its queue changes`, () => {
  const lines = [`lease expired: acme/shop#2`, `kept acme/shop#1 as it changed during the pass`]
  expect(tickLine({ ...pass, lines })).toBe(
    `tick t1: no decisions; queue: lease expired: acme/shop#2 | kept acme/shop#1 as it changed during the pass`,
  )
})

Deno.test(`a pass prints its waiting read and its errors only when it read`, () => {
  const waiting = { ...unread, read: true, repos: 3, rows: 2, opened: 1, closed: 0, stale: 1 }
  expect(tickLine({ ...pass, waiting })).toBe(
    `tick t1: no decisions; waiting: 3 repos, 2 rows, 1 opened, 0 closed, 1 stale`,
  )
  const failed = { ...waiting, errors: [`acme/shop: gh failed`] }
  expect(tickLine({ ...pass, waiting: failed })).toBe(
    `tick t1: no decisions; waiting: 3 repos, 2 rows, 1 opened, 0 closed, 1 stale; ` +
      `waiting errors: acme/shop: gh failed`,
  )
})
