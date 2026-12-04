import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { MAX_DETAIL } from "@domain/engine"
import { type LessonRecord, timeLostRows } from "./time-lost.ts"

const lesson = (kind: string, minutes: number, detail = kind, tokens: number | null = null) =>
  ({ kind, detail, minutes, tokens }) satisfies LessonRecord
const noWaits = { waits: 0, sec: null, micros: null }

describe(`timeLostRows`, () => {
  it(`groups lessons by category, the longest one's detail first`, () => {
    const rows = timeLostRows([
      lesson(`Review round`, 4, `Second round`, 100),
      lesson(`review_round`, 9, `Missed a test`, null),
      lesson(`review-round`, 2, `Typo`, 50),
    ], noWaits)
    expect(rows).toEqual([{
      label: `Review round`,
      note: `Missed a test (and 2 more)`,
      minutes: 15,
      tokens: 150,
      micros: null,
    }])
  })

  it(`leaves tokens null when no lesson of the category recorded any`, () => {
    expect(timeLostRows([lesson(`flaky`, 3)], noWaits)[0].tokens).toBeNull()
  })

  it(`uses a CI-wait lesson's estimate when no wait was measured`, () => {
    expect(timeLostRows([lesson(`ci_wait`, 7, `Runner queue`)], noWaits)).toEqual([{
      label: `CI wait`,
      note: `Runner queue`,
      minutes: 7,
      tokens: null,
      micros: null,
    }])
  })

  it(`shows measured waits with no lesson as the number of waits and their cost`, () => {
    expect(timeLostRows([], { waits: 1, sec: 90, micros: 400_000 })).toEqual([
      { label: `CI wait`, note: `1 wait`, minutes: 1.5, tokens: null, micros: 400_000 },
    ])
    expect(timeLostRows([], { waits: 3, sec: 60, micros: null })[0].note).toBe(`3 waits`)
  })

  it(`lets measured waits win over a lesson's estimate, keeping the lesson's note and tokens`, () => {
    const rows = timeLostRows(
      [lesson(`CI wait`, 5, `Woodpecker queue`, 900)],
      { waits: 2, sec: 1560, micros: 4_000_000 },
    )
    expect(rows).toEqual([{
      label: `CI wait`,
      note: `Woodpecker queue`,
      minutes: 26,
      tokens: 900,
      micros: 4_000_000,
    }])
  })

  it(`falls back to the lesson's estimate when the measured waits sum to no time`, () => {
    expect(timeLostRows([lesson(`ci-wait`, 5)], { waits: 1, sec: 0, micros: 0 })[0].minutes).toBe(5)
  })

  it(`keeps the five longest, ties by name`, () => {
    const kinds = [`a`, `b`, `c`, `d`, `e`, `f`]
    const rows = timeLostRows(kinds.map((kind) => lesson(kind, kind === `f` ? 9 : 1)), noWaits)
    expect(rows.map((row) => row.label)).toEqual([`F`, `A`, `B`, `C`, `D`])
  })

  it(`clips a long detail, so an agent's text cannot flood the card`, () => {
    const [row] = timeLostRows([lesson(`x`, 1, `y`.repeat(MAX_DETAIL + 1))], noWaits)
    expect(row.note.length).toBe(MAX_DETAIL)
    expect(row.note.endsWith(`…`)).toBe(true)
  })
})
