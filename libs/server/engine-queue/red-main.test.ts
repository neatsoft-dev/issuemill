import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { KINDS } from "./cli.ts"
import { DecisionKind } from "./queue.ts"
import { liveMains, type RedMain, shadowMains, shadowStep, streakStep } from "./red-main.ts"

const REPO = `acme/shop`
const FIX = `${REPO}#90`
const red = (over: Partial<RedMain> = {}): RedMain => ({
  repo: REPO,
  pipeline: 7,
  issue: FIX,
  ...over,
})
const kinds = (mirrored: RedMain[], recorded: RedMain[]) =>
  streakStep(mirrored, recorded).decisions.map((decision) => decision.kind)
const NEW_STREAK = [DecisionKind.WouldFileFix, DecisionKind.WouldAlert]

Deno.test(`historical red-main decisions keep their numbers and output names`, () => {
  expect(DecisionKind.WouldHoldMerge).toBe(8)
  expect(KINDS[DecisionKind.WouldHoldMerge]).toBe(`would_hold_merge`)
  expect(DecisionKind.WouldRelease).toBe(11)
  expect(KINDS[DecisionKind.WouldRelease]).toBe(`would_release`)
})

Deno.test(`a repository with no recorded row opens a streak with one fix and one alert row`, () => {
  const main = red()
  const why = `main of ${REPO} is red (pipeline 7); fix issue ${FIX}`
  const row = { project: `shop`, issue: FIX, rank: null, waitsOn: [] }
  expect(streakStep([main], [])).toEqual({
    decisions: [
      { kind: DecisionKind.WouldFileFix, reason: `would file a fix issue: ${why}`, ...row },
      { kind: DecisionKind.WouldAlert, reason: `would alert: ${why}`, ...row },
    ],
    write: [main],
    remove: [],
  })
})

Deno.test(`a new streak with no fix issue yet records its decisions with a null issue`, () => {
  const { decisions } = streakStep([red({ issue: null })], [])
  expect(decisions.map((decision) => decision.issue)).toEqual([null, null])
  expect(decisions[1].reason).toBe(`would alert: main of ${REPO} is red (pipeline 7)`)
})

Deno.test(`a recorded row with another pipeline is a new streak`, () => {
  const main = red({ pipeline: 8 })
  expect(kinds([main], [red()])).toEqual(NEW_STREAK)
  expect(streakStep([main], [red()]).write).toEqual([main])
})

Deno.test(`a recorded fix issue the mirror replaced is a new streak on the same pipeline`, () => {
  const main = red({ issue: `${REPO}#91` })
  expect(kinds([main], [red()])).toEqual(NEW_STREAK)
  expect(streakStep([main], [red()]).write).toEqual([main])
})

Deno.test(`a recorded fix issue the mirror cleared is a new streak on the same pipeline`, () => {
  const main = red({ issue: null })
  expect(kinds([main], [red()])).toEqual(NEW_STREAK)
  expect(streakStep([main], [red()]).write).toEqual([main])
})

Deno.test(`a fix issue appearing on a recorded row is stored as the same streak`, () => {
  expect(streakStep([red()], [red({ issue: null })])).toEqual({
    decisions: [],
    write: [red()],
    remove: [],
  })
})

Deno.test(`an unchanged streak records and writes nothing`, () => {
  expect(streakStep([red()], [red()])).toEqual({ decisions: [], write: [], remove: [] })
  const open = red({ issue: null })
  expect(streakStep([open], [open])).toEqual({ decisions: [], write: [], remove: [] })
})

Deno.test(`a recorded repository the mirror no longer shows is deleted with one release row`, () => {
  expect(streakStep([], [red()])).toEqual({
    decisions: [{
      kind: DecisionKind.WouldRelease,
      reason: `would release merges: main of ${REPO} is green`,
      project: `shop`,
      issue: null,
      rank: null,
      waitsOn: [],
    }],
    write: [],
    remove: [REPO],
  })
})

Deno.test(`each repository that went green records its own release row`, () => {
  const seed = red({ repo: `spy4x/seed` })
  expect(
    streakStep([seed], [red(), seed, red({ repo: `acme/oko` })]).decisions.map((row) => row.reason),
  )
    .toEqual([
      `would release merges: main of ${REPO} is green`,
      `would release merges: main of acme/oko is green`,
    ])
})

const LIVE_REPO = `spy4x/seed`
const LIVE = new Set([`seed`])

Deno.test(`leaving Live keeps the failure even if the mirror is empty or shows another pipeline`, () => {
  const recorded = { ...red(), live: true }
  for (const mirror of [[], [red({ pipeline: 8 })]]) {
    expect(shadowStep(mirror, [recorded], new Set())).toEqual({
      decisions: [],
      write: [],
      remove: [],
    })
  }
})

Deno.test(`the shadow step leaves a live repository's recorded row alone when the mirror lacks it`, () => {
  const own = red({ repo: LIVE_REPO, pipeline: 12, issue: `${LIVE_REPO}#4` })
  const step = shadowStep([], [own, red()], LIVE)
  expect(step.remove).toEqual([REPO])
  expect(step.decisions.map((decision) => decision.kind)).toEqual([DecisionKind.WouldRelease])
})

Deno.test(`the shadow step ignores a live repository's mirrored red main`, () => {
  const own = red({ repo: LIVE_REPO, pipeline: 12, issue: `${LIVE_REPO}#4` })
  const mirrored = red({ repo: LIVE_REPO, pipeline: 3, issue: null })
  expect(shadowStep([mirrored], [own], LIVE)).toEqual({ decisions: [], write: [], remove: [] })
  expect(shadowStep([mirrored], [], LIVE)).toEqual({ decisions: [], write: [], remove: [] })
})

Deno.test(`live and shadow red mains split by the repository's project name`, () => {
  const rows = [red(), red({ repo: LIVE_REPO })]
  expect(liveMains(rows, LIVE).map((row) => row.repo)).toEqual([LIVE_REPO])
  expect(shadowMains(rows, LIVE).map((row) => row.repo)).toEqual([REPO])
})
