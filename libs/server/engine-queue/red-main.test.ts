/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { DecisionKind } from "./queue.ts"
import {
  alertedRepo,
  heldMerge,
  heldMerges,
  heldPr,
  liveMains,
  pendingPrs,
  type RedMain,
  redMainTitle,
  releasedRepo,
  shadowMains,
  shadowStep,
  streakStep,
} from "./red-main.ts"

const REPO = `acme/shop`
const FIX = `${REPO}#90`
const red = (over: Partial<RedMain> = {}): RedMain => ({
  repo: REPO,
  pipeline: 7,
  issue: FIX,
  ...over,
})
const mains = (...rows: RedMain[]) => new Map(rows.map((row) => [row.repo, row]))
const kinds = (mirrored: RedMain[], recorded: RedMain[]) =>
  streakStep(mirrored, recorded).decisions.map((decision) => decision.kind)
const NEW_STREAK = [DecisionKind.WouldFileFix, DecisionKind.WouldAlert]

Deno.test(`pendingPrs reads the pr of each entry that has a string one`, () => {
  expect(pendingPrs([{ pr: `${REPO}#1` }, { pr: 2 }, null, `x`, {}, { pr: `${REPO}#3` }]))
    .toEqual([`${REPO}#1`, `${REPO}#3`])
})

Deno.test(`pendingPrs gives no PR for merges that are no list`, () => {
  for (const merges of [null, undefined, `[{"pr":"a/b#1"}]`, 3, { pr: `a/b#1` }]) {
    expect(pendingPrs(merges)).toEqual([])
  }
})

Deno.test(`a PR in a red repository holds the item, naming the pipeline and the fix issue`, () => {
  expect(heldMerge(`${REPO}#1`, [`${REPO}#5`], mains(red()))).toEqual({
    kind: DecisionKind.WouldHoldMerge,
    reason: `held merge of ${REPO}#5: main of ${REPO} is red (pipeline 7); fix issue ${FIX}`,
    project: `shop`,
    issue: `${REPO}#1`,
    rank: null,
    waitsOn: [],
  })
})

Deno.test(`a red repository with no fix issue holds the item and names no fix issue`, () => {
  expect(heldMerge(`${REPO}#1`, [`${REPO}#5`], mains(red({ issue: null })))?.reason)
    .toBe(`held merge of ${REPO}#5: main of ${REPO} is red (pipeline 7)`)
})

Deno.test(`a PR in a green repository holds nothing`, () => {
  expect(heldMerge(`${REPO}#1`, [`spy4x/seed#5`], mains(red()))).toBeNull()
})

Deno.test(`the item that is the repository's fix issue is not held`, () => {
  expect(heldMerge(FIX, [`${REPO}#5`], mains(red()))).toBeNull()
})

Deno.test(`the fix issue of one repository is still held by another red repository`, () => {
  const seed = red({ repo: `spy4x/seed`, issue: `spy4x/seed#2` })
  expect(heldMerge(FIX, [`${REPO}#5`, `spy4x/seed#6`], mains(red(), seed))?.reason)
    .toContain(`held merge of spy4x/seed#6`)
})

Deno.test(`the project of a hold is the item's repository, not the PR's`, () => {
  const seed = red({ repo: `spy4x/seed`, issue: null })
  expect(heldMerge(`${REPO}#1`, [`spy4x/seed#6`], mains(seed))?.project).toBe(`shop`)
})

Deno.test(`one item with two held PRs records one hold`, () => {
  const pending = [{ issue: `${REPO}#1`, merges: [{ pr: `${REPO}#5` }, { pr: `${REPO}#6` }] }]
  expect(heldMerges(pending, [red()]).map((decision) => decision.reason)).toEqual([
    `held merge of ${REPO}#5: main of ${REPO} is red (pipeline 7); fix issue ${FIX}`,
  ])
})

Deno.test(`an item with unreadable merges records no hold`, () => {
  expect(heldMerges([{ issue: `${REPO}#1`, merges: `oops` }], [red()])).toEqual([])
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

Deno.test(`the alert title is the one the old engine sends`, () => {
  expect(redMainTitle(REPO)).toBe(`Red main: acme/shop`)
})

Deno.test(`the parsers read back what the builders write`, () => {
  for (const main of [red(), red({ issue: null })]) {
    const [, alert] = streakStep([main], []).decisions
    expect(alertedRepo(alert.reason)).toBe(REPO)
    expect(heldPr(heldMerge(`${REPO}#1`, [`${REPO}#5`], mains(main))!.reason)).toBe(`${REPO}#5`)
  }
  expect(releasedRepo(streakStep([], [red()]).decisions[0].reason)).toBe(REPO)
})

Deno.test(`a hold reason whose PR does not read as owner/repo#digits gives no PR`, () => {
  const held = (pr: string) => heldMerge(`${REPO}#1`, [pr], mains(red()))!.reason
  for (
    const pr of [
      REPO,
      `${REPO}#`,
      `${REPO}#abc`,
      `${REPO}#5x`,
      `${REPO}#5#6`,
      `${REPO}# 5`,
      `${REPO}#5\nx`,
      `${REPO}#5: main of ${REPO} is red (pipeline 1)`,
      `${REPO}#5: main of ${REPO} is red (pipeline 1); fix issue x`,
    ]
  ) expect(heldPr(held(pr))).toBeNull()
})

Deno.test(`a hold reason naming another repository than its PR's gives no PR`, () => {
  expect(heldPr(`held merge of ${REPO}#5: main of spy4x/seed is red (pipeline 7)`)).toBeNull()
})

Deno.test(`text that is no such reason gives no repository and no PR`, () => {
  for (
    const reason of [``, `held merge`, `would alert`, `would release merges: main of x is green`]
  ) {
    expect([alertedRepo(reason), releasedRepo(reason), heldPr(reason)]).toEqual([null, null, null])
  }
})

const LIVE_REPO = `spy4x/seed`
const LIVE = new Set([`seed`])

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
