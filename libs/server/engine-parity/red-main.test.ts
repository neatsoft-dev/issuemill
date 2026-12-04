/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import {
  type HeldPr,
  heldPrs,
  HOLD_LAG_MS,
  prUrl,
  type RedMainInputs,
  redMainSection,
  releases,
} from "./red-main.ts"

const DAY = `2026-11-16`
const REPO = `acme/shop`
const PR = `${REPO}#5`
const MERGED = new Date(`${DAY}T12:00:00.000Z`)
const MINUTE = 60_000

/** `minutes` after the merge; negative is before it. */
const after = (minutes: number) => new Date(MERGED.getTime() + minutes * MINUTE)
/** `ms` after the merge. */
const afterMs = (ms: number) => new Date(MERGED.getTime() + ms)

const held = (...holds: Date[]): HeldPr => ({ pr: PR, holds })
const green = (at: Date, repo = REPO) => ({ at, repo })

const inputs = (over: Partial<RedMainInputs> = {}): RedMainInputs => ({
  day: DAY,
  held: [],
  releases: [],
  merges: [{ pr: PR, at: MERGED }],
  ...over,
})

/** What the section says of the one merge: `agreed`, or its line's verdict and cause. */
const verdict = (over: Partial<RedMainInputs>) => {
  const section = redMainSection(inputs(over))
  const [line] = section.lines
  return line ? [line.explained, line.cause] : section.agreed === 1 ? `agreed` : `not judged`
}

const JUST_BEFORE = [true, `merged just before the new engine saw the red main`]
const SAW_GREEN = [true, `the old engine saw green first; the mirror lags`]
const WHILE_HELD = [false, `merged while the new engine held it`]

Deno.test(`a merge a hold follows within the lag is explained as just before the red main`, () => {
  expect(verdict({ held: [held(after(3))] })).toEqual(JUST_BEFORE)
})

Deno.test(`a merge a hold follows at exactly the lag is explained`, () => {
  expect(verdict({ held: [held(afterMs(HOLD_LAG_MS))] })).toEqual(JUST_BEFORE)
})

Deno.test(`a merge a hold follows just past the lag is agreed`, () => {
  expect(verdict({ held: [held(afterMs(HOLD_LAG_MS + 1))] })).toBe(`agreed`)
})

Deno.test(`a merge with no hold before or after it is agreed`, () => {
  expect(verdict({ held: [held()] })).toBe(`agreed`)
})

Deno.test(`a merge after main went green is agreed`, () => {
  expect(verdict({ held: [held(after(-30))], releases: [green(after(-10))] })).toBe(`agreed`)
})

Deno.test(`a merge at the very moment main went green is agreed`, () => {
  expect(verdict({ held: [held(after(-30))], releases: [green(MERGED)] })).toBe(`agreed`)
})

Deno.test(`a merge just before the release row is explained: the mirror lags`, () => {
  expect(verdict({ held: [held(after(-5))], releases: [green(afterMs(1))] })).toEqual(SAW_GREEN)
})

Deno.test(`a release at exactly the lag after the merge explains it`, () => {
  expect(verdict({ held: [held(after(-5))], releases: [green(afterMs(HOLD_LAG_MS))] }))
    .toEqual(SAW_GREEN)
})

Deno.test(`a release just past the lag after the merge leaves it unexplained`, () => {
  expect(verdict({ held: [held(after(-5))], releases: [green(afterMs(HOLD_LAG_MS + 1))] }))
    .toEqual(WHILE_HELD)
})

Deno.test(`a merge on a still red main is unexplained though the hold rows stop right before it`, () => {
  // As live: the old engine's merge removes the entry, so the last hold row precedes the merge.
  expect(verdict({ held: [held(after(-20), after(-10), after(-1))] })).toEqual(WHILE_HELD)
})

Deno.test(`a hold at the very moment of the merge is the hold the merge went against`, () => {
  expect(verdict({ held: [held(MERGED)] })).toEqual(WHILE_HELD)
})

Deno.test(`a release before the latest hold ended an earlier streak and explains nothing`, () => {
  const twoStreaks = { held: [held(after(-60), after(-5))], releases: [green(after(-30))] }
  expect(verdict(twoStreaks)).toEqual(WHILE_HELD)
})

Deno.test(`a release at the very moment of the latest hold explains nothing`, () => {
  expect(verdict({ held: [held(after(-5))], releases: [green(after(-5))] })).toEqual(WHILE_HELD)
})

Deno.test(`a release of another repository explains nothing`, () => {
  expect(verdict({ held: [held(after(-5))], releases: [green(after(-1), `acme/seed`)] }))
    .toEqual(WHILE_HELD)
})

