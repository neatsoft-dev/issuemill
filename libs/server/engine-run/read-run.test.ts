import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type RunPageRow, toRunPage } from "./read-run.ts"

const NOW = new Date(`2026-11-12T10:00:00.000Z`)
const RUN = `01900000-0000-7000-8000-000000000001`
const PARENT = `01900000-0000-7000-8000-000000000002`

const row = (over: Partial<RunPageRow> = {}): RunPageRow => ({
  id: RUN,
  name: `tick`,
  mode: 3,
  model: `opus`,
  cwd: `/home/owner/sync/code/worktrees/seed/fix`,
  parent: null,
  issue: null,
  startedAt: new Date(`2026-11-12T09:00:00.000Z`),
  endedAt: null,
  status: `running`,
  activity: `Reading the diff.`,
  costMicros: `1250000`,
  turns: 4,
  resultJson: null,
  title: null,
  parentIssue: null,
  parentStartedAt: null,
  parentMode: null,
  ...over,
})

const lists = { events: [], lessons: [], links: [] }

describe(`toRunPage`, () => {
  it(`names the project from the issue, else from the worktree folder`, () => {
    expect(toRunPage(row(), undefined, lists, NOW).project).toBe(`seed`)
    expect(toRunPage(row({ issue: `spy4x/financy#3` }), undefined, lists, NOW).project)
      .toBe(`financy`)
  })

  it(`parses the cost as integer micros and keeps a missing cost and missing turns as missing`, () => {
    expect(toRunPage(row(), undefined, lists, NOW)).toMatchObject({
      costMicros: 1_250_000,
      turns: 4,
    })
    expect(toRunPage(row({ costMicros: null, turns: null }), undefined, lists, NOW))
      .toMatchObject({ costMicros: null, turns: null })
  })

  it(`keeps review rounds and CI wait missing without a transcript, and zero when it has one`, () => {
    expect(toRunPage(row(), undefined, lists, NOW)).toMatchObject({
      reviewRounds: null,
      ciWaitSec: null,
    })
    expect(toRunPage(row(), { reviewRounds: 0, ciWaitSec: `61.6` }, lists, NOW)).toMatchObject({
      reviewRounds: 0,
      ciWaitSec: 61.6,
    })
  })

  it(`gives a parent whose row is gone the run's own start and no mode`, () => {
    expect(toRunPage(row({ parent: PARENT }), undefined, lists, NOW).parent).toEqual({
      id: PARENT,
      issue: null,
      startedAt: `2026-11-12T09:00:00.000Z`,
      mode: null,
    })
    const known = row({
      parent: PARENT,
      parentIssue: `spy4x/seed#1`,
      parentStartedAt: new Date(`2026-11-12T08:00:00.000Z`),
      parentMode: 3,
    })
    expect(toRunPage(known, undefined, lists, NOW).parent).toEqual({
      id: PARENT,
      issue: `spy4x/seed#1`,
      startedAt: `2026-11-12T08:00:00.000Z`,
      mode: 3,
    })
    expect(toRunPage(row(), undefined, lists, NOW).parent).toBeNull()
  })

  it(`writes every time as ISO and parses the answer into a report`, () => {
    const page = toRunPage(
      row({ endedAt: new Date(`2026-11-12T09:30:00.000Z`), resultJson: `{"summary":"ok"}` }),
      undefined,
      lists,
      NOW,
    )
    expect([page.now, page.startedAt, page.endedAt]).toEqual([
      `2026-11-12T10:00:00.000Z`,
      `2026-11-12T09:00:00.000Z`,
      `2026-11-12T09:30:00.000Z`,
    ])
    expect(page.report?.summary).toBe(`ok`)
  })
})
