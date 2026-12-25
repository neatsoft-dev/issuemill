import { expect } from "@std/expect"
import { LABEL_MAX } from "@domain/engine"
import { issueScope } from "@server/engine-overview/project-scope.ts"
import { cutRunDetail } from "./cut-run.ts"
import type { RunDetail } from "./read.ts"

/** What a reader of no group but `shop`'s sees from a row of `shop`: `site` is another group's. */
const own = issueScope(
  { groups: new Set([`g1`]), unassigned: false },
  new Map([[`shop`, { group: { id: `g1` } }], [`site`, { group: { id: `g2` } }]]),
  [`shop`, `site`],
  `shop`,
)

const run: RunDetail = {
  id: `01a1ce00-0000-7000-8000-000000000000`,
  name: `run`,
  project: `shop`,
  mode: 2,
  issue: `acme/shop#1`,
  title: null,
  status: `done`,
  startedAt: `2026-11-13T10:00:00.000Z`,
  endedAt: null,
  costMicros: null,
  model: `opus`,
  parent: null,
  turns: null,
  result: null,
  events: [],
}

Deno.test(`cutRunDetail keeps a null title and result null`, () => {
  expect(cutRunDetail(run, own)).toEqual(run)
})

Deno.test(`cutRunDetail keeps a result's null summary, needs_owner and decision null`, () => {
  const result = { summary: null, needsOwner: null, prs: [], decision: null }
  expect(cutRunDetail({ ...run, result }, own).result).toEqual(result)
})

Deno.test(`cutRunDetail holds a label the cut made longer to the label limit`, () => {
  const label = `${`x`.repeat(LABEL_MAX - 12)} acme/site#6`
  const decision = { question: `q`, options: [{ label, detail: `` }], context: `` }
  const result = { summary: null, needsOwner: null, prs: [], decision }
  expect(cutRunDetail({ ...run, result }, own).result!.decision!.options[0].label)
    .toBe(`${`x`.repeat(LABEL_MAX - 12)} another gro`)
})
