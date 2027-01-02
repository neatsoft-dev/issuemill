import { expect } from "@std/expect"
import { FakeTime } from "@std/testing/time"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { type Pipeline, RedKind } from "./ci-flake.ts"
import { ghCli, type GitHub, type MainCommit } from "./github.ts"
import {
  Issues,
  LeadState,
  type MergeCandidate,
  type MergeDeps,
  mergeGreen,
  NO_RULE,
  RedAct,
} from "./merge-green.ts"
import { type MainMerge, MainMerged } from "./merge-main.ts"
import { Base, Checks, Main, Mergeable, Push, Read, Step, WaitFor } from "./next-step.ts"
import { type PullRow, recordPulls, storeMergeWaits, storePullSteps } from "./pull-steps.ts"
import {
  fakeCi,
  fakeLeads,
  fakeRedHeads,
  pipelineOf,
  pipelineUrl,
  ROOM_NOW,
  roomOf,
} from "./testing/fake-ci.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"

setInstall(TEST_INSTALL)

const HEAD = `a`.repeat(40)
const REPO = `acme/rostok`
const PR = `${REPO}#5`
const CI = `ci/woodpecker/pr/ci`
const main = (state: string): MainCommit[] => [{ oid: `c`.repeat(40), state, contexts: [] }]

const candidate = (over: Partial<MergeCandidate> = {}): MergeCandidate => ({
  pr: PR,
  head: HEAD,
  item: `${REPO}#1`,
  title: `feat: thing`,
  passedAt: `2026-12-01T00:00:00Z`,
  fixesRedMain: false,
  redFix: null,
  builtFor: null,
  checks: { ...NO_RULE, merging: true },
  stopped: null,
  ...over,
})

const view = (over: Record<string, unknown> = {}) => ({
  labels: [],
  title: `feat: thing`,
  author: { login: `acme` },
  state: `OPEN`,
  headRefOid: HEAD,
  isDraft: false,
  mergeable: `MERGEABLE`,
  mergeStateStatus: `CLEAN`,
  baseRefName: `main`,
  headRefName: `feat/thing`,
  isCrossRepository: false,
  closingIssuesReferences: [],
  comments: [{
    author: { login: `acme` },
    body: `<!-- agent -->\n<!-- gate-passed ${HEAD} -->`,
    createdAt: `2026-12-01T00:00:00Z`,
  }],
  statusCheckRollup: [{ name: CI, conclusion: `SUCCESS` }],
  ...over,
})

const ISSUE = {
  repository_url: `https://api.github.com/repos/${REPO}`,
  id: 1,
  number: 1,
  title: `thing`,
  state: `open`,
  labels: [],
}
const closes = (number: number) => ({
  number,
  repository: { name: `rostok`, owner: { login: `acme` } },
})
const red = (context: string, n: number) => ({
  context,
  state: `FAILURE`,
  targetUrl: pipelineUrl(n),
})

/** A wip run its pull request's next push canceled before it began. */
const WIP_CANCELED: [string, Pipeline] = [`3/41`, {
  commit: HEAD,
  started: 0,
  finished: 1797894820,
  timeout: 60,
  status: `canceled`,
  workflows: [{ name: `wip`, state: `skipped`, children: [{ name: `git`, state: `canceled` }] }],
}]
const LINT_FAILED: [string, Pipeline] = [`3/40`, pipelineOf([[`lint`, `failure`]])]

/** One pass over `pr`, with and without the recorder: what each logged, and the recorded rows. */
async function pass(
  pr: MergeCandidate | MergeCandidate[],
  setup: (gh: FakeGh, ci: ReturnType<typeof fakeCi>, github: GitHub) => void = () => {},
  over: Partial<MergeDeps> = {},
) {
  const once = async (record: boolean) => {
    const gh = fakeGh()
    gh.mainCommits.set(REPO, main(`SUCCESS`))
    gh.mergeViews.set(PR, view())
    gh.closingPulls.set(REPO, [])
    const ci = fakeCi()
    const github = ghCli((...args) => gh.exec(...args))
    setup(gh, ci, github)
    const log: string[] = []
    const ports: MergeDeps = {
      manualOnly: () => Promise.resolve(false),
      github,
      oldEngineState: () => Promise.resolve(`inactive\n`),
      deployRefusal: () => Promise.resolve(null),
      ci,
      redHeads: fakeRedHeads(),
      room: roomOf(),
      startLead: fakeLeads().startLead,
      mergeMain: () => Promise.resolve({ kind: MainMerged.Pushed, head: HEAD, lock: false }),
      checkouts: null,
      now: () => ROOM_NOW,
      wait: () => Promise.resolve(),
      log: (line) => log.push(line),
      ...over,
    }
    const pulls = Array.isArray(pr) ? pr : [pr]
    const recorded = recordPulls(pulls, ports)
    await mergeGreen(pulls, record ? recorded.ports : ports)
    return {
      log,
      calls: gh.calls,
      reads: ci.reads,
      rows: recorded.rows(),
      ports: recorded.ports,
      waits: recorded.waits(),
    }
  }
  const [plain, recorded] = [await once(false), await once(true)]
  expect(recorded.log).toEqual(plain.log)
  expect(recorded.calls).toEqual(plain.calls)
  expect(recorded.reads).toEqual(plain.reads)
  expect(plain.rows).toEqual([])
  return recorded
}

Deno.test(`green waits keep a failed merge without copying its error`, async () => {
  for (const error of [`private`, `not mergeable: private`]) {
    const { waits } = await pass(candidate(), (_, __, github) => {
      github.mergePull = () => Promise.reject(new Error(error))
    })
    expect(waits).toEqual({ [REPO]: `MergeFailed` })
  }
})

Deno.test(`green waits keep one actual hold per repository even when another merges`, async () => {
  const second = `${REPO}#6`
  const other = `acme/shop#7`
  for (const merged of [PR, second, other]) {
    const { waits } = await pass(
      [candidate(), candidate({ pr: second }), candidate({ pr: other })],
      (gh) => {
        gh.mainCommits.set(`acme/shop`, main(`SUCCESS`))
        gh.closingPulls.set(`acme/shop`, [])
        for (const pr of [PR, second, other]) {
          gh.mergeViews.set(
            pr,
            view({
              isDraft: pr !== merged && pr !== second,
              headRefOid: pr === second && pr !== merged ? `b`.repeat(40) : HEAD,
            }),
          )
        }
      },
    )
    expect(waits).toEqual({ [merged === other ? REPO : `acme/shop`]: `AskOwner` })
  }
})

Deno.test(`green waits exclude empty, closed and pending pulls`, async () => {
  expect((await pass([])).waits).toEqual({})
  for (
    const over of [{ state: `CLOSED` }, { statusCheckRollup: [{ name: CI, conclusion: null }] }]
  ) {
    expect((await pass(candidate(), (gh) => gh.mergeViews.set(PR, view(over)))).waits).toEqual({})
  }
})

