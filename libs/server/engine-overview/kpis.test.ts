import "@server/engine-settings/testing.ts"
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
  costMicros: 2_000_000,
  ...over,
})

const NONE = { merged7: 0, merged30: 0 }

describe(`projectKpis`, () => {
  it(`takes the merged counts it is given, and counts every run's cost over 7 and 30 engine days`, () => {
    const kpis = projectKpis(
      [
        fact(),
        fact({ startedAt: hoursAgo(2) }),
        fact({ issue: null, costMicros: 3_000_000 }),
        fact({ issue: `spy4x/seed#2`, status: `failed`, costMicros: 4_000_000 }),
        fact({ issue: `spy4x/seed#3`, startedAt: hoursAgo(8 * 24), costMicros: 10_000_000 }),
        fact({ issue: `spy4x/seed#4`, startedAt: hoursAgo(31 * 24), costMicros: 100_000_000 }),
      ],
      { merged7: 5, merged30: 6 },
      NOW,
    )
    expect(kpis).toMatchObject({
      merged7: 5,
      cost7Micros: 11_000_000,
      merged30: 6,
      cost30Micros: 21_000_000,
    })
  })

  it(`sums costs as exact integer micros, where float dollars would drift`, () => {
    const kpis = projectKpis(
      [
        fact({ costMicros: 100_000 }),
        fact({ costMicros: 200_000 }),
      ],
      NONE,
      NOW,
    )
    expect([kpis.cost7Micros, kpis.cost30Micros]).toEqual([300_000, 300_000])
    // Why: the same costs as dollars sum to 0.30000000000000004.
    expect(0.1 + 0.2).not.toBe(0.3)
  })

  it(`counts runs from the start of the engine day, running ones, and failures of 7 × 24 hours`, () => {
    const kpis = projectKpis(
      [
        fact({ status: `running` }),
        fact({ startedAt: hoursAgo(11), status: `timeout` }),
        fact({ startedAt: hoursAgo(9), status: `budget` }),
        fact({ startedAt: hoursAgo(7 * 24 - 1), status: `turns` }),
        fact({ startedAt: hoursAgo(7 * 24 + 1), status: `failed` }),
        fact({ startedAt: hoursAgo(40 * 24), status: `running` }),
      ],
      NONE,
      NOW,
    )
    expect(kpis).toMatchObject({ runsToday: 2, runningNow: 2, failed7: 3 })
  })

  it(`reads zeros for a project without runs`, () => {
    expect(projectKpis([], NONE, NOW)).toEqual({
      merged7: 0,
      cost7Micros: 0,
      merged30: 0,
      cost30Micros: 0,
      runsToday: 0,
      runningNow: 0,
      failed7: 0,
    })
  })
})
