import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { toEngineRun } from "./runs.ts"

const record = {
  id: `01900000-0000-7000-8000-000000000001`,
  name: `lead`,
  mode: 3,
  cwd: `/home/u/sync/code/worktrees/seed/feat/x`,
  parent: null,
  parentIssue: null,
  issue: null,
  startedAt: new Date(`2026-11-12T01:00:00Z`),
  endedAt: null,
  status: `running`,
  costMicros: `12345678`,
  title: null,
}

describe(`toEngineRun`, () => {
  it(`parses the cost as integer micros and names the project from the folder`, () => {
    const run = toEngineRun(record, undefined)
    expect(run.costMicros).toBe(12_345_678)
    expect(run.project).toBe(`seed`)
    expect(run.startedAt).toBe(`2026-11-12T01:00:00.000Z`)
    expect(run.endedAt).toBeNull()
  })

  it(`leaves review rounds and CI wait null while the run has no transcript`, () => {
    const run = toEngineRun(record, undefined)
    expect([run.reviewRounds, run.ciWaitSec]).toEqual([null, null])
    const seen = toEngineRun(record, { id: record.id, reviewRounds: 2, ciWaitSec: null })
    expect([seen.reviewRounds, seen.ciWaitSec]).toEqual([2, 0])
  })

  it(`reads a run without a cost as zero micros`, () => {
    expect(toEngineRun({ ...record, costMicros: null }, undefined).costMicros).toBe(0)
  })
})