const only = (rows: PullRow[]): PullRow => {
  expect(rows).toHaveLength(1)
  return rows[0]
}

Deno.test(`a merge is recorded with the facts it was decided on, not those after it`, async () => {
  const row = only((await pass(candidate())).rows)
  expect(row).toMatchObject({
    pr: PR,
    head: HEAD,
    did: { step: Step.Merge, waitFor: null },
    next: { step: Step.Merge, waitFor: null },
  })
  expect(row.facts).toMatchObject({
    read: Read.Fresh,
    open: true,
    gated: true,
    byHand: false,
    base: Base.Main,
    issues: Issues.Free,
    mergeable: Mergeable.Yes,
    checks: Checks.Green,
    main: Main.Green,
    push: Push.None,
  })
})

Deno.test(`a pull request closed or merged during the pass is no longer open`, async () => {
  for (const state of [`CLOSED`, `MERGED`]) {
    const { rows } = await pass(candidate(), (gh) => {
      let reads = 0
      const exec = gh.exec
      gh.exec = (args, options) => {
        if (args[1] === `pr` && args[2] === `view` && ++reads === 2) {
          gh.mergeViews.set(PR, view({ state }))
        }
        return exec(args, options)
      }
    })
    const row = only(rows)
    expect(row.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Gate })
    expect(row.facts.open).toBe(false)
    expect(row.next).toEqual(row.did)
  }
})

Deno.test(`a pull closed after GitHub refused an outdated merge is closed on reread`, async () => {
  const { rows } = await pass(candidate(), (gh, _, github) => {
    github.mergePull = () => {
      gh.mergeViews.set(PR, view({ state: `CLOSED` }))
      return Promise.reject(new Error(`Head branch is out of date`))
    }
  })
  const row = only(rows)
  expect(row.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Gate })
  expect(row.facts.open).toBe(false)
  expect(row.next).toEqual(row.did)
})

Deno.test(`a full CI queue holds the branch update instead of restarting checks`, async () => {
  const { rows } = await pass(candidate(), (gh, ci) => {
    gh.mergeViews.set(PR, view({ mergeable: `CONFLICTING` }))
    ci.pendingRepos = () => Promise.resolve(Array(20).fill(REPO))
  })
  const row = only(rows)
  expect(row.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Room })
  expect(row.next).toEqual(row.did)
})

Deno.test(`an earlier branch update holds only its own pull request`, async () => {
  for (const ref of [PR, `${REPO}#6`]) {
    const updates = new Map([[ref, Promise.resolve()]])
    const row = only((await pass(candidate(), undefined, { updates })).rows)
    expect(row.did).toEqual(
      ref === PR ? { step: Step.Wait, waitFor: WaitFor.Run } : { step: Step.Merge, waitFor: null },
    )
    expect(row.next).toEqual(row.did)
  }
})

Deno.test(`a stale update and an overlap with main both call for a branch update`, async () => {
  for (const stale of [true, false]) {
    const { rows } = await pass(candidate(), (gh, _, github) => {
      gh.mergeViews.set(PR, view({ mergeStateStatus: stale ? `BEHIND` : `CLEAN` }))
      github.overlaps = () => Promise.resolve(true)
    }, {
      mergeMain: () => Promise.resolve({ kind: MainMerged.Stale }),
    })
    const row = only(rows)
    expect(row.did).toEqual({ step: Step.UpdateBranch, waitFor: null })
    expect(row.next).toEqual(row.did)
  }
})

Deno.test(`recordPulls agrees with merge-green on lead red merging main, falling back, audit G1/G2, and nightly-only hold`, async () => {
  type CiFake = ReturnType<typeof fakeCi>
  const prRed = (step = `check`, log = [`error: compile error`]) => (gh: FakeGh, ci: CiFake) => {
    gh.mergeViews.set(PR, view({ statusCheckRollup: [red(CI, 41)] }))
    ci.pipelines.set(`3/41`, pipelineOf([[step, `failure`, 7]]))
    ci.logs.set(`3/41/7`, log)
  }
  const mainWith =
    (commits: MainCommit[], pipes: Record<string, Pipeline>) => (gh: FakeGh, ci: CiFake) => {
      gh.mainCommits.set(REPO, commits)
      for (const [key, pipe] of Object.entries(pipes)) ci.pipelines.set(key, pipe)
    }
  const g1 = `d`.repeat(40)
  const g2 = `e`.repeat(40)
  const r1 = `b`.repeat(40)
  const fixed: MainCommit[] = [
    {
      oid: g1,
      state: `SUCCESS`,
      contexts: [{
        context: `ci/woodpecker/push/ci`,
        state: `SUCCESS`,
        targetUrl: pipelineUrl(51),
      }],
    },
    {
      oid: r1,
      state: `FAILURE`,
      contexts: [{
        context: `ci/woodpecker/push/ci`,
        state: `FAILURE`,
        targetUrl: pipelineUrl(50),
      }],
    },
  ]
  const fixedPipes: Record<string, Pipeline> = {
    "3/51": pipelineOf([[`check`, `success`, 1]]),
    "3/50": pipelineOf([[`check`, `failure`, 2]]),
  }

  // 1. Lead red matching recent red main -> UpdateBranch
  const mergeRow = only(
    (await pass(
      candidate(),
      (gh, ci) => {
        prRed()(gh, ci)
        mainWith(fixed, fixedPipes)(gh, ci)
      },
      { mergeMain: () => Promise.resolve({ kind: MainMerged.Pushed, head: HEAD, lock: false }) },
    )).rows,
  )
  expect(mergeRow.did).toEqual({ step: Step.UpdateBranch, waitFor: null })
  expect(mergeRow.next).toEqual(mergeRow.did)

  // 2. Lead red falling back to Repair when merge adds nothing
  const fallbackRow = only(
    (await pass(
      candidate(),
      (gh, ci) => {
        prRed()(gh, ci)
        mainWith(fixed, fixedPipes)(gh, ci)
      },
      { mergeMain: () => Promise.resolve({ kind: MainMerged.Nothing }) },
    )).rows,
  )
  expect(fallbackRow.did).toEqual({ step: Step.Repair, waitFor: null })
  expect(fallbackRow.next).toEqual(fallbackRow.did)

  // 3. Audit empty merge at G1 stays Repair, then G2 tries UpdateBranch again
  const auditRed = (gh: FakeGh, ci: CiFake) => {
    prRed(`audit`, [`Found 1 vulnerability`])(gh, ci)
    gh.pullFiles.set(PR, { files: [{ path: `src/a.ts` }] })
  }
  const g1Commit = [{
    oid: g1,
    state: `SUCCESS`,
    contexts: [{ context: `ci/woodpecker/push/ci`, state: `SUCCESS`, targetUrl: pipelineUrl(51) }],
  }]
  const g1Pipe: Record<string, Pipeline> = {
    "3/51": pipelineOf([[`audit`, `success`, 1]]),
  }
  const runAuditOnce = async (
    oid: string,
    heads: ReturnType<typeof fakeRedHeads>,
    merged: MainMerge,
  ) => {
    const gh = fakeGh()
    const ci = fakeCi()
    gh.closingPulls.set(REPO, [])
    auditRed(gh, ci)
    mainWith([{ ...g1Commit[0], oid }], g1Pipe)(gh, ci)
    const rec = recordPulls([candidate()], {
      manualOnly: () => Promise.resolve(false),
      github: ghCli((...args) => gh.exec(...args)),
      oldEngineState: () => Promise.resolve(`inactive\n`),
      deployRefusal: () => Promise.resolve(null),
      ci,
      redHeads: heads,
      room: roomOf(),
      startLead: fakeLeads().startLead,
      mergeMain: () => Promise.resolve(merged),
      checkouts: null,
      now: () => ROOM_NOW,
      wait: () => Promise.resolve(),
      log: () => {},
    })
    await mergeGreen([candidate()], rec.ports)
    return only(rec.rows())
  }
  const auditHeads = fakeRedHeads()
  await auditHeads.claim(PR, g1, RedAct.MainMerged, `${REPO}#1`)
  const sameG1 = await runAuditOnce(g1, auditHeads, { kind: MainMerged.Nothing })
  expect(sameG1.did).toEqual({ step: Step.Repair, waitFor: null })
  expect(sameG1.next).toEqual(sameG1.did)
  const g2Heads = fakeRedHeads()
  await g2Heads.claim(PR, g1, RedAct.MainMerged, `${REPO}#1`)
  const g2Row = await runAuditOnce(g2, g2Heads, {
    kind: MainMerged.Pushed,
    head: HEAD,
    lock: false,
  })
  expect(g2Row.did).toEqual({ step: Step.UpdateBranch, waitFor: null })
  expect(g2Row.next).toEqual(g2Row.did)

  // 4. Nightly-only red main holds PR with WaitFor.Main
  const heldRow = only(
    (await pass(
      candidate(),
      (gh, ci) => {
        prRed(`audit`)(gh, ci)
        mainWith([{
          oid: g1,
          state: `FAILURE`,
          contexts: [
            { context: `ci/woodpecker/push/ci`, state: `SUCCESS`, targetUrl: pipelineUrl(49) },
            { context: `ci/woodpecker/cron/nightly`, state: `FAILURE`, targetUrl: pipelineUrl(50) },
          ],
        }], {
          "3/49": pipelineOf([[`audit`, `success`, 1]]),
          "3/50": pipelineOf([[`audit`, `failure`, 2]]),
        })(gh, ci)
      },
    )).rows,
  )
  expect(heldRow.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Main })
  expect(heldRow.next).toEqual(heldRow.did)
})

