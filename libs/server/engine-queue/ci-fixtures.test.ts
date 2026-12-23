/**
 * Merge on green against real, recorded GitHub answers (`testing/ci/*.json`): pull request heads
 * and default branches of public repositories on GitHub Actions, CircleCI and Woodpecker, as
 * `gh pr view` and the main read return them. Each file names its source and recording time.
 */
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type Exec, ghCli, type MergeView } from "./github.ts"
import { readMain } from "./live-red-main.ts"
import {
  type CheckRule,
  MergeAct,
  type MergeCandidate,
  NO_CI,
  NO_RULE,
  verdict,
} from "./merge-green.ts"
import actionsGreen from "./testing/ci/actions-green.json" with { type: "json" }
import actionsRed from "./testing/ci/actions-red.json" with { type: "json" }
import actionsPending from "./testing/ci/actions-pending.json" with { type: "json" }
import actionsNone from "./testing/ci/actions-none.json" with { type: "json" }
import actionsMain from "./testing/ci/actions-main.json" with { type: "json" }
import circleciGreen from "./testing/ci/circleci-green.json" with { type: "json" }
import circleciRed from "./testing/ci/circleci-red.json" with { type: "json" }
import circleciMain from "./testing/ci/circleci-main.json" with { type: "json" }
import woodpeckerGreen from "./testing/ci/woodpecker-green.json" with { type: "json" }
import woodpeckerRed from "./testing/ci/woodpecker-red.json" with { type: "json" }
import woodpeckerPending from "./testing/ci/woodpecker-pending.json" with { type: "json" }
import woodpeckerMain from "./testing/ci/woodpecker-main.json" with { type: "json" }

/** A recorded pull request head. */
interface RecordedHead {
  headRefOid: string
  statusCheckRollup: unknown[]
}

const PR = `acme/rostok#5`
const GREEN_MAIN = [{ oid: `c`.repeat(40), state: `SUCCESS`, contexts: [] }]

/** What merge on green decides on `head` under `checks`, every other row letting it through. */
function judge(head: RecordedHead, checks: CheckRule = NO_RULE) {
  const pr: MergeCandidate = {
    pr: PR,
    head: head.headRefOid,
    item: `acme/rostok#1`,
    title: `feat: thing`,
    passedAt: `2026-12-01T00:00:00Z`,
    fixesRedMain: false,
    redFix: null,
    builtFor: null,
    checks,
    failurePause: null,
    stopped: null,
  }
  const view = {
    title: `feat: thing`,
    author: { login: `acme` },
    state: `OPEN`,
    headRefOid: head.headRefOid,
    isDraft: false,
    mergeable: `MERGEABLE`,
    mergeStateStatus: `CLEAN`,
    baseRefName: `main`,
    headRefName: `feat/thing`,
    isCrossRepository: false,
    closingIssuesReferences: [],
    comments: [{
      author: { login: `acme` },
      body: `<!-- agent -->\nGate passed.\n<!-- gate-passed ${head.headRefOid} -->`,
    }],
    statusCheckRollup: head.statusCheckRollup,
  } as unknown as MergeView
  return verdict(pr, view, { commits: GREEN_MAIN })
}

for (
  const [name, head] of [
    [`GitHub Actions`, actionsGreen],
    [`CircleCI`, circleciGreen],
    [`Woodpecker`, woodpeckerGreen],
  ] as const
) {
  Deno.test(`a green ${name} head merges`, () => {
    expect(judge(head)).toEqual({ act: MergeAct.Merge })
  })
}

Deno.test(`a green head still waits for a required check it does not have`, () => {
  const rule = { required: [`ci/woodpecker/pr/ci-browser`], withoutCi: false, merging: true }
  expect(judge(woodpeckerGreen, rule)).toEqual({
    act: MergeAct.Hold,
    why: `ci/woodpecker/pr/ci-browser not green`,
    checks: true,
  })
})

Deno.test(`a CircleCI head merges with its check run and its statuses listed as required`, () => {
  const rule = { required: [`ci`, `ci/circleci: test-linux`], withoutCi: false, merging: true }
  expect(judge(circleciGreen, rule)).toEqual({ act: MergeAct.Merge })
})

Deno.test(`a red GitHub Actions head is red at its failed job`, () => {
  expect(judge(actionsRed)).toEqual({
    act: MergeAct.Red,
    urls: [`https://github.com/denoland/std/actions/runs/29094713358/job/86398389805`],
  })
})

Deno.test(`a red CircleCI head is red at both its failed check run and its failed status`, () => {
  const decided = judge(circleciRed)
  expect(decided.act).toBe(MergeAct.Red)
  expect((decided as { urls: string[] }).urls).toHaveLength(2)
})

Deno.test(`a red Woodpecker head is red at its failed and its errored pipeline`, () => {
  const decided = judge(woodpeckerRed)
  expect(decided.act).toBe(MergeAct.Red)
  expect((decided as { urls: string[] }).urls).toHaveLength(2)
})

Deno.test(`a GitHub Actions head with a run in progress waits, though the run says SUCCESS`, () => {
  expect(judge(actionsPending)).toEqual({
    act: MergeAct.Hold,
    why: `1 check(s) are not green`,
    checks: true,
  })
})

Deno.test(`a Woodpecker head with pending pipelines waits`, () => {
  expect(judge(woodpeckerPending)).toEqual({
    act: MergeAct.Hold,
    why: `6 check(s) are not green`,
    checks: true,
  })
})

Deno.test(`a head with no checks holds plainly, or merges when its project has no CI`, () => {
  expect(judge(actionsNone)).toEqual({ act: MergeAct.Hold, why: NO_CI })
  expect(judge(actionsNone, { required: [], withoutCi: true, merging: true }))
    .toEqual({ act: MergeAct.Merge })
})

/** The main read of `ghCli` over one recorded answer. */
function mainOf(recorded: { data: unknown }) {
  const exec: Exec = () =>
    Promise.resolve({
      success: true,
      code: 0,
      stdout: JSON.stringify({ data: recorded.data }),
      stderr: ``,
    })
  return ghCli(exec).mainCommits(`owner/repo`)
}

for (
  const [name, recorded, length, red, url] of [
    [
      `GitHub Actions`,
      actionsMain,
      6,
      4,
      /^https:\/\/github\.com\/denoland\/std\/actions\/runs\/\d+\/job\/\d+$/,
    ],
    // CircleCI's CLI merges with merge commits: 3 of the 6 recorded are its side commits.
    [`CircleCI`, circleciMain, 3, 1, /^https:\/\/app\.circleci\.com\/workflow\//],
    // Woodpecker's own main went red on a Codecov status, beside its green pipelines.
    [`Woodpecker`, woodpeckerMain, 6, 3, /^https:\/\/app\.codecov\.io\//],
  ] as const
) {
  Deno.test(`a ${name} main reads green at its newest commit and red at its failed one`, async () => {
    const commits = await mainOf(recorded)
    expect(commits).toHaveLength(length)
    expect(commits.every(({ contexts }) => contexts.length > 0)).toBe(true)
    expect(readMain({ commits })).toMatchObject({ kind: `green`, commit: commits[0].oid })
    const call = readMain({ commits: commits.slice(red) })
    expect(call.kind).toBe(`red`)
    const read = (call as { red: { url: string; failed: string[]; pipeline: number } }).red
    expect(read.url).toMatch(url)
    expect(read.failed.length).toBeGreaterThan(0)
    expect(read.pipeline).toBe(0)
  })
}
