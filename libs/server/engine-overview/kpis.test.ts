import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { projectKpis } from "./kpis.ts"
import type { RunFact } from "./runs.ts"

// 10:00 on 12 November in the engine's zone (Asia/Ho_Chi_Minh, UTC+7): its day starts at 17:00 UTC.
const NOW = new Date(`2026-11-12T03:00:00.000Z`)
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString()

const fact = (over: Partial<RunFact> = {}): RunFact => ({
  id: `01900000-0000-7000-8000-000000000001`,
  issue: `spy4x/seed#1`,
  project: `seed`,
  status: `done`,
  startedAt: hoursAgo(1),
  costUsd: 2,
  ...over,
})

describe(`projectKpis`, () => {
  it(`counts distinct issues of done runs as merged, and every run's cost, over 7 and 30 days`, () => {
    const kpis = projectKpis([
      fact(),
      fact({ startedAt: hoursAgo(2) }),
      fact({ issue: null, costUsd: 3 }),
      fact({ issue: `spy4x/seed#2`, status: `failed`, costUsd: 4 }),
      fact({ issue: `spy4x/seed#3`, startedAt: hoursAgo(8 * 24), costUsd: 10 }),
      fact({ issue: `spy4x/seed#4`, startedAt: hoursAgo(31 * 24), costUsd: 100 }),
    ], NOW)
    expect(kpis).toMatchObject({ merged7: 1, cost7: 11, merged30: 2, cost30: 21 })
  })

  it(`counts runs from the start of the engine day, running ones, and failures of 7 × 24 hours`, () => {
    const kpis = projectKpis([
      fact({ status: `running` }),
      fact({ startedAt: hoursAgo(11), status: `timeout` }),
      fact({ startedAt: hoursAgo(9), status: `budget` }),
      fact({ startedAt: hoursAgo(7 * 24 - 1), status: `turns` }),
      fact({ startedAt: hoursAgo(7 * 24 + 1), status: `failed` }),
      fact({ startedAt: hoursAgo(40 * 24), status: `running` }),
    ], NOW)
    expect(kpis).toMatchObject({ runsToday: 2, runningNow: 2, failed7: 3 })
  })

  it(`reads zeros for a project without runs`, () => {
    expect(projectKpis([], NOW)).toEqual({
      merged7: 0,
      cost7: 0,
      merged30: 0,
      cost30: 0,
      runsToday: 0,
      runningNow: 0,
      failed7: 0,
    })
  })
})
