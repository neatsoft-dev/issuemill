import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { NO_FILTERS, type RunListRow } from "@domain/engine"
import type { Language } from "@domain/identity"
import { runPage, toEngineRun } from "./runs.ts"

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

describe(`runPage's search`, () => {
  const row = (id: string, over: Partial<RunListRow>): RunListRow => ({
    id,
    name: `lead`,
    mode: 3,
    issue: null,
    title: null,
    project: `shop`,
    status: `done`,
    startedAt: `2026-11-12T01:00:00.000Z`,
    endedAt: `2026-11-12T01:30:00.000Z`,
    costMicros: 0,
    ...over,
  })
  const ROWS = [
    row(`lead`, {}),
    row(`running`, { mode: 2, issue: `acme/shop#7`, title: `Fix the cart`, status: `running` }),
    row(`weird`, { mode: 4, status: `weird` }),
    row(`untitled`, { mode: 2, issue: `acme/shop#9` }),
    // Shown as "Out of time": the English word is not the stored one.
    row(`timeout`, { mode: 2, issue: `acme/shop#8`, title: `Slow build`, status: `timeout` }),
  ]
  const found = (q: string, language?: Language) =>
    runPage(
      ROWS,
      { filters: { ...NO_FILTERS, q }, since: null, limit: 50, after: null },
      {},
      language,
    )
      .runs.map((one) => one.id)

  it(`finds a status by its English word when no language is asked for`, () => {
    expect(found(`Running`)).toEqual([`running`])
    expect(found(`Out of time`)).toEqual([`timeout`])
  })

  it(`does not find a status by its Arabic word when no language is asked for`, () => {
    expect(found(`قيد التنفيذ`)).toEqual([])
  })

  it(`finds a status by its word in the asked language`, () => {
    expect(found(`قيد التنفيذ`, `ar`)).toEqual([`running`])
  })

  it(`still finds a status by its English word in another language`, () => {
    expect(found(`Running`, `ar`)).toEqual([`running`])
    expect(found(`Out of time`, `ar`)).toEqual([`timeout`])
  })

  it(`finds a run by its kind's name in the asked language`, () => {
    expect(found(`تشغيل القائد`, `ar`)).toEqual([`lead`])
  })

  it(`still finds a run by its kind's English name in another language`, () => {
    expect(found(`Lead run`, `ar`)).toEqual([`lead`])
  })

  it(`still finds a run by its English title line in another language`, () => {
    expect(found(`Lead run, 12 Nov 01:00`, `ar`)).toEqual([`lead`])
    expect(found(`Run on #9`, `ar`)).toEqual([`untitled`])
  })

  it(`does not find a status by its word in a language other than the asked one`, () => {
    expect(found(`قيد التنفيذ`, `de`)).toEqual([])
  })

  it(`finds an unknown status by its own word in any language`, () => {
    expect(found(`weird`, `ar`)).toEqual([`weird`])
  })

  it(`finds a status by its English word when English is asked for`, () => {
    expect(found(`Running`, `en`)).toEqual([`running`])
    expect(found(`Out of time`, `en`)).toEqual([`timeout`])
  })
})
