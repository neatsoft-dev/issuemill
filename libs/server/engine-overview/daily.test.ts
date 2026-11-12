import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { dailySeries } from "./daily.ts"

describe(`dailySeries`, () => {
  const days = [`2026-11-10`, `2026-11-11`, `2026-11-12`]

  it(`puts each sum on its day and zero on the others`, () => {
    expect(dailySeries(days, [
      { day: `2026-11-10`, kind: `headless`, usd: 4 },
      { day: `2026-11-12`, kind: `headless`, usd: 1.5 },
      { day: `2026-11-11`, kind: `interactive`, usd: 2 },
    ])).toEqual({ days, kinds: { headless: [4, 0, 1.5], interactive: [0, 2, 0] } })
  })

  it(`gives a kind whose only day is outside the range a series of zeros`, () => {
    expect(dailySeries(days, [{ day: `2026-11-13`, kind: `subagent`, usd: 9 }]).kinds)
      .toEqual({ subagent: [0, 0, 0] })
  })

  it(`has no kinds when nothing was spent`, () => {
    expect(dailySeries(days, []).kinds).toEqual({})
  })

  it(`keeps a kind named __proto__ as its own series`, () => {
    const { kinds } = dailySeries(days, [{ day: `2026-11-10`, kind: `__proto__`, usd: 1 }])
    expect(Object.keys(kinds)).toEqual([`__proto__`])
    expect(({} as Record<string, unknown>)[0]).toBeUndefined()
  })
})