const missing = { oid: HEAD, state: null, contexts: [] }
const pushed = {
  ...main(`SUCCESS`)[0],
  contexts: [{ context: `ci/woodpecker/push/ci`, state: `SUCCESS`, targetUrl: null }],
}

const libraryPr = `ci/woodpecker/pr/woodpecker`
const libraryPush = `ci/woodpecker/push/woodpecker`
const library = (state: string, oid = HEAD): MainCommit => ({
  oid,
  state: state === `FAILURE` ? state : `SUCCESS`,
  contexts: [{ context: libraryPush, state, targetUrl: null }],
})
const older = library(`SUCCESS`, pushed.oid)
const libraryChecks = { ...NO_RULE, required: [libraryPr], merging: true, mergeAll: true }

for (
  const [name, commits, push, green, step, options] of [
    [`green library push admits a merge`, [library(`SUCCESS`)], Push.Green, true, Step.Merge],
    [
      `pending library push uses earlier green`,
      [library(`PENDING`), older],
      Push.Pending,
      true,
      Step.Merge,
    ],
    [`missing library push uses earlier green`, [missing, older], Push.Missing, true, Step.Merge],
    [`missing library push has no history`, main(`SUCCESS`), Push.None, false, Step.Wait],
    [`another push workflow cannot qualify`, [pushed], Push.None, false, Step.Wait],
    [
      `PR and scheduled checks cannot qualify`,
      [{
        ...pushed,
        contexts: [libraryPr, `ci/woodpecker/cron/woodpecker`, `ci/woodpecker/tag/woodpecker`]
          .map((context) => ({ context, state: `SUCCESS`, targetUrl: null })),
      }],
      Push.None,
      false,
      Step.Wait,
    ],
    [
      `failed library push supersedes green`,
      [library(`FAILURE`), older],
      Push.Red,
      false,
      Step.Wait,
    ],
    [`reviewed fix can land on failed push`, [library(`FAILURE`)], Push.Red, false, Step.Merge, {
      fixesRedMain: true,
      mergeAll: true,
    }],
    [
      `unknown push blocks older green`,
      [library(`UNKNOWN`), older],
      Push.Pending,
      false,
      Step.Wait,
    ],
    [
      `cancelled push skips back to green`,
      [library(`CANCELLED`), older],
      Push.Pending,
      true,
      Step.Merge,
    ],
    [`errored tip still holds`, [library(`ERROR`), older], Push.Red, true, Step.Wait],
    [
      `outside trial waits for library push`,
      [library(`PENDING`), older],
      Push.Pending,
      true,
      Step.Wait,
      { mergeAll: false, fixesRedMain: false },
    ],
  ] as const
) {
  Deno.test(`#3002 ${name}`, async () => {
    const { mergeAll = true, fixesRedMain = false } = options ?? {}
    const pr = candidate({ checks: { ...libraryChecks, mergeAll }, fixesRedMain })
    const { rows } = await pass(pr, (gh) => {
      gh.mergeViews.set(
        PR,
        view({ statusCheckRollup: [{ name: libraryPr, conclusion: `SUCCESS` }] }),
      )
      gh.mainCommits.set(REPO, [...commits])
    })
    const row = only(rows)
    expect(row.did?.step).toBe(step)
    expect(row.facts.push).toBe(push)
    expect(row.facts.lastPushGreen).toBe(green)
    expect(row.next).toEqual(row.did)
  })
}

Deno.test(`#3002 green library push cannot replace a required PR check`, async () => {
  const { rows } = await pass(
    candidate({ checks: libraryChecks }),
    (gh) => gh.mainCommits.set(REPO, [older]),
  )
  expect(only(rows).did?.step).toBe(Step.Wait)
})