Deno.test(`holds and releases are judged whatever order they arrive in`, () => {
  const section = redMainSection(inputs({
    held: [held(after(-1), after(-50), after(-20))],
    releases: [green(after(40)), green(after(5))],
  }))
  expect(section.lines).toEqual([{
    pr: PR,
    mergedAt: MERGED.toISOString(),
    firstHold: after(-50).toISOString(),
    lastHold: after(-1).toISOString(),
    ...{ explained: true, cause: SAW_GREEN[1] },
  }])
})

Deno.test(`a held PR not merged that day adds no line and still counts as held`, () => {
  const section = redMainSection(inputs({ held: [held(after(-5))], merges: [] }))
  expect(section).toEqual({
    clean: true,
    held: 1,
    agreed: 0,
    explained: 0,
    unexplained: 0,
    lines: [],
  })
})

Deno.test(`a merge outside the UTC day is not judged`, () => {
  for (const at of [`2026-11-15T23:59:59.999Z`, `2026-11-17T00:00:00.000Z`]) {
    const merged = new Date(at)
    const section = redMainSection(inputs({
      held: [{ pr: PR, holds: [new Date(merged.getTime() - MINUTE)] }],
      merges: [{ pr: PR, at: merged }],
    }))
    expect([section.clean, section.agreed, section.lines]).toEqual([true, 0, []])
  }
})

Deno.test(`a merge at the first and the last millisecond of the UTC day is judged`, () => {
  for (const at of [`2026-11-16T00:00:00.000Z`, `2026-11-16T23:59:59.999Z`]) {
    const merged = new Date(at)
    const section = redMainSection(inputs({
      held: [{ pr: PR, holds: [new Date(merged.getTime() - MINUTE)] }],
      merges: [{ pr: PR, at: merged }],
    }))
    expect(section.unexplained).toBe(1)
  }
})

Deno.test(`only a hold inside the day counts a PR as held that day`, () => {
  const yesterday = new Date(`2026-11-15T12:00:00.000Z`)
  const section = redMainSection(inputs({
    held: [{ pr: `${REPO}#6`, holds: [yesterday] }, held(after(-5))],
    merges: [],
  }))
  expect(section.held).toBe(1)
})

Deno.test(`a hold from the day before still counts against a merge of this day`, () => {
  const yesterday = new Date(`2026-11-15T23:00:00.000Z`)
  expect(verdict({ held: [held(yesterday)] })).toEqual(WHILE_HELD)
})

Deno.test(`a day with no holds is clean`, () => {
  expect(redMainSection(inputs({ merges: [] }))).toEqual({
    clean: true,
    held: 0,
    agreed: 0,
    explained: 0,
    unexplained: 0,
    lines: [],
  })
})

Deno.test(`an explained merge keeps the section clean and an unexplained one does not`, () => {
  const explained = redMainSection(inputs({ held: [held(after(3))] }))
  expect([explained.clean, explained.explained, explained.unexplained]).toEqual([true, 1, 0])
  const unexplained = redMainSection(inputs({ held: [held(after(-1))] }))
  expect([unexplained.clean, unexplained.explained, unexplained.unexplained])
    .toEqual([false, 0, 1])
})

Deno.test(`the lines run in merge order`, () => {
  const other = `${REPO}#6`
  const section = redMainSection(inputs({
    held: [held(after(-5)), { pr: other, holds: [after(-30)] }],
    merges: [{ pr: PR, at: MERGED }, { pr: other, at: after(-20) }],
  }))
  expect(section.lines.map((line) => line.pr)).toEqual([other, PR])
})

Deno.test(`hold rows group by PR, and a reason that names no readable PR is skipped`, () => {
  const why = `main of ${REPO} is red (pipeline 7)`
  const rows = [
    { at: after(-2), reason: `held merge of ${PR}: ${why}` },
    { at: after(-1), reason: `held merge of ${REPO}#oops: ${why}` },
    { at: after(0), reason: `held merge of ${REPO}: ${why}` },
    { at: after(1), reason: `held merge of ${PR}: ${why}; fix issue ${REPO}#9` },
  ]
  expect(heldPrs(rows)).toEqual([{ pr: PR, holds: [after(-2), after(1)] }])
})

Deno.test(`a malformed hold reason neither crashes the section nor counts as held`, () => {
  const held = heldPrs([{
    at: after(-1),
    reason: `held merge of ${REPO}#: main of ${REPO} is red`,
  }])
  expect(redMainSection(inputs({ held })).held).toBe(0)
})

Deno.test(`a release reason that does not read as the tick wrote it is skipped`, () => {
  expect(releases([
    { at: MERGED, reason: `would release merges: main of ${REPO} is green` },
    { at: MERGED, reason: `would release merges` },
  ])).toEqual([{ at: MERGED, repo: REPO }])
})

Deno.test(`a PR's url is the one the mirror stores`, () => {
  expect(prUrl(PR)).toBe(`https://github.com/acme/shop/pull/5`)
})
