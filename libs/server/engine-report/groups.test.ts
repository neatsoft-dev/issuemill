/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { DoneItem } from "./digest.ts"
import { type GroupFacts, sectionsOf, type WindowRun } from "./groups.ts"

const A = { id: `a`, name: `Alpha` }
const B = { id: `b`, name: `Beta` }
const CWD = `/home/u/sync/code`

/** Alpha owns account `work` and project `seed`, Beta project `shop`; Beta is held. */
function facts(runs: WindowRun[], done: string[] = []): GroupFacts {
  return {
    groups: [
      { ...A, limitUsd: 40, todayMicros: 1_000_000 },
      { ...B, limitUsd: 10, todayMicros: 12_000_000 },
    ],
    held: new Set([B.id]),
    projects: new Map([
      [`seed`, { account: `work`, group: A }],
      [`shop`, { account: `personal`, group: B }],
    ]),
    accounts: new Map([[`work`, A]]),
    runs,
    done: done.map((issue): DoneItem => ({
      issue,
      title: `t`,
      prs: [],
      summary: null,
      stepOf: null,
      steps: [],
      dependents: [],
    })),
  }
}

const run = (over: Partial<WindowRun>): WindowRun => ({
  issue: null,
  cwd: CWD,
  account: null,
  costMicros: 1_000_000,
  ...over,
})

const counts = (sections: ReturnType<typeof sectionsOf>) =>
  sections.map((s) => [s.name, s.runs, s.merged, s.windowMicros])

Deno.test(`a run of no project counts for the group of its account`, () => {
  expect(counts(sectionsOf(facts([run({ account: `work` })])))).toEqual([
    [`Alpha`, 1, 0, 1_000_000],
    [`Beta`, 0, 0, 0],
  ])
})

Deno.test(`a run of a project counts for the project's group, whatever its account`, () => {
  const sections = sectionsOf(facts([run({ issue: `acme/shop#3`, account: `work` })]))
  expect(counts(sections)).toEqual([[`Alpha`, 0, 0, 0], [`Beta`, 1, 0, 1_000_000]])
})

Deno.test(`a mirrored run of a project with no group counts for no group`, () => {
  const sections = sectionsOf(facts([run({ issue: `acme/zond#1`, costMicros: null })]))
  expect(counts(sections)).toEqual([[`Alpha`, 0, 0, 0], [`Beta`, 0, 0, 0], [null, 1, 0, 0]])
})

Deno.test(`a merged issue counts for its project's group, else for no group`, () => {
  const sections = sectionsOf(facts([], [`spy4x/seed#1`, `acme/zond#2`]))
  expect(counts(sections)).toEqual([[`Alpha`, 0, 1, 0], [`Beta`, 0, 0, 0], [null, 0, 1, 0]])
})

Deno.test(`the no-group section is left out with no run and no merged issue`, () => {
  expect(sectionsOf(facts([])).map((s) => s.name)).toEqual([`Alpha`, `Beta`])
})

Deno.test(`each named group keeps its spend today, limit and hold; no group has none`, () => {
  const sections = sectionsOf(facts([run({})]))
  expect(sections.map((s) => [s.name, s.todayMicros, s.limitUsd, s.held])).toEqual([
    [`Alpha`, 1_000_000, 40, false],
    [`Beta`, 12_000_000, 10, true],
    [null, 0, 0, false],
  ])
})