Deno.test(`#3002 each project uses its own workflow and ci wins when both are required`, async () => {
  const repo = `acme/other`
  const other = candidate({
    pr: `${repo}#6`,
    item: `${repo}#2`,
    checks: { ...libraryChecks, required: [libraryPr, CI] },
  })
  const { rows } = await pass([candidate({ checks: libraryChecks }), other], (gh) => {
    const statusCheckRollup = [libraryPr, CI].map((context) => ({
      context,
      state: `SUCCESS`,
      targetUrl: pipelineUrl(41),
    }))
    gh.mergeViews.set(PR, view({ statusCheckRollup }))
    gh.mergeViews.set(other.pr, view({ statusCheckRollup }))
    gh.mainCommits.set(REPO, [older])
    gh.mainCommits.set(repo, [pushed])
    gh.closingPulls.set(repo, [])
  })
  expect(rows.map((row) => row.did?.step)).toEqual([Step.Merge, Step.Merge])
  expect(rows.map((row) => row.facts.push)).toEqual([Push.Green, Push.Green])
})

Deno.test(`the trial waits on a missing build without a previous green push`, async () => {
  const pr = candidate({ checks: { ...NO_RULE, merging: true, mergeAll: true } })
  const { rows } = await pass(pr, (gh) =>
    gh.mainCommits.set(REPO, [missing, {
      ...pushed,
      contexts: [{ ...pushed.contexts[0], state: `CANCELLED` }],
    }]))
  const row = only(rows)
  expect(row.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Main })
  expect(row.next).toEqual(row.did)
})

Deno.test(`a missing build never permits a merge on a stale or already used tip`, async () => {
  const pr = candidate({ checks: { ...NO_RULE, merging: true, mergeAll: true } })
  for (const used of [true, false]) {
    const previousBases = new Map([[REPO, used ? [HEAD] : []]])
    const { rows } = await pass(pr, (gh) => {
      gh.mainCommits.set(REPO, [missing, pushed])
      if (!used) gh.branchHeads.set(REPO, `b`.repeat(40))
    }, { previousBases })
    const row = only(rows)
    expect(row.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Main })
    expect(row.next).toEqual(row.did)
  }
})

Deno.test(`a moved main during the final comparison needs another read before a merge`, async () => {
  const { rows } = await pass(candidate(), (gh) => {
    gh.compares.set(`${REPO}:main...${HEAD}`, `${HEAD}\n${HEAD}`)
  })
  const row = only(rows)
  expect(row.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Answer })
  expect(row.next).toEqual(row.did)
})

Deno.test(`a manual or unread issue holds an audit failure when main has no passing audit`, async () => {
  for (const manual of [true, false]) {
    const { rows } = await pass(candidate(), (gh, ci) => {
      gh.mergeViews.set(PR, view({ statusCheckRollup: [red(CI, 41)] }))
      gh.pullFiles.set(PR, { files: [{ path: `src/a.ts` }] })
      if (manual) gh.restIssues.set(candidate().item, { ...ISSUE, labels: [`manual`] })
      else gh.failing.add(candidate().item)
      ci.pipelines.set(`3/41`, pipelineOf([[`audit`, `failure`, 7]]))
      ci.logs.set(`3/41/7`, [`Found 6 vulnerabilities`])
    })
    const row = only(rows)
    expect(row.facts.red).toBe(RedKind.Audit)
    expect(row.did).toEqual(
      manual
        ? { step: Step.AskOwner, waitFor: null }
        : { step: Step.Wait, waitFor: WaitFor.Answer },
    )
    expect(row.next).toEqual(row.did)
  }
})

Deno.test(`a missing main build after a green push holds only projects outside the merge trial`, async () => {
  for (const mergeAll of [false, true]) {
    const pr = candidate({ checks: { ...NO_RULE, merging: true, mergeAll } })
    const { rows } = await pass(pr, (gh) => gh.mainCommits.set(REPO, [missing, pushed]))
    const row = only(rows)
    expect(row.facts.push).toBe(Push.Missing)
    expect(row.did).toEqual(
      mergeAll ? { step: Step.Merge, waitFor: null } : { step: Step.Wait, waitFor: WaitFor.Main },
    )
    expect(row.next).toEqual(row.did)
  }
})

Deno.test(`#2162 the recorded main agrees with the hold on which checks count`, async () => {
  const [push, cron] = [`ci/woodpecker/push/ci`, `ci/woodpecker/cron/ci`]
  const commit = (n: string, state: string, ...checks: [string, string][]): MainCommit => ({
    oid: n.repeat(40),
    state,
    contexts: checks.map(([context, s]) => ({ context, state: s, targetUrl: `` })),
  })
  const passed = commit(`2`, `SUCCESS`, [push, `SUCCESS`])
  const failed = commit(`2`, `FAILURE`, [push, `FAILURE`])
  const cronRed = (state: string) => commit(`1`, `FAILURE`, [push, state], [cron, `FAILURE`])
  const cases: [string, MainCommit[], Main][] = [
    [`push passed, cron failed`, [cronRed(`SUCCESS`)], Main.Green],
    [`push failed`, [cronRed(`FAILURE`)], Main.Red],
    [`push pending over a passed one`, [cronRed(`PENDING`), passed], Main.Green],
    [`push pending over a failed one`, [cronRed(`PENDING`), failed], Main.Red],
    [`only a failed cron so far`, [commit(`1`, `FAILURE`, [cron, `FAILURE`]), passed], Main.Green],
    [`no push check at all`, [commit(`1`, `FAILURE`, [cron, `FAILURE`])], Main.Red],
  ]
  for (const [name, commits, expected] of cases) {
    const { rows, log } = await pass(candidate(), (gh) => gh.mainCommits.set(REPO, commits))
    expect([name, only(rows).facts.main]).toEqual([name, expected])
    const holds = log.some((line) => line.includes(`main is red at`))
    expect([name, holds]).toEqual([name, expected === Main.Red])
  }
})

Deno.test(`a held pull request is recorded with what holds it`, async () => {
  const cases: [Record<string, unknown>, string, Record<string, unknown>, WaitFor | null][] = [
    [
      { statusCheckRollup: [{ name: CI, conclusion: null }] },
      `SUCCESS`,
      { checks: Checks.Pending },
      WaitFor.Checks,
    ],
    [{ mergeable: `UNKNOWN` }, `SUCCESS`, { mergeable: Mergeable.Unknown }, WaitFor.Answer],
    [{ headRefOid: `b`.repeat(40) }, `SUCCESS`, { gated: false }, WaitFor.Gate],
    [{}, `FAILURE`, { main: Main.Red }, WaitFor.Main],
    [{ isDraft: true }, `SUCCESS`, { draft: true }, null],
  ]
  for (const [over, state, facts, waitFor] of cases) {
    const { rows } = await pass(candidate(), (gh) => {
      gh.mergeViews.set(PR, view(over))
      gh.mainCommits.set(REPO, main(state))
    })
    const row = only(rows)
    expect(row.facts).toMatchObject(facts)
    expect(row.did).toEqual({ step: waitFor ? Step.Wait : Step.AskOwner, waitFor })
    expect(row.next).toEqual(row.did)
  }
})

