import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { dailySeries, projectDailySeries, type SessionSpend } from "./daily.ts"

describe(`dailySeries`, () => {
  const days = [`2026-11-10`, `2026-11-11`, `2026-11-12`]

  it(`puts each sum on its day and zero on the others`, () => {
    expect(dailySeries(days, [
      { day: `2026-11-10`, kind: `headless`, micros: 4_000_000 },
      { day: `2026-11-12`, kind: `headless`, micros: 1_500_000 },
      { day: `2026-11-11`, kind: `interactive`, micros: 2_000_000 },
    ])).toEqual({
      days,
      kinds: { headless: [4_000_000, 0, 1_500_000], interactive: [0, 2_000_000, 0] },
    })
  })

  it(`gives a kind whose only day is outside the range a series of zeros`, () => {
    expect(dailySeries(days, [{ day: `2026-11-13`, kind: `subagent`, micros: 9_000_000 }]).kinds)
      .toEqual({ subagent: [0, 0, 0] })
  })

  it(`has no kinds when nothing was spent`, () => {
    expect(dailySeries(days, []).kinds).toEqual({})
  })

  it(`keeps a kind named __proto__ as its own series`, () => {
    const { kinds } = dailySeries(days, [{
      day: `2026-11-10`,
      kind: `__proto__`,
      micros: 1_000_000,
    }])
    expect(Object.keys(kinds)).toEqual([`__proto__`])
    expect(({} as Record<string, unknown>)[0]).toBeUndefined()
  })
})

describe(`projectDailySeries`, () => {
  const days = [`2026-11-11`, `2026-11-12`]
  // 17:00 UTC is midnight of the next day in the engine's zone (UTC+7).
  const session = (over: Partial<SessionSpend>): SessionSpend => ({
    project: `-home-u-sync-code-seed`,
    kind: `headless`,
    startedAt: new Date(`2026-11-11T10:00:00Z`),
    micros: 1_000_000,
    ...over,
  })

  it(`adds up the project's sessions on their engine day, by kind`, () => {
    expect(projectDailySeries(
      days,
      [
        session({}),
        session({ micros: 2_500_000 }),
        session({ startedAt: new Date(`2026-11-11T17:00:00Z`), micros: 4_000_000 }),
        session({
          kind: `interactive`,
          project: `-home-u-sync-code-worktrees-seed-feat-x`,
          micros: 3_000_000,
        }),
      ],
      (project) => project === `seed`,
      [],
    )).toEqual({ days, kinds: { headless: [3_500_000, 4_000_000], interactive: [3_000_000, 0] } })
  })

  it(`leaves out another project's sessions, even one whose slug starts with this name`, () => {
    const kinds = projectDailySeries(
      days,
      [
        session({ project: `-home-u-sync-code-seed-next`, kind: `subagent` }),
        session({ project: null, kind: `subagent` }),
        session({ project: `-home-u-sync-code-shop` }),
      ],
      (project) => project === `seed`,
      [`seed`, `seed-next`],
    ).kinds
    expect(kinds).toEqual({})
  })

  it(`gives no series to a kind whose only session is outside the days`, () => {
    const kinds = projectDailySeries(
      days,
      [
        session({ startedAt: new Date(`2026-11-09T10:00:00Z`) }),
      ],
      (project) => project === `seed`,
      [],
    ).kinds
    expect(kinds).toEqual({})
  })
})