Deno.test(`a pull request without a valid gate waits for one`, async () => {
  const { rows } = await pass(
    candidate(),
    (gh) => gh.mergeViews.set(PR, view({ comments: [] })),
  )
  const row = only(rows)
  expect(row.facts.gated).toBe(false)
  expect(row.next).toEqual({ step: Step.Wait, waitFor: WaitFor.Gate })
  expect(row.did).toEqual(row.next)
})

Deno.test(`a base branch or an issue that holds a merge is recorded`, async () => {
  const closed = { ...ISSUE, state: `closed`, state_reason: `not_planned` }
  const closing = view({ closingIssuesReferences: [closes(1)] })
  const cases: [string, (gh: FakeGh) => void, Record<string, unknown>, WaitFor | null][] = [
    [
      `another base`,
      (gh) => gh.mergeViews.set(PR, view({ baseRefName: `next` })),
      { base: Base.Other },
      null,
    ],
    [
      `an unwanted issue`,
      (gh) => {
        gh.mergeViews.set(PR, closing)
        gh.restIssues.set(`${REPO}#1`, closed)
      },
      { issues: Issues.Owner },
      null,
    ],
    [
      `an issue nobody could read`,
      (gh) => {
        gh.mergeViews.set(PR, closing)
        gh.failing.add(`${REPO}#1`)
      },
      { issues: Issues.Unread },
      WaitFor.Answer,
    ],
  ]
  for (const [, setup, facts, waitFor] of cases) {
    const row = only((await pass(candidate(), setup)).rows)
    expect(row.facts).toMatchObject(facts)
    expect(row.next).toEqual({ step: waitFor ? Step.Wait : Step.AskOwner, waitFor })
    expect(row.did).toEqual(row.next)
  }
})

Deno.test(`a base that changed after the gate starts a run`, async () => {
  const { rows } = await pass(
    candidate(),
    (gh) => {
      gh.restIssues.set(`${REPO}#1`, ISSUE)
      gh.baseChanges.set(PR, `2026-12-02T00:00:00Z`)
    },
  )
  const row = only(rows)
  expect(row.facts).toMatchObject({ base: Base.Changed, issues: Issues.Free })
  expect(row.next).toEqual({ step: Step.Repair, waitFor: null })
  expect(row.did).toEqual(row.next)
})

Deno.test(`a red pull request whose issue is blocked waits for that issue`, async () => {
  const { rows } = await pass(candidate(), (gh, ci) => {
    gh.mergeViews.set(PR, view({ statusCheckRollup: [red(CI, 40)] }))
    gh.restIssues.set(`${REPO}#1`, ISSUE)
    gh.blockedBy.set(`${REPO}#1`, [{ ...ISSUE, number: 3 }])
    ci.pipelines.set(...LINT_FAILED)
  })
  const row = only(rows)
  expect(row.facts).toMatchObject({ checks: Checks.Red, issues: Issues.Blocked })
  expect(row.next).toEqual({ step: Step.Wait, waitFor: WaitFor.Issue })
  expect(row.did).toEqual(row.next)
})

Deno.test(`a red wip check beside full ones counts unless its run was only canceled`, async () => {
  const wip = (state: string) => ({ ...red(`ci/woodpecker/pr/wip`, 41), state })
  const full = { context: CI, state: `SUCCESS`, targetUrl: pipelineUrl(40) }
  const cases: [string, boolean, Checks | null][] = [
    [`FAILURE`, false, Checks.Red],
    [`ERROR`, true, Checks.Green],
    [`ERROR`, false, null],
  ]
  for (const [state, canceled, checks] of cases) {
    const { rows } = await pass(candidate(), (gh, ci) => {
      gh.mergeViews.set(PR, view({ statusCheckRollup: [full, wip(state)] }))
      if (canceled) ci.pipelines.set(...WIP_CANCELED)
    })
    expect(only(rows).facts.checks).toBe(checks)
  }
})

Deno.test(`#2169 a wip failure its green restart replaced is recorded as green`, async () => {
  const full = { context: CI, state: `SUCCESS`, targetUrl: pipelineUrl(40) }
  const { rows } = await pass(candidate(), (gh, ci) => {
    gh.mergeViews.set(
      PR,
      view({ statusCheckRollup: [full, red(`ci/woodpecker/pr/wip`, 39)] }),
    )
    ci.pipelines.set(`3/39`, {
      commit: HEAD,
      status: `failure`,
      workflows: [{
        name: `wip`,
        state: `failure`,
        children: [{ name: `clone`, state: `failure`, id: 7 }],
      }],
    })
    ci.pipelines.set(`3/40`, { commit: HEAD, status: `success`, parent: 39 })
    ci.logs.set(`3/39/7`, [`fatal: Could not resolve host: github.com`])
  })
  const row = only(rows)
  expect(row.facts.checks).toBe(Checks.Green)
  expect(row.did).toEqual(row.next)
})

Deno.test(`what the shared read does not say stays unknown`, async () => {
  const node = {
    title: `feat: thing`,
    author: { login: `acme` },
    state: `OPEN`,
    headRefOid: HEAD,
    isDraft: false,
    mergeable: `MERGEABLE`,
    mergeStateStatus: `CLEAN`,
    comments: { nodes: view().comments, pageInfo: { hasNextPage: false } },
    commits: {
      nodes: [{
        commit: {
          oid: HEAD,
          statusCheckRollup: {
            state: `SUCCESS`,
            contexts: {
              nodes: [{ context: CI, state: `SUCCESS` }],
              pageInfo: { hasNextPage: false },
            },
          },
        },
      }],
    },
  }
  const other = structuredClone(node)
  other.commits.nodes[0].commit.oid = `b`.repeat(40)
  const cases: [unknown, Record<string, unknown>][] = [
    [node, { gated: true, byHand: null, checks: Checks.Green }],
    [{ ...node, author: { login: `guest` } }, { byHand: true }],
    [{ ...node, comments: { nodes: [], pageInfo: { hasNextPage: true } } }, { gated: null }],
    [{ ...node, comments: { nodes: [], pageInfo: { hasNextPage: false } } }, { gated: false }],
    [other, { checks: null }],
  ]
  for (const [pull, facts] of cases) {
    const recorded = recordPulls(
      [candidate()],
      {
        github: { mergeSnapshots: () => Promise.resolve(new Map([[PR, pull]])) },
        log: () => {},
      } as unknown as MergeDeps,
    )
    await recorded.ports.github.mergeSnapshots([PR])
    expect(recorded.waits()).toEqual(pull === other ? {} : { [REPO]: `NoTurn` })
    recorded.ports.log(`merge-green: ${PR} held: unclassified private detail`)
    expect(recorded.waits()).toEqual(pull === other ? {} : { [REPO]: `Other` })
    recorded.ports.log(`merge-green: ${PR} held: main is red`)
    expect(recorded.waits()).toEqual(pull === other ? {} : { [REPO]: `Main` })
    const row = only(recorded.rows())
    expect(row.facts).toMatchObject({ read: Read.Snapshot, ...facts })
    expect(row.next.step).toBe(facts.byHand ? Step.AskOwner : Step.Wait)
  }
})

Deno.test(`a fact that cannot be noted never stops the pass`, async () => {
  const lines: string[] = []
  const tally = { count: 1, since: ROOM_NOW }
  const recorded = recordPulls([candidate()], {
    github: { mergeSnapshots: () => Promise.resolve(new Map([[PR, null]])) },
    redHeads: { ...fakeRedHeads(), tally: () => Promise.resolve(tally) },
    now: () => {
      throw Object.assign(new Error(`private`), { name: `private` })
    },
    log: (line: string) => lines.push(line),
  } as unknown as MergeDeps)
  expect(await recorded.ports.redHeads.tally(PR, HEAD, RedAct.Pending)).toBe(tally)
  expect((await recorded.ports.github.mergeSnapshots([PR])).get(PR)).toBeNull()
  recorded.ports.log(`merge-green: ${PR} held: it is a draft`)
  expect(lines).toEqual([`merge-green: ${PR} held: it is a draft`])
  expect(only(recorded.rows()).facts.overdue).toBeNull()
  expect(lines.slice(1)).toEqual([`pull-steps: a fact was not recorded: code or data fault`])
})

Deno.test(`a red pull request is recorded with what the checks ended on and the room`, async () => {
  const { rows } = await pass(
    candidate(),
    (gh) =>
      gh.mergeViews.set(
        PR,
        view({
          statusCheckRollup: [red(CI, 40)],
        }),
      ),
  )
  const { facts } = only(rows)
  expect(facts.checks).toBe(Checks.Red)
  expect(facts.red).not.toBeNull()
})

Deno.test(`a red pull request whose full run is active waits for its checks`, async () => {
  for (const active of [`pending`, `running`] as const) {
    const { rows } = await pass(candidate(), (gh, ci) => {
      gh.mergeViews.set(PR, view({ statusCheckRollup: [red(CI, 40)] }))
      ci.activeFull = () => Promise.resolve(active)
    })
    const row = only(rows)
    expect(row.facts).toMatchObject({ checks: Checks.Pending, red: null })
    expect(row.next).toEqual({ step: Step.Wait, waitFor: WaitFor.Checks })
    expect(row.did).toEqual(row.next)
  }
})

Deno.test(`labels nobody read leave open whether only a person may merge it`, async () => {
  const cases: [Record<string, unknown>, boolean | null][] = [
    [{ labels: undefined }, null],
    [{ labels: undefined, author: { login: `guest` } }, true],
    [{ labels: [{ name: `bug` }] }, false],
    [{ labels: [{ name: `manual` }] }, true],
  ]
  for (const [over, byHand] of cases) {
    const { rows } = await pass(candidate(), (gh) => gh.mergeViews.set(PR, view(over)))
    const row = only(rows)
    expect(row.facts.byHand).toBe(byHand)
    expect(row.next.step).toBe(
      byHand === null ? Step.Wait : byHand ? Step.AskOwner : Step.Merge,
    )
  }
})

Deno.test(`green waits skip empty or untracked passes and report a failed write`, async () => {
  let writes = 0
  const sql = Object.assign(() => {
    writes++
    throw new Error(`private`)
  }, { json: (value: unknown) => value }) as unknown as postgres.Sql
  const lines: string[] = []
  const waits = { [REPO]: `Main` }
  const log = (line: string) => lines.push(line)
  const id = uuidV7()
  await storeMergeWaits(sql, id, {}, log)
  await storeMergeWaits(sql, undefined, waits, log)
  expect(writes).toBe(0)
  expect(lines).toEqual([])
  await storeMergeWaits(sql, id, waits, log)
  expect(writes).toBe(1)
  expect(lines).toEqual([`dispatcher: merge waits not saved: unexpected error`])
})

const database = (
  begin: (write: (query: () => void) => Promise<void>) => Promise<void>,
) => ({ begin } as unknown as postgres.Sql)

/** A database whose saves each wait for `release` and record the `pr@head` rows they wrote. */
function heldSaves() {
  const saved: string[][] = []
  const gates: PromiseWithResolvers<void>[] = []
  const sql = {
    json: (value: unknown) => value,
    async begin(write: (tx: unknown) => Promise<void>) {
      const gate = Promise.withResolvers<void>()
      gates.push(gate)
      await gate.promise
      await write((_text: unknown, ...values: unknown[]) => {
        const rows = values.find(Array.isArray) as { pr: string; head: string }[] | undefined
        if (rows) saved.push(rows.map(({ pr, head }) => `${pr}@${head}`))
        return Promise.resolve()
      })
    },
  } as unknown as postgres.Sql
  const release = async (save: number, fail = false) => {
    if (fail) gates[save].reject(new Error(`private`))
    else gates[save].resolve()
    await new Promise((done) => setTimeout(done))
  }
  return { sql, saved, gates, release }
}

const stepRow = (pr: string, head: string) =>
  ({ pr, head, facts: {}, next: { step: Step.Merge } }) as unknown as PullRow

Deno.test(`rows that arrive while a save runs are saved next, one per PR, the newest`, async () => {
  const { sql, saved, gates, release } = heldSaves()
  const store = (...rows: PullRow[]) => storePullSteps(sql, rows, () => ROOM_NOW, () => {})
  const saves = [
    store(stepRow(`a#1`, `1`)),
    store(stepRow(`b#1`, `1`), stepRow(`c#1`, `1`)),
    store(stepRow(`b#1`, `2`)),
  ]
  expect(gates.length).toBe(1)
  await release(0)
  await release(1)
  await Promise.all(saves)
  expect(saved).toEqual([[`a#1@1`], [`b#1@2`, `c#1@1`]])
})

Deno.test(`a failed save still runs the one that waits, and says so once`, async () => {
  const { sql, saved, release } = heldSaves()
  const lines: string[] = []
  const store = (pr: string) =>
    storePullSteps(sql, [stepRow(pr, `1`)], () => ROOM_NOW, (line) => lines.push(line))
  const saves = [store(`a#1`), store(`b#1`)]
  await release(0, true)
  await release(1)
  await Promise.all(saves)
  expect(saved).toEqual([[`b#1@1`]])
  expect(lines).toEqual([`dispatcher: pull steps not saved: unexpected error`])
})

Deno.test(`a late connection runs no query and lets the next pass save after five seconds`, async () => {
  using time = new FakeTime()
  let saves = 0
  const connection = Promise.withResolvers<void>()
  let queries = 0
  const sql = database(async (write) => {
    if (++saves !== 1) return
    await connection.promise
    await write(() => queries++)
  })
  const store = () => storePullSteps(sql, [], () => ROOM_NOW, () => {})
  void store()
  // Waits behind the stalled save, and runs once that one timed out.
  void store()
  expect(saves).toBe(1)
  await time.tickAsync(5001)
  await time.tickAsync(0)
  expect(saves).toBe(2)
  connection.resolve()
  await time.tickAsync(0)
  expect(queries).toBe(0)
})

const broken = (): never => {
  throw new Error(`private`)
}

Deno.test(`a broken clock and logger cannot throw out of recording`, async () => {
  const recorded = recordPulls([candidate()], {
    github: { mergeSnapshots: () => Promise.resolve(new Map([[PR, null]])) },
    now: broken,
    log: broken,
  } as unknown as MergeDeps)
  await recorded.ports.github.mergeSnapshots([PR])
  await storePullSteps(database(broken), recorded.rows(), broken, broken)
})

Deno.test(`a broken logger cannot reject a failed save or the one that waits`, async () => {
  const sql = database(broken)
  const store = () => storePullSteps(sql, [], () => ROOM_NOW, broken)
  await Promise.all([store(), store()])
})

Deno.test(`recording preserves the original batch of pipelines to restart`, async () => {
  const { rows, ports } = await pass(candidate(), (gh, ci) => {
    gh.mergeViews.set(PR, view({ statusCheckRollup: [red(CI, 41)] }))
    ci.pipelines.set(`3/41`, pipelineOf([[`test`, `failure`, 7]]))
    ci.logs.set(`3/41/7`, [`ECONNRESET`])
  })
  expect(only(rows).did?.step).toBe(Step.RestartChecks)
  expect(await ports.redHeads.restarts(PR, HEAD)).toEqual({ "3/41": `sent` })
})

Deno.test(`the recorder notes the lead run, the acts and the room it was asked about`, async () => {
  const pr = candidate()
  const heads = fakeRedHeads()
  const lines: string[] = []
  const recorded = recordPulls([pr], {
    redHeads: {
      ...heads,
      claim: () => Promise.resolve(false),
      lead: () => Promise.resolve(LeadState.Ended),
      has: () => Promise.resolve(true),
    },
    room: { ...roomOf(), why: () => Promise.resolve(`full`) },
    now: () => ROOM_NOW,
    log: (line: string) => lines.push(line),
  } as unknown as MergeDeps)
  const { redHeads, room, log } = recorded.ports
  await redHeads.claim(PR, HEAD, RedAct.Retaken, pr.item)
  await redHeads.lead(PR, HEAD, pr.item)
  await redHeads.has(PR, HEAD, RedAct.Restarted)
  await redHeads.has(PR, `c`.repeat(40), RedAct.BaseTried)
  await room.why(pr.item)
  log(`merge-green: ${PR} a line with no known step`)
  log(`merge-green: ${PR} held: no room for a lead run: full`)
  log(`merge-green: ${PR} held: it is a draft`)
  log(`merge-green: acme/other#1 held: it is a draft`)
  const row = only(recorded.rows())
  expect(row.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Room })
  expect(row.facts).toMatchObject({
    read: Read.None,
    lead: LeadState.Ended,
    acts: [RedAct.Restarted, RedAct.Retaken],
    room: false,
  })
  expect(lines).toHaveLength(4)
})

Deno.test(`a line logged after the rows were taken is passed on, not recorded`, () => {
  const lines: string[] = []
  const recorded = recordPulls(
    [candidate()],
    { log: (line: string) => lines.push(line) } as unknown as MergeDeps,
  )
  expect(recorded.rows()).toEqual([])
  recorded.ports.log(`merge-green: ${PR} merged at ${HEAD}`)
  expect(recorded.rows()).toEqual([])
  expect(lines).toHaveLength(1)
})

Deno.test(`#2580 the steps page ignores retired browser failures`, async () => {
  const pr = candidate({
    pr: `spy4x/issuemill#5`,
    checks: { ...NO_RULE, required: [CI], merging: true },
  })
  const { rows } = await pass(pr, (gh) => {
    gh.mainCommits.set(`spy4x/issuemill`, main(`SUCCESS`))
    gh.mergeViews.set(
      pr.pr,
      view({
        statusCheckRollup: [{ context: CI, state: `SUCCESS` }, red(`${CI}-browser`, 40)],
      }),
    )
  })
  expect(only(rows).facts.checks).toBe(Checks.Green)
})

Deno.test(`#3271 a pull request that awaits its approval check is the owner's to move`, async () => {
  const checks = { ...NO_RULE, merging: true, approvals: [`change-approval`] }
  const { rows } = await pass(candidate({ checks }), (gh) => {
    gh.mergeViews.set(
      PR,
      view({
        statusCheckRollup: [{ name: CI, conclusion: `SUCCESS` }, {
          name: `change-approval`,
          conclusion: `FAILURE`,
        }],
      }),
    )
  })
  const row = only(rows)
  expect(row.facts.checks).toBe(Checks.Approval)
  expect(row.next).toEqual({ step: Step.AskOwner, waitFor: null })
  expect(row.did).toEqual(row.next)
})

const pendingFor = (minutes = 121) => {
  const heads = fakeRedHeads()
  heads.rows.set(`${PR}@${HEAD}:${RedAct.Pending}`, {
    count: 1,
    since: new Date(ROOM_NOW.getTime() - minutes * 60_000),
  })
  return heads
}

const staleCheck = (workflow = `ci`, pid = 2) => ({
  context: `ci/woodpecker/pr/${workflow}`,
  state: `PENDING`,
  targetUrl: `${pipelineUrl(40)}/${pid}`,
})

const stalePipeline = (status: string, workflows: [string, string][] = [[`ci`, status]]) => ({
  commit: HEAD,
  status,
  workflows: workflows.map(([name, state]) => ({ name, state })),
})

/** One 121-minute sweep with fresh fakes for both plain and recorded runs. */
async function pass121m(
  pr: MergeCandidate,
  setup: (gh: FakeGh, ci: ReturnType<typeof fakeCi>) => void,
) {
  const once = async (record: boolean) => {
    const gh = fakeGh()
    gh.mainCommits.set(REPO, main(`SUCCESS`))
    gh.closingPulls.set(REPO, [])
    const ci = fakeCi()
    setup(gh, ci)
    const log: string[] = []
    const ports: MergeDeps = {
      manualOnly: () => Promise.resolve(false),
      github: ghCli((...args) => gh.exec(...args)),
      oldEngineState: () => Promise.resolve(`inactive\n`),
      deployRefusal: () => Promise.resolve(null),
      ci,
      redHeads: pendingFor(121),
      room: roomOf(),
      startLead: fakeLeads().startLead,
      mergeMain: () => Promise.resolve({ kind: MainMerged.Pushed, head: HEAD, lock: false }),
      checkouts: null,
      now: () => ROOM_NOW,
      wait: () => Promise.resolve(),
      log: (line) => log.push(line),
    }
    const recorded = recordPulls([pr], ports)
    await mergeGreen([pr], record ? recorded.ports : ports)
    return { log, calls: gh.calls, reads: ci.reads, rows: recorded.rows() }
  }
  const [plain, recorded] = [await once(false), await once(true)]
  expect(recorded.log).toEqual(plain.log)
  expect(recorded.calls).toEqual(plain.calls)
  expect(recorded.reads).toEqual(plain.reads)
  expect(plain.rows).toEqual([])
  return recorded
}

for (const status of [`success`, `failure`]) {
  Deno.test(`#82 a 121-minute stale status reposted as ${status} agrees to wait`, async () => {
    const { rows } = await pass121m(candidate(), (gh, ci) => {
      gh.mergeViews.set(PR, view({ statusCheckRollup: [staleCheck()] }))
      ci.pipelines.set(`3/40`, stalePipeline(status))
    })
    const row = only(rows)
    expect(row.facts.overdue).toBe(true)
    expect(row.facts.reposted).toBe(true)
    expect(row.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Checks })
    expect(row.next).toEqual({ step: Step.Wait, waitFor: WaitFor.Checks })
  })
}

Deno.test(`#82 a 121-minute stale status whose post is refused agrees to repair`, async () => {
  const { rows } = await pass121m(candidate(), (gh, ci) => {
    gh.mergeViews.set(PR, view({ statusCheckRollup: [staleCheck()] }))
    ci.pipelines.set(`3/40`, stalePipeline(`success`))
    gh.refused.add(`status ${REPO}`)
  })
  const row = only(rows)
  expect(row.facts.overdue).toBe(true)
  expect(row.facts.reposted).toBeUndefined()
  expect(row.did).toEqual({ step: Step.Repair, waitFor: null })
  expect(row.next).toEqual({ step: Step.Repair, waitFor: null })
})

Deno.test(`#82 a 121-minute pass that reposts one of two pending checks agrees to wait`, async () => {
  const other = { name: `external/check`, status: `IN_PROGRESS`, conclusion: null }
  const { rows } = await pass121m(candidate(), (gh, ci) => {
    gh.mergeViews.set(PR, view({ statusCheckRollup: [staleCheck(), other] }))
    ci.pipelines.set(`3/40`, stalePipeline(`success`))
  })
  const row = only(rows)
  expect(row.facts.overdue).toBe(true)
  expect(row.facts.reposted).toBe(true)
  expect(row.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Checks })
  expect(row.next).toEqual({ step: Step.Wait, waitFor: WaitFor.Checks })
})

Deno.test(`#82 after a repost the next pass drops reposted and keeps checking required checks`, async () => {
  const browser = `${CI}-browser`
  const pr = candidate({ checks: { ...NO_RULE, required: [CI, browser], merging: true } })
  const gh = fakeGh()
  gh.mainCommits.set(REPO, main(`SUCCESS`))
  gh.closingPulls.set(REPO, [])
  gh.mergeViews.set(PR, view({ statusCheckRollup: [staleCheck()] }))
  const ci = fakeCi()
  ci.pipelines.set(`3/40`, stalePipeline(`success`))
  const redHeads = pendingFor(30)
  const base: MergeDeps = {
    manualOnly: () => Promise.resolve(false),
    github: ghCli((...args) => gh.exec(...args)),
    oldEngineState: () => Promise.resolve(`inactive\n`),
    deployRefusal: () => Promise.resolve(null),
    ci,
    redHeads,
    room: roomOf(),
    startLead: fakeLeads().startLead,
    mergeMain: () => Promise.resolve({ kind: MainMerged.Pushed, head: HEAD, lock: false }),
    checkouts: null,
    now: () => ROOM_NOW,
    wait: () => Promise.resolve(),
    log: () => {},
  }
  const first = recordPulls([pr], base)
  await mergeGreen([pr], first.ports)
  const row1 = only(first.rows())
  expect(row1.facts.reposted).toBe(true)
  expect(row1.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Checks })
  expect(row1.next).toEqual({ step: Step.Wait, waitFor: WaitFor.Checks })

  const secondLog: string[] = []
  const second = recordPulls([pr], { ...base, log: (line) => secondLog.push(line) })
  await mergeGreen([pr], second.ports)
  const row2 = only(second.rows())
  expect(row2.facts.reposted).toBeUndefined()
  expect(secondLog[0]).toContain(`${browser} not green`)
  expect(row2.next.step).not.toBe(Step.Merge)
})

Deno.test(`#82 after a repost the next pass holds a head that moved after the gate`, async () => {
  const other = `b`.repeat(40)
  const pr = candidate()
  const gh = fakeGh()
  gh.mainCommits.set(REPO, main(`SUCCESS`))
  gh.closingPulls.set(REPO, [])
  gh.mergeViews.set(PR, view({ statusCheckRollup: [staleCheck()] }))
  const ci = fakeCi()
  ci.pipelines.set(`3/40`, stalePipeline(`success`))
  const redHeads = pendingFor(30)
  const base: MergeDeps = {
    manualOnly: () => Promise.resolve(false),
    github: ghCli((...args) => gh.exec(...args)),
    oldEngineState: () => Promise.resolve(`inactive\n`),
    deployRefusal: () => Promise.resolve(null),
    ci,
    redHeads,
    room: roomOf(),
    startLead: fakeLeads().startLead,
    mergeMain: () => Promise.resolve({ kind: MainMerged.Pushed, head: HEAD, lock: false }),
    checkouts: null,
    now: () => ROOM_NOW,
    wait: () => Promise.resolve(),
    log: () => {},
  }
  const first = recordPulls([pr], base)
  await mergeGreen([pr], first.ports)
  expect(only(first.rows()).facts.reposted).toBe(true)

  gh.mergeViews.set(
    PR,
    view({
      headRefOid: other,
      comments: [{
        author: { login: `acme` },
        body: `<!-- agent -->\n<!-- gate-passed ${other} -->`,
        createdAt: `2026-12-01T00:00:00Z`,
      }],
      statusCheckRollup: [{ name: CI, conclusion: `SUCCESS` }],
    }),
  )
  const second = recordPulls([pr], base)
  await mergeGreen([pr], second.ports)
  const row2 = only(second.rows())
  expect(row2.facts.reposted).toBeUndefined()
  expect(row2.did).toEqual({ step: Step.Wait, waitFor: WaitFor.Gate })
  expect(row2.next).toEqual({ step: Step.Wait, waitFor: WaitFor.Gate })
})
