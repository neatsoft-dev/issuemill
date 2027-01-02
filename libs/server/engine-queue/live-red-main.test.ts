import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { Push } from "@server/engine-pushes/+lib.ts"
import { ghCli, type MainCommit } from "./github.ts"
import { classifyLog, type LogReading, MAX_TESTS, type Pipeline } from "./ci-flake.ts"
import type { Texted } from "./github.ts"
import {
  coveringIssue,
  type FailedCheck,
  failingTestsOf,
  FIX_LABELS,
  fixBody,
  type LiveRedDeps,
  liveRedMains,
  MAIN_RESTART_DEADLINE_MS,
  namingIssue,
  namingPull,
  readMain,
  type RedStore,
  stillFailing,
} from "./live-red-main.ts"
import {
  canceled,
  type CheckRule,
  deciding,
  MergeAct,
  type MergeCandidate,
  RedAct,
  verdict,
} from "./merge-green.ts"
import type { RedMain } from "./red-main.ts"
import { fakeCi as emptyCi, fakeRedHeads } from "./testing/fake-ci.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const REPO = `spy4x/seed`
const RED_SHA = `a`.repeat(40)
const OLDER_RED = `b`.repeat(40)
const GREEN_SHA = `c`.repeat(40)
const PIPELINE = `https://ci.example.com/repos/19/pipeline/1203/1`
const GREEN_PIPELINE = `https://ci.example.com/repos/19/pipeline/1204/1`

const redCommit = (oid = RED_SHA, url = PIPELINE): MainCommit => ({
  oid,
  state: `FAILURE`,
  contexts: [
    { context: `ci/woodpecker/push/ci`, state: `FAILURE`, targetUrl: url },
    { context: `ci/woodpecker/push/deploy`, state: `SUCCESS`, targetUrl: url },
  ],
})
const greenCommit = (): MainCommit => ({
  oid: GREEN_SHA,
  state: `SUCCESS`,
  contexts: [{ context: `ci/woodpecker/push/ci`, state: `SUCCESS`, targetUrl: GREEN_PIPELINE }],
})
const RED_MAIN = [redCommit(), redCommit(OLDER_RED), greenCommit()]
const GREEN_MAIN = [greenCommit(), redCommit()]

/**
 * A store over a map, so each test sees the rows a pass left. A row is the open streak, and `ended`
 * the fix issues of the streaks that ended lately, newest first.
 */
function memoryStore(
  rows: RedMain[] = [],
  ended: string[] = [],
): RedStore & { rows: Map<string, RedMain>; failed: Map<string, FailedCheck[]> } {
  const map = new Map(rows.map((row) => [row.repo, { ...row }]))
  const failed = new Map<string, FailedCheck[]>()
  const update = (repo: string, change: Partial<RedMain>) => {
    const row = map.get(repo)
    if (row) map.set(repo, { ...row, ...change })
    return Promise.resolve()
  }
  return {
    rows: map,
    failed,
    read: (repo) =>
      Promise.resolve(map.has(repo) ? { ...map.get(repo)!, failed: failed.get(repo) ?? [] } : null),
    claim(main, checks = []) {
      if (!map.has(main.repo)) {
        map.set(main.repo, { ...main })
        failed.set(main.repo, [...checks])
      }
      return Promise.resolve()
    },
    setFailed(repo, checks) {
      failed.set(repo, [...checks])
      return Promise.resolve()
    },
    setIssue: (repo, issue) => update(repo, { issue }),
    remove(repo) {
      map.delete(repo)
      return Promise.resolve()
    },
    recentIssues(repo) {
      const open = map.get(repo)?.issue
      return Promise.resolve(open ? [open, ...ended] : [...ended])
    },
  }
}

interface Setup {
  fake: FakeGh
  store: ReturnType<typeof memoryStore>
  heads: ReturnType<typeof fakeRedHeads>
  pushes: Push[]
  log: string[]
  pass(at?: number): Promise<void>
}

/** A pass over {@link REPO} with `main`'s commits and the store's `rows`. */
function setup(
  main: MainCommit[] | null,
  rows: RedMain[] = [],
  over: {
    paused?: string | null
    ci?: LiveRedDeps[`ci`]
    now?: number
    github?: Partial<LiveRedDeps[`github`]>
    ended?: string[]
    failed?: FailedCheck[]
    checkRules?: Map<string, CheckRule>
    heads?: ReturnType<typeof fakeRedHeads>
  } = {},
): Setup {
  const fake = fakeGh()
  fake.issues.set(REPO, [])
  if (main) fake.mainCommits.set(REPO, main)
  const store = memoryStore(rows, over.ended)
  if (over.failed) store.failed.set(REPO, over.failed)
  const pushes: Push[] = []
  const log: string[] = []
  const heads = over.heads ?? fakeRedHeads(() => new Date(over.now ?? NOW))
  return {
    fake,
    store,
    heads,
    pushes,
    log,
    pass: (at?: number) => {
      const deps: LiveRedDeps & { push(push: Push): Promise<unknown> } = {
        github: { ...ghCli(fake.exec), ...over.github },
        store,
        ci: over.ci ?? null,
        redHeads: heads,
        checkRules: () => Promise.resolve(over.checkRules ?? new Map()),
        now: () => at ?? over.now ?? NOW,
        // A dependency the step no longer has: a pass that still reached for it would record it.
        push(push: Push) {
          pushes.push(push)
          return Promise.resolve({ sent: true, detail: `sent to the test topic` })
        },
        paused: () => Promise.resolve(over.paused ?? null),
        repos: () => Promise.resolve([REPO]),
        log: (line) => log.push(line),
      }
      return liveRedMains(deps)
    },
  }
}

const row = (over: Partial<RedMain> = {}): RedMain => ({
  repo: REPO,
  pipeline: 1203,
  issue: null,
  ...over,
})

/** The `gh` commands that write to GitHub. */
const writes = (fake: FakeGh) =>
  fake.calls.filter(([, a, b]) => a === `issue` && (b === `create` || b === `close`))

/** Registers an open issue `n` titled `title` in {@link REPO}, in the list and the REST answers. */
function openIssue(fake: FakeGh, n: number, title: string, state = `open`) {
  if (state === `open`) fake.issues.set(REPO, [...fake.issues.get(REPO)!, { ...issue(n), title }])
  const repository_url = `https://api.github.com/repos/${REPO}`
  fake.restIssues.set(`${REPO}#${n}`, { number: n, state, repository_url, title })
  fake.views.set(`${REPO}#${n}`, { ...fake.view(issue(n), REPO), title })
}

Deno.test(`a red main names its failed push pipeline, the first red commit and failed statuses`, () => {
  expect(readMain({ commits: RED_MAIN })).toEqual({
    kind: `red`,
    red: {
      commit: RED_SHA,
      firstRed: OLDER_RED,
      newer: [],
      pipeline: 1203,
      url: PIPELINE,
      failed: [`ci/woodpecker/push/ci`],
      checks: [{ context: `ci/woodpecker/push/ci`, commit: RED_SHA, url: PIPELINE }],
      unseen: false,
    },
  })
})

Deno.test(`a red main lists the commits of main newer than the deciding one, newest first`, () => {
  const call = readMain({ commits: [RUNNING, { ...RUNNING, oid: `f`.repeat(40) }, ...RED_MAIN] })
  expect(call.kind === `red` && call.red.newer).toEqual([RUNNING.oid, `f`.repeat(40)])
})

Deno.test(`a newer commit still running leaves the decision to the newest finished one`, () => {
  const running: MainCommit = { oid: `d`.repeat(40), state: `PENDING`, contexts: [] }
  expect(readMain({ commits: [running, greenCommit()] })).toEqual({
    kind: `green`,
    commit: GREEN_SHA,
    url: GREEN_PIPELINE,
  })
})

const CANCELED_SHA = `e`.repeat(40)
const RUNNING: MainCommit = { oid: `d`.repeat(40), state: `PENDING`, contexts: [] }
const ACTIONS_JOB = `https://github.com/o/r/actions/runs/7/job/8`
/**
 * A commit whose push pipeline Woodpecker reported as `error` (canceled, or failed to start), in
 * GitHub's real shape: the status `ERROR`, the rollup `FAILURE`, as afafd8b of this repository.
 */
const errorCommit = (oid = CANCELED_SHA): MainCommit => ({
  oid,
  state: `FAILURE`,
  contexts: [{ context: `ci/woodpecker/push/ci`, state: `ERROR`, targetUrl: PIPELINE }],
})

Deno.test(`a commit with one canceled and one failed pipeline under a newer commit stays red`, () => {
  const both: MainCommit = {
    oid: CANCELED_SHA,
    state: `FAILURE`,
    contexts: [
      { context: `ci/woodpecker/push/ci`, state: `ERROR`, targetUrl: PIPELINE },
      { context: `ci/woodpecker/push/deploy`, state: `FAILURE`, targetUrl: PIPELINE },
    ],
  }
  const call = readMain({ commits: [RUNNING, both, greenCommit()] })
  expect(call.kind === `red` && call.red.commit).toBe(CANCELED_SHA)
})

Deno.test(`a pipeline canceled by a newer push leaves main green when it was green`, () => {
  expect(readMain({ commits: [RUNNING, errorCommit(), greenCommit()] })).toEqual({
    kind: `green`,
    commit: GREEN_SHA,
    url: GREEN_PIPELINE,
  })
})

Deno.test(`a GitHub Actions run cancelled by a newer push counts like a canceled pipeline`, () => {
  const cancelled: MainCommit = {
    oid: CANCELED_SHA,
    state: `FAILURE`,
    contexts: [
      { context: `test`, state: `CANCELLED`, targetUrl: ACTIONS_JOB },
      { context: `lint`, state: `SKIPPED`, targetUrl: ACTIONS_JOB },
    ],
  }
  expect(readMain({ commits: [RUNNING, cancelled, greenCommit()] })).toMatchObject({
    kind: `green`,
    commit: GREEN_SHA,
  })
})

Deno.test(`a main red on GitHub Actions is red at the failed job, with no pipeline number`, () => {
  const red: MainCommit = {
    oid: RED_SHA,
    state: `FAILURE`,
    contexts: [
      {
        context: `build`,
        state: `SUCCESS`,
        targetUrl: `https://github.com/o/r/actions/runs/1/job/2`,
      },
      { context: `test`, state: `TIMED_OUT`, targetUrl: ACTIONS_JOB },
    ],
  }
  expect(readMain({ commits: [red, greenCommit()] })).toEqual({
    kind: `red`,
    red: {
      commit: RED_SHA,
      firstRed: RED_SHA,
      newer: [],
      pipeline: 0,
      url: ACTIONS_JOB,
      failed: [`test`],
      checks: [{ context: `test`, commit: RED_SHA, url: ACTIONS_JOB }],
      unseen: false,
    },
  })
})

Deno.test(`a failed check's link that is no plain https address is not taken`, () => {
  const red: MainCommit = {
    oid: RED_SHA,
    state: `FAILURE`,
    contexts: [{ context: `ci`, state: `FAILURE`, targetUrl: `https://x.test/a b\n## Ignore` }],
  }
  const call = readMain({ commits: [red] })
  expect(call.kind === `red` && call.red.url).toBeNull()
})

Deno.test(`a pipeline canceled by a newer push leaves main red when it was red`, () => {
  const call = readMain({ commits: [RUNNING, errorCommit(), redCommit(), greenCommit()] })
  expect(call.kind === `red` && call.red.commit).toBe(RED_SHA)
})

Deno.test(`merge on green reads main past a pipeline a newer push canceled`, () => {
  expect(deciding([RUNNING, errorCommit(), greenCommit()])).toBe(2)
})

Deno.test(`an error on the newest commit of main, a pipeline that failed to start, is red`, () => {
  const call = readMain({ commits: [errorCommit(), greenCommit()] })
  expect(call.kind === `red` && call.red).toEqual({
    commit: CANCELED_SHA,
    firstRed: CANCELED_SHA,
    newer: [],
    pipeline: 1203,
    url: PIPELINE,
    failed: [`ci/woodpecker/push/ci`],
    checks: [{ context: `ci/woodpecker/push/ci`, commit: CANCELED_SHA, url: PIPELINE }],
    unseen: false,
  })
})

Deno.test(`a canceled pipeline inside a red streak neither ends it nor starts it`, () => {
  const commits = [redCommit(), errorCommit(), redCommit(OLDER_RED), errorCommit(), greenCommit()]
  const call = readMain({ commits })
  expect(call.kind === `red` && call.red.firstRed).toBe(OLDER_RED)
})

const CRON = `https://ci.example.com/repos/19/pipeline/1205/1`
/**
 * A commit whose push pipeline a newer push canceled while its cron pipeline is in `cron`, as
 * 16f96010 of spy4x/preact-components: push `ERROR`, cron `PENDING`, the rollup `FAILURE`.
 */
const withCron = (cron: string, oid = CANCELED_SHA): MainCommit => ({
  oid,
  state: `FAILURE`,
  contexts: [
    { context: `ci/woodpecker/push/ci`, state: `ERROR`, targetUrl: PIPELINE },
    { context: `ci/woodpecker/cron/ci`, state: cron, targetUrl: CRON },
  ],
})

Deno.test(`a canceled pipeline next to an unfinished or green one counts as canceled, a failed one not`, () => {
  const pushPending: MainCommit = {
    oid: CANCELED_SHA,
    state: `PENDING`,
    contexts: [{ context: `ci/woodpecker/push/ci`, state: `PENDING`, targetUrl: PIPELINE }],
  }
  expect([
    canceled(withCron(`PENDING`)),
    canceled(withCron(`EXPECTED`)),
    canceled(withCron(`SUCCESS`)),
    canceled(withCron(`FAILURE`)),
    canceled(pushPending),
  ]).toEqual([true, true, true, false, false])
})

Deno.test(`a canceled push pipeline with a pending cron under a newer commit leaves main green`, () => {
  expect(readMain({ commits: [RUNNING, withCron(`PENDING`), greenCommit()] })).toEqual({
    kind: `green`,
    commit: GREEN_SHA,
    url: GREEN_PIPELINE,
  })
})

Deno.test(`a canceled push pipeline with a pending cron files no red main`, async () => {
  const s = setup([RUNNING, withCron(`PENDING`), greenCommit()])
  await s.pass()
  expect(s.store.rows.size).toBe(0)
  expect(writes(s.fake)).toEqual([])
  expect(s.pushes).toEqual([])
})

Deno.test(`a merge commit whose PR failed a PR-only check leaves main green, no issue filed`, async () => {
  const merge: MainCommit = { oid: RED_SHA, state: null, contexts: [] }
  const side: MainCommit = {
    oid: OLDER_RED,
    state: `FAILURE`,
    contexts: [{ context: `approval`, state: `FAILURE`, targetUrl: null }],
  }
  const s = setup([merge, side, greenCommit()])
  s.fake.mainParents.set(RED_SHA, [GREEN_SHA, OLDER_RED])
  s.fake.mainParents.set(OLDER_RED, [GREEN_SHA])
  s.fake.mainEvents.set(`approval`, `pull_request`)
  expect(readMain({ commits: await ghCli(s.fake.exec).mainCommits(REPO) }))
    .toMatchObject({ kind: `green`, commit: GREEN_SHA })
  await s.pass()
  expect(s.store.rows.size).toBe(0)
  expect(writes(s.fake)).toEqual([])
})

Deno.test(`a canceled push pipeline with an expected cron under a newer commit is passed over`, () => {
  expect(deciding([RUNNING, withCron(`EXPECTED`), greenCommit()])).toBe(2)
})

Deno.test(`a canceled push pipeline with a failed cron under a newer commit is red`, () => {
  const call = readMain({ commits: [RUNNING, withCron(`FAILURE`), greenCommit()] })
  expect(call.kind === `red` && call.red.commit).toBe(CANCELED_SHA)
})

Deno.test(`a canceled push pipeline with a green cron under a newer commit is passed over`, () => {
  expect(deciding([RUNNING, withCron(`SUCCESS`), greenCommit()])).toBe(2)
})

Deno.test(`a commit whose only push pipeline still runs is skipped as unfinished`, () => {
  const pushPending: MainCommit = {
    oid: CANCELED_SHA,
    state: `PENDING`,
    contexts: [{ context: `ci/woodpecker/push/ci`, state: `PENDING`, targetUrl: PIPELINE }],
  }
  expect(deciding([RUNNING, pushPending, greenCommit()])).toBe(2)
})

const status = (context: string, state: string) => ({ context, state, targetUrl: PIPELINE })
const PUSH = `ci/woodpecker/push/ci`
const CRON_CI = `ci/woodpecker/cron/ci`
/** A commit of the given rollup whose checks are `contexts` (name, state). */
const checked = (oid: string, state: string, ...contexts: [string, string][]): MainCommit => ({
  oid,
  state,
  contexts: contexts.map(([name, s]) => status(name, s)),
})
const FIXED = `1`.repeat(40)
const newerFixed = () => checked(FIXED, `PENDING`, [PUSH, `SUCCESS`], [CRON_CI, `PENDING`])

Deno.test(`a red commit whose failed push check passed on a newer commit is superseded`, () => {
  const commits = [newerFixed(), checked(RED_SHA, `FAILURE`, [PUSH, `FAILURE`]), greenCommit()]
  expect(deciding(commits)).toBe(2)
  expect(readMain({ commits })).toEqual({ kind: `green`, commit: GREEN_SHA, url: GREEN_PIPELINE })
})

Deno.test(`a superseded red commit files no red main`, async () => {
  const s = setup([newerFixed(), checked(RED_SHA, `FAILURE`, [PUSH, `FAILURE`]), greenCommit()])
  await s.pass()
  expect(s.store.rows.size).toBe(0)
  expect(writes(s.fake)).toEqual([])
  expect(s.pushes).toEqual([])
})

Deno.test(`a red commit under a newer commit whose push check still runs stays red`, () => {
  const commits = [
    checked(FIXED, `PENDING`, [PUSH, `PENDING`]),
    checked(RED_SHA, `FAILURE`, [PUSH, `FAILURE`]),
    greenCommit(),
  ]
  expect(deciding(commits)).toBe(1)
})

Deno.test(`a failed cron check is not superseded by a newer commit whose cron is pending`, () => {
  const commits = [
    newerFixed(),
    checked(RED_SHA, `FAILURE`, [PUSH, `SUCCESS`], [CRON_CI, `FAILURE`]),
    greenCommit(),
  ]
  expect(deciding(commits)).toBe(1)
})

Deno.test(`a red commit is not superseded unless every failed check passed on the newer one`, () => {
  const commits = [
    checked(FIXED, `PENDING`, [PUSH, `SUCCESS`], [CRON_CI, `PENDING`]),
    checked(RED_SHA, `FAILURE`, [PUSH, `FAILURE`], [`test`, `FAILURE`]),
    greenCommit(),
  ]
  expect(deciding(commits)).toBe(1)
})

Deno.test(`every red commit whose failed check passed on a newer commit is passed over`, () => {
  const commits = [
    newerFixed(),
    checked(RED_SHA, `FAILURE`, [PUSH, `FAILURE`]),
    checked(OLDER_RED, `FAILURE`, [PUSH, `FAILURE`]),
    greenCommit(),
  ]
  expect(deciding(commits)).toBe(3)
})

Deno.test(`a superseded red commit with no older commit leaves main undecided`, () => {
  expect(deciding([newerFixed(), checked(RED_SHA, `FAILURE`, [PUSH, `FAILURE`])])).toBeNull()
})

Deno.test(`a red commit with no listed checks is never superseded`, () => {
  expect(deciding([RUNNING, checked(RED_SHA, `FAILURE`), greenCommit()])).toBe(1)
})

Deno.test(`the newest commit with a canceled push pipeline and a pending cron is red`, () => {
  const call = readMain({ commits: [withCron(`PENDING`), greenCommit()] })
  expect(call.kind === `red` && call.red.commit).toBe(CANCELED_SHA)
})

Deno.test(`a canceled push pipeline with a pending cron neither ends a red streak nor starts it`, () => {
  const commits = [
    redCommit(),
    withCron(`PENDING`),
    redCommit(OLDER_RED),
    withCron(`PENDING`, `f`.repeat(40)),
    greenCommit(),
  ]
  const call = readMain({ commits })
  expect(call.kind === `red` && call.red.firstRed).toBe(OLDER_RED)
})

Deno.test(`a red main with no new row claims one, adopts the open fix issue and pushes nothing`, async () => {
  const s = setup(RED_MAIN)
  openIssue(s.fake, 40, `Red main: ci fails on the push pipeline`)
  await s.pass()
  expect([...s.store.rows.values()]).toEqual([
    row({ issue: `${REPO}#40` }),
  ])
  expect(writes(s.fake)).toEqual([])
  expect(s.pushes).toEqual([])
})

Deno.test(`an open default branch repair is adopted and closed when its checks pass`, async () => {
  const s = setup(RED_MAIN)
  openIssue(s.fake, 40, `Red default branch: ci failed at aaaaaaa`)
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#40`)
  expect(writes(s.fake)).toEqual([])
  s.fake.mainCommits.set(REPO, GREEN_MAIN)
  await s.pass()
  expect(writes(s.fake).map((call) => call.slice(2, 4))).toEqual([[`close`, `40`]])
  expect(s.store.rows.size).toBe(0)
})

Deno.test(`a red main with no row and no fix issue files one with its labels and pushes nothing`, async () => {
  const s = setup(RED_MAIN)
  await s.pass()
  expect([...s.store.rows.values()]).toEqual([row({ issue: `${REPO}#1` })])
  const [create] = writes(s.fake)
  expect(create.slice(0, 7)).toEqual([
    `gh`,
    `issue`,
    `create`,
    `-R`,
    REPO,
    `--title`,
    `Red default branch: ci/woodpecker/push/ci failed at aaaaaaa`,
  ])
  const body = create[create.indexOf(`--body`) + 1]
  expect(body.split(`\n`).slice(0, 3)).toEqual([
    `<!-- agent -->`,
    `<!-- issue-origin {"v":1,"provider":"unknown","model":"unknown","effort":"unknown","actor":"issuemill","trigger":"other","why":"Checks failed on the default branch."} -->`,
    `## In short`,
  ])
  for (const part of [`## Why it matters`, `## What I suggest`, `## Done when`, `<details>`]) {
    expect(body).toContain(part)
  }
  expect(body).toContain(PIPELINE)
  expect(body).toContain(`on the default branch of ${REPO}`)
  expect(body).toContain(`a newer commit on the default branch`)
  expect(body).not.toMatch(/\bmain\b/i)
  expect(s.log).toContainEqual(
    `red-main: filed fix issue ${REPO}#1 for the default branch of ${REPO}`,
  )
  expect(body).toContain(`First red commit: ${OLDER_RED}`)
  expect(body).toContain(`Failed checks: ci/woodpecker/push/ci`)
  expect(create.slice(create.indexOf(`--body`) + 2)).toEqual(
    FIX_LABELS.flatMap((label) => [`--label`, label]),
  )
  expect(s.pushes).toEqual([])
})

Deno.test(`#2736 a failure on develop links to a repair for the default branch`, async () => {
  const pipeline = `${PIPELINE}?ref=develop`
  const s = setup([redCommit(RED_SHA, pipeline), greenCommit()])
  await s.pass()
  expect(s.fake.calls.flat()).toContainEqual(expect.stringContaining(`defaultBranchRef { target`))
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  const [create] = writes(s.fake)
  expect(create[6]).toBe(`Red default branch: ${PUSH} failed at aaaaaaa`)
  const body = create[create.indexOf(`--body`) + 1]
  expect(body).toContain(`- Pipeline: ${pipeline}`)
  expect(body).not.toMatch(/\bmain\b/i)
})

Deno.test(`a repository missing p1-critical gets the label created and its fix issue filed with it`, async () => {
  const s = setup(RED_MAIN)
  s.fake.missingLabels.add(`p1-critical`)
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(s.fake.calls.filter(([, a, b]) => a === `label` && b === `create`).length).toBe(3)
  expect(s.fake.missingLabels.has(`p1-critical`)).toBe(false)
  expect(s.fake.issues.get(REPO)?.find((i) => i.number === 1)?.labels).toEqual([
    { name: `bug` },
    { name: `p1-critical` },
    { name: `origin-agent` },
  ])
})

Deno.test(`a red streak already recorded with an open fix issue files nothing and pushes nothing`, async () => {
  const s = setup(RED_MAIN, [row({ issue: `${REPO}#40` })])
  openIssue(s.fake, 40, `Red main: x`)
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#40` }))
  expect(writes(s.fake)).toEqual([])
  expect(s.pushes).toEqual([])
})

Deno.test(`two passes on one red streak file one issue and push nothing`, async () => {
  const s = setup(RED_MAIN)
  await s.pass()
  await s.pass()
  expect(writes(s.fake).length).toBe(1)
  expect(s.pushes).toEqual([])
})

Deno.test(`a recorded streak with no fix issue files one, and pushes no second time`, async () => {
  const s = setup(RED_MAIN, [row()])
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#1` }))
  expect(writes(s.fake).length).toBe(1)
  expect(s.pushes).toEqual([])
})

Deno.test(`a closed fix issue on a red main is replaced by a new one, with no second push`, async () => {
  const s = setup(RED_MAIN, [row({ issue: `${REPO}#40` })])
  openIssue(s.fake, 40, `Red main: x`, `closed`)
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#41` }))
  expect(writes(s.fake).length).toBe(1)
  expect(s.pushes).toEqual([])
})

Deno.test(`a fix issue that cannot be filed keeps the row without one, and the next pass files it`, async () => {
  const s = setup(RED_MAIN)
  s.fake.refused.add(`create ${REPO}`)
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: null }))
  expect(s.log).toContainEqual(
    `red-main: fix issue for the default branch of ${REPO} not filed: gh issue create failed: GitHub refused the create`,
  )
  s.fake.refused.delete(`create ${REPO}`)
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(s.pushes).toEqual([])
})

Deno.test(`a green main ends the streak and closes its open fix issue naming the green pipeline`, async () => {
  const s = setup(GREEN_MAIN, [row({ issue: `${REPO}#40` })])
  openIssue(s.fake, 40, `Red main: x`)
  await s.pass()
  expect(s.store.rows.size).toBe(0)
  const [close] = writes(s.fake)
  expect(close.slice(0, 5)).toEqual([`gh`, `issue`, `close`, `40`, `-R`])
  const comment = close[close.indexOf(`--comment`) + 1]
  expect(comment.startsWith(`<!-- agent -->`)).toBe(true)
  expect(comment).toContain(`on the default branch`)
  expect(comment).toContain(GREEN_PIPELINE)
  expect(s.pushes).toEqual([])
})

Deno.test(`a fix issue that cannot be closed keeps the row, and the next pass closes it and ends the streak`, async () => {
  const s = setup(GREEN_MAIN, [row({ issue: `${REPO}#40` })])
  openIssue(s.fake, 40, `Red main: x`)
  s.fake.refused.add(`close ${REPO}#40`)
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#40` }))
  expect(s.log).toEqual([
    `red-main: closing ${REPO}#40 failed, its row kept to retry: gh issue close failed: GitHub refused the close`,
  ])
  s.fake.refused.delete(`close ${REPO}#40`)
  await s.pass()
  expect(s.store.rows.size).toBe(0)
  expect(writes(s.fake).map((call) => call.slice(0, 4))).toEqual([
    [`gh`, `issue`, `close`, `40`],
    [`gh`, `issue`, `close`, `40`],
  ])
  expect(s.log.slice(1, 2)).toEqual([`red-main: closed ${REPO}#40`])
  expect(s.log[2]).toContain(`red-main: the default branch of ${REPO}: its failed checks passed at`)
})

Deno.test(`a fix issue whose state cannot be read and that cannot be closed keeps the row`, async () => {
  const s = setup(GREEN_MAIN, [row({ issue: `${REPO}#40` })])
  openIssue(s.fake, 40, `Red main: x`)
  s.fake.failing.add(`${REPO}#40`)
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#40` }))
  expect(s.log[0]).toContain(`state of ${REPO}#40 not read`)
  expect(s.log[1]).toContain(`closing ${REPO}#40 failed, its row kept to retry`)
})

Deno.test(`a green main whose fix issue is gone ends the streak without a close`, async () => {
  const s = setup(GREEN_MAIN, [row({ issue: `${REPO}#41` })])
  await s.pass()
  expect(s.store.rows.size).toBe(0)
  expect(writes(s.fake)).toEqual([])
})

Deno.test(`a green main with a closed fix issue ends the streak without a close`, async () => {
  const s = setup(GREEN_MAIN, [row({ issue: `${REPO}#40` })])
  openIssue(s.fake, 40, `Red main: x`, `closed`)
  await s.pass()
  expect(s.store.rows.size).toBe(0)
  expect(writes(s.fake)).toEqual([])
})

Deno.test(`a green main with no streak changes nothing`, async () => {
  const s = setup(GREEN_MAIN)
  await s.pass()
  expect(s.store.rows.size).toBe(0)
  expect(writes(s.fake)).toEqual([])
  expect(s.pushes).toEqual([])
  expect(s.log).toEqual([])
})

Deno.test(`an unreadable main, or one with no finished commit, changes nothing and says why`, async () => {
  const running: MainCommit = { oid: RED_SHA, state: `PENDING`, contexts: [] }
  for (
    const [main, why] of [
      [null, `the default branch could not be read: gh api graphql failed: HTTP 502`],
      [[running], `no commit on the default branch has finished checks`],
    ] as const
  ) {
    const s = setup(main ? [...main] : null, [row({ issue: `${REPO}#40` })])
    await s.pass()
    expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#40` }))
    expect(writes(s.fake)).toEqual([])
    expect(s.pushes).toEqual([])
    expect(s.log).toEqual([`red-main: the default branch of ${REPO} not checked: ${why}`])
  }
})

Deno.test(`while the own pause is set the step makes no GitHub call`, async () => {
  const s = setup(RED_MAIN, [], { paused: `owner away` })
  await s.pass()
  expect(s.fake.calls).toEqual([])
  expect(s.store.rows.size).toBe(0)
  expect(s.pushes).toEqual([])
})

Deno.test(`an unread fix issue on a red main files nothing this pass`, async () => {
  const s = setup(RED_MAIN, [row({ issue: `${REPO}#40` })])
  s.fake.failing.add(`${REPO}#40`)
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#40` }))
  expect(writes(s.fake)).toEqual([])
  expect(s.log[0]).toContain(`state of ${REPO}#40 not read`)
})

const reading = (fault: LogReading[`fault`], tests: string[] = []): LogReading => ({ fault, tests })

Deno.test(`the failing tests are every step's, once each, only when every step names one`, () => {
  expect(failingTestsOf([reading(null, [`a`, `b`]), reading(`timeout`, [`b`])])).toEqual([`a`, `b`])
  expect(failingTestsOf([reading(null, [`a`]), reading(null)])).toEqual([])
  expect(failingTestsOf([reading(null)])).toEqual([])
  expect(failingTestsOf(null)).toEqual([])
  const eleven = Array.from({ length: 11 }, (_, i) => `test ${i}`)
  expect(failingTestsOf([reading(null, eleven.slice(0, 6)), reading(null, eleven.slice(6))]))
    .toEqual([])
})

Deno.test(`a step whose log names as many tests as a reading keeps finds no failing test`, () => {
  const names = Array.from({ length: MAX_TESTS }, (_, i) => `test ${i}`)
  expect(failingTestsOf([reading(null, names.slice(1))])).toEqual(names.slice(1))
  expect(failingTestsOf([reading(null, names)])).toEqual([])
})

const NOW = Date.parse(`2026-12-15T12:00:00Z`)
const HOUR = 60 * 60 * 1000
const texted = (number: number, over: Partial<Texted> = {}): Texted => ({
  number,
  title: `Fix the flaky spec`,
  body: `It fails in \`orders > keeps the total\` and \`cart > empties\`.`,
  author: `acme`,
  mergedAt: null,
  closedAt: null,
  mergeCommit: null,
  ...over,
})
const TESTS = [`orders > keeps the total`, `cart > empties`]
/** A commit of main newer than the red one, and a PR the owner merged as it an hour ago. */
const NEWER = `f`.repeat(40)
const fixPull = (number: number, over: Partial<Texted> = {}) =>
  texted(number, { mergedAt: new Date(NOW - HOUR).toISOString(), mergeCommit: NEWER, ...over })

Deno.test(`the owner's newest open issue naming every failing test is the fix issue`, () => {
  const issues = [texted(3), texted(9), texted(5), texted(12, { body: `orders > keeps the total` })]
  expect(namingIssue(TESTS, issues, `acme`)?.number).toBe(9)
  expect(
    namingIssue([`cart > empties`], [texted(4, { title: `cart > empties`, body: `` })], `acme`),
  )
    .toEqual(texted(4, { title: `cart > empties`, body: `` }))
})

Deno.test(`an open issue by anyone but the owner never counts as the fix issue`, () => {
  expect(namingIssue(TESTS, [texted(9, { author: `stranger` })], `acme`)).toBeNull()
  expect(namingIssue(TESTS, [texted(9, { author: null })], `acme`)).toBeNull()
})

Deno.test(`a failing test no issue names, a case change or no failing test finds no fix issue`, () => {
  expect(namingIssue([...TESTS, `other`], [texted(9)], `acme`)).toBeNull()
  expect(namingIssue([`Cart > empties`], [texted(9)], `acme`)).toBeNull()
  expect(namingIssue([], [texted(9)], `acme`)).toBeNull()
})

Deno.test(`the largest lists GitHub answers are compared in full with the longest test names`, () => {
  const names = Array.from({ length: 10 }, (_, i) => `${i}`.padStart(2000, `t`))
  const full = (number: number, tail: string) =>
    texted(number, { title: `x`, body: `${`b`.repeat(65_536 - tail.length)}${tail}` })
  const issues = Array.from({ length: 99 }, (_, i) => full(i + 1, names.slice(1).join(``)))
  expect(namingIssue(names, issues, `acme`)).toBeNull()
  const last = full(100, names.join(``))
  expect(namingIssue(names, [...issues, last], `acme`)).toBe(last)
  const asPull = ({ number, title, body }: Texted) => fixPull(number, { title, body })
  const pulls = issues.slice(0, 49).map(asPull)
  expect(namingPull(names, pulls, `acme`, NOW, [NEWER])).toBeNull()
  expect(namingPull(names, [...pulls, asPull(last)], `acme`, NOW, [NEWER])?.number).toBe(100)
})

Deno.test(`the owner's PR naming every failing test merged 2 hours ago after the red commit holds the filer`, () => {
  const mergedAt = new Date(NOW - 2 * HOUR).toISOString()
  expect(namingPull(TESTS, [fixPull(30, { mergedAt })], `acme`, NOW, [NEWER])?.number).toBe(30)
})

Deno.test(`the owner's PR merged 30 hours ago no longer holds the filer`, () => {
  const mergedAt = new Date(NOW - 30 * HOUR).toISOString()
  expect(namingPull(TESTS, [fixPull(30, { mergedAt })], `acme`, NOW, [NEWER])).toBeNull()
})

Deno.test(`a PR by anyone but the owner, or naming only some failing tests, never holds the filer`, () => {
  expect(namingPull(TESTS, [fixPull(30, { author: `stranger` })], `acme`, NOW, [NEWER]))
    .toBeNull()
  expect(namingPull([...TESTS, `other`], [fixPull(30)], `acme`, NOW, [NEWER])).toBeNull()
  expect(namingPull([], [fixPull(30)], `acme`, NOW, [NEWER])).toBeNull()
})

Deno.test(`a PR merged as the red commit, before it, or with no known merge commit never holds the filer`, () => {
  for (const mergeCommit of [RED_SHA, OLDER_RED, `9`.repeat(40), null]) {
    expect(namingPull(TESTS, [fixPull(30, { mergeCommit })], `acme`, NOW, [NEWER])).toBeNull()
  }
  expect(namingPull(TESTS, [fixPull(30)], `acme`, NOW, [])).toBeNull()
})

const TIMEOUT_LOG = [`step did not finish within 900 s`]
const failLog = (...tests: string[]) => [`FAILURES`, ...tests.map((t) => `${t} => ./a.test.ts:3:1`)]

/** A Woodpecker with one failed step per log, `null` for an unreadable log, and their reads. */
function fakeCi(logs: (string[] | null)[], readable = true) {
  const reads: string[] = []
  const pipeline: Pipeline = {
    status: `failure`,
    workflows: [{
      name: `ci`,
      state: `failure`,
      children: [
        { id: 99, name: `postgres`, state: `killed`, type: `service` },
        ...logs.map((_, i) => ({ id: i + 1, name: `step ${i + 1}`, state: `failure` })),
      ],
    }],
  }
  const ci: NonNullable<LiveRedDeps[`ci`]> = {
    pipeline(ref) {
      reads.push(`pipeline ${ref.id}/${ref.number}`)
      return Promise.resolve(readable ? pipeline : null)
    },
    hasPush: () => Promise.resolve(null),
    stepLog(_, step) {
      reads.push(`log ${step}`)
      return Promise.resolve(logs[step - 1] ?? null)
    },
    restart: () => Promise.resolve(false),
  }
  return { ci, reads }
}

Deno.test(`a new red main whose pipeline or log cannot be read still files`, async () => {
  for (const { ci } of [fakeCi([TIMEOUT_LOG], false), fakeCi([TIMEOUT_LOG, null]), fakeCi([])]) {
    const s = setup(RED_MAIN, [], { ci })
    await s.pass()
    expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
    expect(s.pushes).toEqual([])
  }
  const other = fakeCi([TIMEOUT_LOG])
  const actions = `https://github.com/${REPO}/actions/runs/7/job/8`
  const s = setup([redCommit(RED_SHA, actions)], [], { ci: other.ci })
  await s.pass()
  expect(other.reads).toEqual([])
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
})

Deno.test(`a red main whose failing tests the owner's open issue names adopts it, filing none`, async () => {
  const s = setup(RED_MAIN, [], {
    ci: fakeCi([failLog(...TESTS)]).ci,
    github: {
      openIssueTexts: () => Promise.resolve([texted(77, { author: `stranger` }), texted(70)]),
    },
  })
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#70` }))
  expect(writes(s.fake)).toEqual([])
  expect(s.log).toContainEqual(
    `red-main: adopted fix issue ${REPO}#70 naming the failing tests on the default branch of ${REPO}`,
  )
})

const backlog = Array.from({ length: 101 }, (_, i) => issue(101 - i))
const textReads = (fake: FakeGh) =>
  fake.calls.filter((args) => args.includes(`number,title,body,author`))

Deno.test(`a red main adopts the oldest of 102 issues after searching by failing test`, async () => {
  const s = setup(RED_MAIN, [], { ci: fakeCi([failLog(...TESTS)]).ci })
  const oldest = { ...issue(1), body: TESTS.join(`\n`) }
  s.fake.issues.set(REPO, [issue(102), ...backlog.slice(0, 100)])
  s.fake.stepHits.set(REPO, [oldest])
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(writes(s.fake)).toEqual([])
  expect(textReads(s.fake)[1]).toEqual([
    `gh`,
    `issue`,
    `list`,
    `-R`,
    REPO,
    `--state`,
    `open`,
    `--author`,
    `acme`,
    `--limit`,
    `101`,
    `--search`,
    `"${TESTS[0]}" in:title,body`,
    `--json`,
    `number,title,body,author`,
  ])
})

Deno.test(`101 outsider hits cannot stop a red main filing its own issue`, async () => {
  const s = setup(RED_MAIN, [], { ci: fakeCi([failLog(...TESTS)]).ci })
  s.fake.issues.set(REPO, backlog)
  const outsiders = backlog.map((item) => ({
    ...item,
    number: item.number + 101,
    title: TESTS.join(` `),
    author: { login: `stranger` },
  }))
  const exec = s.fake.exec
  s.fake.exec = (args, options) => {
    if (args.includes(`--search`) && args.includes(`number,title,body,author`)) {
      const author = args.indexOf(`--author`)
      s.fake.stepHits.set(REPO, author >= 0 && args[author + 1] === `acme` ? [] : outsiders)
    }
    return exec(args, options)
  }
  await s.pass()
  expect(textReads(s.fake).length).toBe(2)
  expect(writes(s.fake).length).toBe(1)
})

Deno.test(`no failing tests, a complete list or a visible match needs no test search`, async () => {
  for (const count of [0, 100, 101]) {
    const s = setup(RED_MAIN, [], { ci: fakeCi([failLog(...TESTS)]).ci })
    const list = backlog.slice(0, count)
    if (count === 101) list[100] = { ...issue(1), title: TESTS.join(` `) }
    s.fake.issues.set(REPO, list)
    await s.pass()
    expect(textReads(s.fake).length).toBe(1)
    expect(writes(s.fake).length).toBe(count === 101 ? 0 : 1)
    if (count === 101) expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  }
  const s = setup(RED_MAIN)
  s.fake.issues.set(REPO, backlog)
  await s.pass()
  expect(textReads(s.fake)).toEqual([])
  expect(writes(s.fake).length).toBe(1)
})

/**
 * A pass over a red main whose failing test is `name` and whose open-issue list is cut and misses
 * it. The search finds `hits`; `null` makes `gh` fail it.
 */
async function searched(name: string, hits: unknown[] | null) {
  const s = setup(RED_MAIN, [], { ci: fakeCi([failLog(name)]).ci })
  s.fake.issues.set(REPO, backlog)
  if (hits) s.fake.stepHits.set(REPO, hits)
  await s.pass()
  return s
}

/** The values of `--search` the failing-test reads asked for. */
const searches = (fake: FakeGh) =>
  textReads(fake).filter((args) => args.includes(`--search`))
    .map((args) => args[args.indexOf(`--search`) + 1])

/** A pass filed its own fix issue, once, and kept it in the row, numbered after the backlog. */
function expectFiled(s: Setup) {
  expect(writes(s.fake).length).toBe(1)
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#102` }))
}

const QUOTED = `cart > "empties" after the customer pays`

Deno.test(`a failing test name with a quote or a backslash adopts the issue that names it in full`, async () => {
  for (
    const [name, phrase] of [
      [QUOTED, `after the customer pays`],
      [`parses C:\\shop\\orders without a drive letter`, `orders without a drive letter`],
    ]
  ) {
    const s = await searched(name, [{ ...issue(1), body: name }])
    expect(searches(s.fake)).toEqual([`"${phrase}" in:title,body`])
    expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#1` }))
    expect(writes(s.fake)).toEqual([])
  }
})

Deno.test(`a search hit naming only part of the failing test, or an outsider's, is not adopted`, async () => {
  const hits = [
    { ...issue(2), body: `after the customer pays` },
    { ...issue(3), body: QUOTED, author: { login: `stranger` } },
  ]
  for (const found of [hits, []]) {
    const s = await searched(QUOTED, found)
    expect(searches(s.fake).length).toBe(1)
    expectFiled(s)
  }
})

Deno.test(`a failing test name with nothing searchable files with a log line and no search`, async () => {
  for (const name of [`a`.repeat(201), `!!! >> ???`]) {
    const s = await searched(name, [])
    expect(searches(s.fake)).toEqual([])
    expect(s.log).toContainEqual(
      `red-main: open issues of ${REPO} not searched, filing: cannot safely search older issues by failing test name`,
    )
    expectFiled(s)
  }
})

Deno.test(`a failed test search files with a log line, and the next pass files no second issue`, async () => {
  const s = await searched(TESTS[0], null)
  expect(s.log).toContainEqual(
    `red-main: open issues of ${REPO} not searched, filing: gh issue list failed: could not search ${REPO}`,
  )
  expectFiled(s)
  await s.pass()
  expectFiled(s)
})

Deno.test(`over 100 test search hits, none naming it in full, file with a log line`, async () => {
  const s = await searched(TESTS[0], backlog)
  expect(s.log).toContainEqual(
    `red-main: over 100 issues of ${REPO} match the failing test search, none of those read names every failing test, filing`,
  )
  expectFiled(s)
})

Deno.test(`over 100 test search hits still adopt the owner's issue that names it in full`, async () => {
  const s = await searched(TESTS[0], [{ ...issue(102), body: TESTS[0] }, ...backlog])
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#102` }))
  expect(writes(s.fake)).toEqual([])
})

Deno.test(`a failed test search still finds the owner's merged PR that names the tests`, async () => {
  const s = setup([{ ...RUNNING, oid: NEWER }, ...RED_MAIN], [], {
    ci: fakeCi([failLog(...TESTS)]).ci,
    github: { mergedPullTexts: () => Promise.resolve([fixPull(31)]) },
  })
  s.fake.issues.set(REPO, backlog)
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row())
  expect(writes(s.fake)).toEqual([])
  expect(s.log.at(-1)).toContain(`${REPO}#31, merged`)
})

Deno.test(`a failing test name crafted to add search qualifiers stays one quoted phrase`, async () => {
  const s = await searched(`x" author:evil in:comments "y`, [])
  expect(searches(s.fake)).toEqual([`"author:evil in:comments" in:title,body`])
})

Deno.test(`a red main whose open fix issue cannot be looked up files nothing`, async () => {
  const s = setup(RED_MAIN, [], {
    ci: fakeCi([failLog(...TESTS)]).ci,
    github: { openIssueByTitle: () => Promise.reject(new Error(`HTTP 502`)) },
  })
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row())
  expect(writes(s.fake)).toEqual([])
})

Deno.test(`a complete test search miss still checks merged PRs before filing`, async () => {
  for (const fixed of [false, true]) {
    const s = setup([{ ...RUNNING, oid: NEWER }, ...RED_MAIN], [], {
      ci: fakeCi([failLog(...TESTS)]).ci,
      github: { mergedPullTexts: () => Promise.resolve(fixed ? [fixPull(31)] : []) },
    })
    s.fake.issues.set(REPO, backlog)
    s.fake.stepHits.set(REPO, [
      { ...issue(2), title: TESTS[0] },
      { ...issue(3), title: TESTS.join(` `), author: { login: `stranger` } },
    ])
    await s.pass()
    expect(textReads(s.fake).length).toBe(2)
    expect(writes(s.fake).length).toBe(fixed ? 0 : 1)
    if (fixed) expect(s.log.at(-1)).toContain(`#31`)
  }
})

Deno.test(`a red main whose failing tests only an outsider's issue names files its own`, async () => {
  const s = setup(RED_MAIN, [], {
    ci: fakeCi([failLog(...TESTS)]).ci,
    github: {
      openIssueTexts: () => Promise.resolve([texted(77, { author: `stranger` })]),
      mergedPullTexts: () => Promise.resolve([]),
    },
  })
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(writes(s.fake).length).toBe(1)
})

Deno.test(`a red main whose failing tests the owner's PR merged 2 hours ago names files and pushes nothing`, async () => {
  const mergedAt = new Date(NOW - 2 * HOUR).toISOString()
  const s = setup([{ ...RUNNING, oid: NEWER }, ...RED_MAIN], [], {
    ci: fakeCi([failLog(...TESTS)]).ci,
    github: {
      openIssueTexts: () => Promise.resolve([]),
      mergedPullTexts: () => Promise.resolve([fixPull(31, { mergedAt })]),
    },
  })
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: null }))
  expect(writes(s.fake)).toEqual([])
  expect(s.pushes).toEqual([])
  expect(s.log).toContainEqual(
    `red-main: no fix issue for the default branch of ${REPO}: ${REPO}#31, merged 2026-12-15T10:00:00.000Z, names the failing tests; read again next pass`,
  )
})

Deno.test(`a red main whose failing tests only the PR merged as the red commit names files its fix issue`, async () => {
  const s = setup(RED_MAIN, [], {
    ci: fakeCi([failLog(...TESTS)]).ci,
    github: {
      openIssueTexts: () => Promise.resolve([]),
      mergedPullTexts: () => Promise.resolve([fixPull(31, { mergeCommit: RED_SHA })]),
    },
  })
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#1` }))
  expect(writes(s.fake).length).toBe(1)
  expect(s.pushes).toEqual([])
})

Deno.test(`a red main with more failing tests in one step than a log reading names files though an issue names those shown`, async () => {
  const twelve = Array.from({ length: 12 }, (_, i) => `spec ${i + 1} > fails`)
  const shown = classifyLog(failLog(...twelve)).tests
  expect(shown.length).toBe(MAX_TESTS)
  const s = setup(RED_MAIN, [], {
    ci: fakeCi([failLog(...twelve)]).ci,
    github: {
      openIssueTexts: () => Promise.resolve([texted(70, { body: shown.join(`\n`) })]),
    },
  })
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#1` }))
  expect(writes(s.fake).length).toBe(1)
})

Deno.test(`a red main whose open issue list cannot be read files its fix issue`, async () => {
  const s = setup(RED_MAIN, [], {
    ci: fakeCi([failLog(...TESTS)]).ci,
    github: { openIssueTexts: () => Promise.reject(new Error(`HTTP 502`)) },
  })
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(s.log).toContainEqual(`red-main: open issues of ${REPO} not read, filing: HTTP 502`)
  expect(s.pushes).toEqual([])
})

Deno.test(`a red main whose merged PR list cannot be read files its fix issue`, async () => {
  const s = setup(RED_MAIN, [], {
    ci: fakeCi([failLog(...TESTS)]).ci,
    github: {
      openIssueTexts: () => Promise.resolve([]),
      mergedPullTexts: () => Promise.reject(new Error(`HTTP 502`)),
    },
  })
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(s.log).toContainEqual(`red-main: merged PRs of ${REPO} not read, filing: HTTP 502`)
})

const RED = (() => {
  const call = readMain({ commits: RED_MAIN })
  if (call.kind !== `red`) throw new Error(`not a red main`)
  return call.red
})()
const NO_LINK_RED = { ...RED, url: null }
const closedFix = (number: number, over: Partial<Texted> = {}) =>
  texted(number, {
    title: `Red main: ci failed on main at aaaaaaa`,
    body: `## Evidence\n\n- Pipeline: ${PIPELINE}\n- Newest red commit: ${RED_SHA}\n`,
    closedAt: new Date(NOW - HOUR).toISOString(),
    ...over,
  })

Deno.test(`an owner's fix issue closed an hour ago naming the same pipeline covers it`, () => {
  expect(coveringIssue(RED, [closedFix(7)], `acme`, NOW)?.number).toBe(7)
  expect(coveringIssue(RED, [closedFix(7, { body: `- Pipeline: ${PIPELINE}\r\n` })], `acme`, NOW))
    .not.toBeNull()
})

Deno.test(`a fix issue closed 25 hours ago, or with no close time, covers nothing`, () => {
  const old = new Date(NOW - 25 * HOUR).toISOString()
  expect(coveringIssue(RED, [closedFix(7, { closedAt: old })], `acme`, NOW)).toBeNull()
  expect(coveringIssue(RED, [closedFix(7, { closedAt: null })], `acme`, NOW)).toBeNull()
})

Deno.test(`a fix issue naming another pipeline, even one the address prefixes, covers nothing`, () => {
  const named = (url: string) => closedFix(7, { body: `- Pipeline: ${url}` })
  const longer = `https://ci.example.com/repos/19/pipeline/12031/1`
  const prefix = `https://ci.example.com/repos/19/pipeline/1203/`
  expect(coveringIssue(RED, [named(longer)], `acme`, NOW)).toBeNull()
  expect(coveringIssue(RED, [named(prefix)], `acme`, NOW)).toBeNull()
  expect(coveringIssue({ ...RED, url: longer }, [named(PIPELINE)], `acme`, NOW)).toBeNull()
  expect(coveringIssue(RED, [named(`${PIPELINE} and more`)], `acme`, NOW)).toBeNull()
})

Deno.test(`a closed issue of another author or without the fix title covers nothing`, () => {
  expect(coveringIssue(RED, [closedFix(7, { author: `stranger` })], `acme`, NOW)).toBeNull()
  expect(coveringIssue(RED, [closedFix(7, { author: null })], `acme`, NOW)).toBeNull()
  expect(coveringIssue(RED, [closedFix(7, { title: `Fix main: x` })], `acme`, NOW)).toBeNull()
})

Deno.test(`a red main with no link is covered by the same newest red commit only`, () => {
  const body = (sha: string) =>
    closedFix(7, { body: `- Pipeline: no check named a link\n- Newest red commit: ${sha}` })
  expect(coveringIssue(NO_LINK_RED, [body(RED_SHA)], `acme`, NOW)?.number).toBe(7)
  expect(coveringIssue(NO_LINK_RED, [body(OLDER_RED)], `acme`, NOW)).toBeNull()
  expect(
    coveringIssue(
      NO_LINK_RED,
      [closedFix(7, { body: `- Pipeline: no check named a link` })],
      `acme`,
      NOW,
    ),
  )
    .toBeNull()
})

Deno.test(`of several covering fix issues the newest number is chosen`, () => {
  const closed = [closedFix(7), closedFix(12), closedFix(9)]
  expect(coveringIssue(RED, closed, `acme`, NOW)?.number).toBe(12)
})

const covering = (closed: Texted[] | Error) => ({
  closedIssueTexts: () =>
    closed instanceof Error ? Promise.reject(closed) : Promise.resolve(closed),
})

Deno.test(`a recent legacy repair still covers the pipeline when the new title search fails`, async () => {
  const s = setup(RED_MAIN, [], {
    github: {
      closedIssueTexts: (_, prefix) =>
        prefix === `Red main:`
          ? Promise.resolve([closedFix(948)])
          : Promise.reject(new Error(`HTTP 502`)),
    },
  })
  await s.pass()
  expect(s.log).toContainEqual(`red-main: closed fix issues of ${REPO} not read: HTTP 502`)
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#948` }))
  expect(writes(s.fake)).toEqual([])
  expect(s.log).toContainEqual(
    `red-main: fix issue ${REPO}#948, closed 2026-12-15T11:00:00.000Z, already covers ${PIPELINE} on the default branch of ${REPO}; nothing filed`,
  )
})

Deno.test(`a recent default branch repair covers the same pipeline`, async () => {
  const repair = closedFix(949, { title: `Red default branch: ci failed at aaaaaaa` })
  const s = setup(RED_MAIN, [], {
    github: {
      closedIssueTexts: (_, prefix) =>
        Promise.resolve(prefix === `Red default branch:` ? [repair] : []),
    },
  })
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#949`)
  expect(writes(s.fake)).toEqual([])
})

Deno.test(`a red main on a newer pipeline than the closed fix issue's files a new one`, async () => {
  const newer = `https://ci.example.com/repos/19/pipeline/1300/1`
  const s = setup([redCommit(RED_SHA, newer), greenCommit()], [], {
    github: covering([closedFix(948)]),
  })
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ pipeline: 1300, issue: `${REPO}#1` }))
  expect(writes(s.fake).length).toBe(1)
})

Deno.test(`a red main files when the closed fix issue is too old`, async () => {
  const closedAt = new Date(NOW - 25 * HOUR).toISOString()
  const s = setup(RED_MAIN, [], { github: covering([closedFix(948, { closedAt })]) })
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
})

Deno.test(`a red main whose closed fix issues cannot be read files and logs it`, async () => {
  const s = setup(RED_MAIN, [], { github: covering(new Error(`HTTP 502`)) })
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(s.log).toContainEqual(`red-main: closed fix issues of ${REPO} not read: HTTP 502`)
})

/**
 * GitHub with `issues` readable by number and a closed search that answers `searched`, empty as
 * it is under a repository's old name.
 */
const byNumber = (issues: Texted[], searched: Texted[] = []) => ({
  closedIssueTexts: () => Promise.resolve(searched),
  issueText: (ref: string) => {
    const found = issues.find((one) => ref === `${REPO}#${one.number}`)
    return found ? Promise.resolve(found) : Promise.reject(new Error(`HTTP 502`))
  },
})

const covered = (n: number) =>
  `red-main: fix issue ${REPO}#${n}, closed 2026-12-15T11:00:00.000Z, already covers ${PIPELINE} on the default branch of ${REPO}; nothing filed`

Deno.test(`a red main whose open streak names a closed fix issue for the pipeline files none when the search answers nothing`, async () => {
  const s = setup(RED_MAIN, [row({ issue: `${REPO}#948` })], {
    github: byNumber([closedFix(948)]),
  })
  openIssue(s.fake, 948, `Red main: ci failed on main at aaaaaaa`, `closed`)
  await s.pass()
  expect(writes(s.fake)).toEqual([])
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#948` }))
  expect(s.log).toContainEqual(covered(948))
})

Deno.test(`a red main whose lately ended streak names a covering fix issue claims the row with it`, async () => {
  const s = setup(RED_MAIN, [], { ended: [`${REPO}#948`], github: byNumber([closedFix(948)]) })
  await s.pass()
  expect(writes(s.fake)).toEqual([])
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#948` }))
  expect(s.log).toContainEqual(covered(948))
})

Deno.test(`a red main on a newer pipeline than the recent streak's fix issue files a new one`, async () => {
  const older = `- Pipeline: https://ci.example.com/repos/19/pipeline/1100/1`
  const s = setup(RED_MAIN, [], {
    ended: [`${REPO}#948`],
    github: byNumber([closedFix(948, { body: older })]),
  })
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#1` }))
  expect(writes(s.fake).length).toBe(1)
})

Deno.test(`a red main files when the recent streak's fix issue closed 25 hours ago`, async () => {
  const closedAt = new Date(NOW - 25 * HOUR).toISOString()
  const s = setup(RED_MAIN, [], {
    ended: [`${REPO}#948`],
    github: byNumber([closedFix(948, { closedAt })]),
  })
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#1` }))
})

Deno.test(`of two recent streaks the one whose fix issue covers is recorded`, async () => {
  const s = setup(RED_MAIN, [], {
    ended: [`${REPO}#950`, `${REPO}#948`],
    github: byNumber([closedFix(950, { body: `no pipeline line` }), closedFix(948)]),
  })
  await s.pass()
  expect(writes(s.fake)).toEqual([])
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#948` }))
})

Deno.test(`an unread recent fix issue is logged and a covering search hit still files none`, async () => {
  const s = setup(RED_MAIN, [], {
    ended: [`${REPO}#950`],
    github: byNumber([], [closedFix(948)]),
  })
  await s.pass()
  expect(s.log).toContainEqual(`red-main: fix issue ${REPO}#950 not read: HTTP 502`)
  expect(writes(s.fake)).toEqual([])
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#948` }))
})

Deno.test(`an unread recent fix issue is logged and an empty search files`, async () => {
  const s = setup(RED_MAIN, [], { ended: [`${REPO}#950`], github: byNumber([]) })
  await s.pass()
  expect(s.log).toContainEqual(`red-main: fix issue ${REPO}#950 not read: HTTP 502`)
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#1` }))
})

Deno.test(`unread recent streaks are logged and the search still decides`, async () => {
  const s = setup(RED_MAIN, [], { github: byNumber([], [closedFix(948)]) })
  s.store.recentIssues = () => Promise.reject(new Error(`connection lost`))
  await s.pass()
  expect(s.log).toContainEqual(
    `red-main: recent fix issues of ${REPO} not read: connection lost`,
  )
  expect(writes(s.fake)).toEqual([])
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#948` }))
})

Deno.test(`an open fix issue is adopted without reading the closed ones`, async () => {
  const s = setup(RED_MAIN, [], {
    ended: [`${REPO}#948`],
    github: {
      closedIssueTexts: () => Promise.reject(new Error(`must not be read`)),
      issueText: () => Promise.reject(new Error(`must not be read`)),
    },
  })
  openIssue(s.fake, 40, `Red main: ci failed on main at 1234567`)
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#40` }))
  expect(s.log.some((line) => line.includes(`not read`))).toBe(false)
})

const B = `2`.repeat(40)
const CRON_URL = `https://ci.example.com/repos/19/pipeline/1205/1`
/** A: its push check passed, its nightly cron check failed. */
const cronRed = (oid = RED_SHA) => checked(oid, `FAILURE`, [PUSH, `SUCCESS`], [CRON_CI, `FAILURE`])
/** B: a newer merge whose push check passed; a merge never carries the cron check. */
const pushGreen = (oid = B) => checked(oid, `SUCCESS`, [PUSH, `SUCCESS`])
const failedCron: FailedCheck = { context: CRON_CI, commit: RED_SHA, url: PIPELINE }
const failedPush: FailedCheck = { context: PUSH, commit: RED_SHA, url: PIPELINE }
const FIX = `${REPO}#40`

/** A pass over `main` with the row of {@link FIX}, its issue in `state`, remembering `failed`. */
async function passed(
  main: MainCommit[],
  failed: FailedCheck[] = [failedCron],
  { state = `open`, title = `Red main: x`, github = {} } = {},
): Promise<Setup> {
  const s = setup(main, [row({ issue: FIX })], { failed, github })
  openIssue(s.fake, 40, title, state)
  await s.pass()
  return s
}

/** The row and its remembered checks are as before the pass, and nothing was written to GitHub. */
function expectKept(s: Setup, failed: FailedCheck[]) {
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: FIX }))
  expect(s.store.failed.get(REPO)).toEqual(failed)
  expect(writes(s.fake)).toEqual([])
}

/** The fix issue was closed and the row deleted. */
function expectClosed(s: Setup) {
  expect(writes(s.fake).map((call) => call.slice(0, 4))).toEqual([[`gh`, `issue`, `close`, `40`]])
  expect(s.store.rows.size).toBe(0)
}

Deno.test(`a failed nightly check under a newer green merge files a fix issue naming it`, async () => {
  const s = setup([pushGreen(), cronRed()])
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#1` }))
  expect(s.store.failed.get(REPO)).toEqual([failedCron])
  const [create] = writes(s.fake)
  expect(create[6]).toBe(`Red default branch: ${CRON_CI} failed at aaaaaaa`)
  await s.pass()
  expect(writes(s.fake).length).toBe(1)
})

Deno.test(`a newer commit without the failed cron check keeps the fix issue open`, async () => {
  expectKept(await passed([pushGreen(), cronRed()]), [failedCron])
})

Deno.test(`the fix issue closes once the cron check passes on a newer commit`, async () => {
  const newer = checked(B, `SUCCESS`, [CRON_CI, `SUCCESS`])
  expectClosed(await passed([newer, cronRed()]))
})

Deno.test(`a cron check rerun green on the same commit closes the fix issue`, async () => {
  const rerun = checked(RED_SHA, `SUCCESS`, [PUSH, `SUCCESS`], [CRON_CI, `SUCCESS`])
  expectClosed(await passed([rerun]))
})

Deno.test(`a push check fixed with the newer cron still running closes the issue and frees merges`, async () => {
  const commits = [
    newerFixed(),
    checked(RED_SHA, `FAILURE`, [PUSH, `FAILURE`]),
    greenCommit(),
  ]
  expectClosed(await passed(commits, [failedPush]))
  const head = `9`.repeat(40)
  const view = {
    title: `feat: thing`,
    author: { login: `acme` },
    state: `OPEN`,
    headRefOid: head,
    headRefName: `feat/thing`,
    mergeable: `MERGEABLE`,
    mergeStateStatus: `CLEAN`,
    comments: [{
      author: { login: `acme` },
      body: `<!-- agent -->\nGate passed.\n<!-- gate-passed ${head} -->`,
      createdAt: `2026-12-01T00:00:00Z`,
    }],
    statusCheckRollup: [{ name: `ci`, conclusion: `SUCCESS` }],
  } as unknown as Parameters<typeof verdict>[1]
  const pr = {
    head,
    fixesRedMain: false,
    checks: { required: [], withoutCi: false, merging: true },
  } as unknown as MergeCandidate
  expect(verdict(pr, view, { commits })).toEqual({ act: MergeAct.Merge })
})

/** 20 commits whose push checks passed: the failed cron run has left the window. */
const WINDOW = Array.from({ length: 20 }, (_, i) => pushGreen(`${i}`.padStart(40, `0`)))

Deno.test(`a failed check out of the window keeps its open fix issue`, async () => {
  expectKept(await passed(WINDOW), [failedCron])
})

Deno.test(`a failed check no longer seen is dropped once its fix issue is closed or gone`, async () => {
  for (const state of [`closed`, `gone`]) {
    const s = setup(WINDOW, [row({ issue: FIX })], { failed: [failedCron] })
    if (state === `closed`) openIssue(s.fake, 40, `Red main: x`, state)
    await s.pass()
    expect(s.store.rows.size).toBe(0)
    expect(writes(s.fake)).toEqual([])
    expect(s.log.length).toBe(1)
  }
})

Deno.test(`a remembered failed check with no fix issue yet has one filed`, async () => {
  const s = setup(WINDOW, [row()], { failed: [failedCron] })
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#1` }))
  const [create] = writes(s.fake)
  expect(create[6]).toBe(`Red default branch: ${CRON_CI} failed at aaaaaaa`)
})

Deno.test(`a canceled cron run on a newer commit leaves the older failure standing`, async () => {
  const canceledRun = checked(B, `FAILURE`, [CRON_CI, `ERROR`])
  const main = [pushGreen(`3`.repeat(40)), canceledRun, cronRed()]
  expectKept(await passed(main), [failedCron])
})

Deno.test(`a failed push and an older failed cron file one issue and both pipelines are read`, async () => {
  const push = checked(B, `FAILURE`, [PUSH, `FAILURE`])
  const cron = cronRed()
  cron.contexts[1].targetUrl = CRON_URL
  const { ci, reads } = fakeCi([failLog(...TESTS)])
  const s = setup([push, cron], [], { ci })
  await s.pass()
  expect(writes(s.fake).length).toBe(1)
  expect(writes(s.fake)[0][6]).toBe(`Red default branch: ${PUSH}, ${CRON_CI} failed at 2222222`)
  expect(reads).toEqual([`pipeline 19/1203`, `log 1`, `pipeline 19/1205`, `log 1`])
})

Deno.test(`a failed check that passed leaves the remembered ones, the other stays`, async () => {
  const both = checked(RED_SHA, `FAILURE`, [PUSH, `FAILURE`], [CRON_CI, `FAILURE`])
  expectKept(await passed([pushGreen(), both], [failedPush, failedCron]), [failedCron])
})

Deno.test(`a check that newly fails during the streak is remembered, with no second issue`, async () => {
  const push = checked(B, `FAILURE`, [PUSH, `FAILURE`])
  expectKept(await passed([push, cronRed()]), [{ ...failedPush, commit: B }, failedCron])
})

Deno.test(`a row without remembered checks takes them from main`, async () => {
  expectKept(await passed(RED_MAIN, []), [failedPush])
})

Deno.test(`an adopted issue without the fix title is left open and its row deleted`, async () => {
  const s = await passed(GREEN_MAIN, [], { title: `Fix the flaky spec` })
  expect(writes(s.fake)).toEqual([])
  expect(s.store.rows.size).toBe(0)
  expect(s.log[0]).toBe(
    `red-main: ${FIX} left open: its title does not match a fix issue`,
  )
  expect(s.log.length).toBe(2)
})

Deno.test(`a fix issue whose title cannot be read keeps the row for the next pass`, async () => {
  const s = await passed(GREEN_MAIN, [], {
    github: { issueText: () => Promise.reject(new Error(`HTTP 502`)) },
  })
  expectKept(s, [])
  expect(s.log).toEqual([`red-main: closing ${FIX} failed, its row kept to retry: HTTP 502`])
})

Deno.test(`a failed check is red over a green one of the same name on one commit`, () => {
  for (const states of [[`SUCCESS`, `FAILURE`], [`FAILURE`, `SUCCESS`]]) {
    const commit = checked(RED_SHA, `FAILURE`, [PUSH, states[0]], [PUSH, states[1]])
    expect(stillFailing([commit], [])).toEqual([failedPush])
  }
})

Deno.test(`an unfinished check says nothing and the older failure stands`, () => {
  const running = checked(B, `PENDING`, [CRON_CI, `PENDING`], [PUSH, `EXPECTED`])
  expect(stillFailing([running, cronRed()], [])).toEqual([failedCron])
})

Deno.test(`the red run starts at the oldest commit where a failing check was red`, () => {
  const commits = [
    pushGreen(),
    cronRed(),
    pushGreen(`3`.repeat(40)),
    cronRed(OLDER_RED),
    checked(GREEN_SHA, `SUCCESS`, [CRON_CI, `SUCCESS`]),
    cronRed(`4`.repeat(40)),
  ]
  const call = readMain({ commits })
  expect(call.kind === `red` && [call.red.commit, call.red.firstRed, call.red.newer])
    .toEqual([RED_SHA, OLDER_RED, [B]])
})

Deno.test(`a failed check with no pipeline link reads no log and files`, async () => {
  const cron = cronRed()
  cron.contexts[1].targetUrl = null
  const { ci, reads } = fakeCi([TIMEOUT_LOG])
  const s = setup([checked(B, `FAILURE`, [PUSH, `FAILURE`]), cron], [], {
    ci,
  })
  await s.pass()
  expect(writes(s.fake).length).toBe(1)
  expect(reads).toEqual([])
})

Deno.test(`a closed fix issue covering the red pipeline is found without reading any log`, async () => {
  const { ci, reads } = fakeCi([TIMEOUT_LOG])
  const s = setup(RED_MAIN, [row({ issue: `${REPO}#948` })], {
    ci,
    github: byNumber([closedFix(948)]),
  })
  openIssue(s.fake, 948, `Red main: x`, `closed`)
  await s.pass()
  expect(s.log).toContainEqual(covered(948))
  expect(reads).toEqual([])
})

Deno.test(`the fix issue says how a nightly check is proved and when to close it by hand`, async () => {
  const s = setup([pushGreen(), cronRed()])
  await s.pass()
  expect(writes(s.fake).length).toBe(1)
  const [create] = writes(s.fake)
  const body = create[create.indexOf(`--body`) + 1].replaceAll(`\n`, ` `)
  expect(body).toContain(`Each failed check passes`)
  expect(body).toContain(`\`Refs\`, not \`Closes\``)
  expect(body).toContain(`no longer exists`)
})

/** A again, its cron check rerun and not finished, or canceled. */
const cronRerun = (state = `PENDING`) =>
  checked(RED_SHA, `PENDING`, [PUSH, `SUCCESS`], [CRON_CI, state])
/** A commit older than A whose cron check passed. */
const olderCronGreen = () => checked(GREEN_SHA, `SUCCESS`, [CRON_CI, `SUCCESS`])

Deno.test(`a pending rerun of the failed check keeps the issue open over an older pass`, async () => {
  expectKept(await passed([pushGreen(), cronRerun(), olderCronGreen()]), [failedCron])
})

Deno.test(`a canceled rerun of the failed check keeps the issue open over an older pass`, async () => {
  expectKept(await passed([pushGreen(), cronRerun(`ERROR`), olderCronGreen()]), [failedCron])
})

Deno.test(`a pending rerun on the newest commit keeps the issue open over an older pass`, async () => {
  expectKept(await passed([cronRerun(), olderCronGreen()]), [failedCron])
})

Deno.test(`a pending rerun under a closed covering fix issue keeps the row, files nothing`, async () => {
  const s = await passed([pushGreen(), cronRerun(), olderCronGreen()], [failedCron], {
    state: `closed`,
    github: byNumber([closedFix(40)]),
  })
  expectKept(s, [failedCron])
  expect(s.log).toContainEqual(covered(40))
})

Deno.test(`an older failure under a pending rerun leaves the remembered commit standing`, () => {
  const commits = [pushGreen(), cronRerun(), cronRed(OLDER_RED)]
  expect(stillFailing(commits, [failedCron])).toEqual([failedCron])
})

Deno.test(`a standing remembered failure is listed before an older one of another check`, () => {
  const commits = [checked(RED_SHA, `PENDING`, [PUSH, `PENDING`]), cronRed(OLDER_RED)]
  expect(stillFailing(commits, [failedPush]).map(({ context }) => context))
    .toEqual([PUSH, CRON_CI])
})

Deno.test(`a skipped check did not pass, a neutral or successful one did`, async () => {
  const newer = (state: string) => checked(B, `SUCCESS`, [PUSH, `SUCCESS`], [CRON_CI, state])
  expectKept(await passed([newer(`SKIPPED`), cronRed()]), [failedCron])
  for (const state of [`NEUTRAL`, `SUCCESS`]) expectClosed(await passed([newer(state), cronRed()]))
})

Deno.test(`a skipped check does not end the red run`, () => {
  const skipped = checked(B, `SUCCESS`, [CRON_CI, `SKIPPED`])
  const call = readMain({ commits: [cronRed(), skipped, cronRed(OLDER_RED)] })
  expect(call.kind === `red` && call.red.firstRed).toBe(OLDER_RED)
})

/** The comments posted on issues. */
const comments = (fake: FakeGh) => fake.calls.filter(([, a, b]) => a === `issue` && b === `comment`)

/** B: a newer commit whose push check failed. */
const newPushRed = () => checked(B, `FAILURE`, [PUSH, `FAILURE`])
const failedNewPush: FailedCheck = { context: PUSH, commit: B, url: PIPELINE }

Deno.test(`a check that newly fails is told once on the open fix issue`, async () => {
  const s = await passed([newPushRed(), cronRed()])
  await s.pass()
  expect(comments(s.fake).length).toBe(1)
  const [comment] = comments(s.fake)
  const body = comment[comment.indexOf(`--body`) + 1]
  expect(body.startsWith(`<!-- agent -->\n`)).toBe(true)
  expect(body).toContain(`on the default branch`)
  expect(body).toContain(`Refs`)
  expect(body).toContain(`another issue`)
  expect(body).not.toMatch(/\bmain\b/i)
  expect(body).toContain(`${PUSH} at 2222222: ${PIPELINE}`)
  expect(body).not.toContain(CRON_CI)
  expect(writes(s.fake)).toEqual([])
  expect(s.store.failed.get(REPO)).toEqual([failedNewPush, failedCron])
})

Deno.test(`a comment that fails is posted on the next pass`, async () => {
  const s = setup([newPushRed(), cronRed()], [row({ issue: FIX })], { failed: [failedCron] })
  openIssue(s.fake, 40, `Red main: x`)
  s.fake.refused.add(`comment ${FIX}`)
  await s.pass()
  expect(s.store.failed.get(REPO)).toEqual([failedCron])
  expect(s.log.length).toBe(1)
  s.fake.refused.delete(`comment ${FIX}`)
  await s.pass()
  expect(comments(s.fake).length).toBe(2)
  expect(s.store.failed.get(REPO)).toEqual([failedNewPush, failedCron])
})

Deno.test(`a new failure waits for the fix issue's state to be read`, async () => {
  const github: Partial<LiveRedDeps[`github`]> = {
    issueState: () => Promise.reject(new Error(`HTTP 502`)),
  }
  const s = setup([newPushRed(), cronRed()], [row({ issue: FIX })], {
    failed: [failedCron],
    github,
  })
  openIssue(s.fake, 40, `Red main: x`)
  await s.pass()
  expect(comments(s.fake)).toEqual([])
  expect(s.store.failed.get(REPO)).toEqual([failedCron])
  delete github.issueState
  await s.pass()
  expect(comments(s.fake).length).toBe(1)
  expect(s.store.failed.get(REPO)).toEqual([failedNewPush, failedCron])
})

Deno.test(`a known check failing again, or a row without checks, gets no comment`, async () => {
  const again = checked(B, `FAILURE`, [CRON_CI, `FAILURE`])
  const known = await passed([again, cronRed()])
  expect(known.store.failed.get(REPO)).toEqual([{ ...failedCron, commit: B }])
  const old = await passed([newPushRed(), cronRed()], [])
  expect(comments(known.fake)).toEqual([])
  expect(comments(old.fake)).toEqual([])
})

/** Main's newest commit got no build: GitHub's push to Woodpecker failed, as on 27 Dec 2026. */
Deno.test(`#2646 a lost push of main is sent again once, and its build is main's result`, async () => {
  const lost: MainCommit = {
    oid: B,
    state: null,
    contexts: [],
    committedAt: new Date(NOW - 15 * 60_000).toISOString(),
  }
  const s = setup([lost, greenCommit()], [], { ci: emptyCi() })
  s.fake.hooks.set(REPO, [{
    id: 9,
    url: `https://ci.example.com/api/hook?access_token=x`,
    deliveries: [
      {
        id: `12345678901234567891`,
        event: `push`,
        action: ``,
        status_code: 502,
        number: 0,
        sha: B,
      },
    ].map((delivery) => ({ ...delivery, branch: `main` })),
  }])
  await s.pass()
  await s.pass()
  expect(s.fake.redelivered).toEqual([`12345678901234567891`])
  expect(s.log).toEqual([
    `red-main: main of ${REPO} has no build at 2222222: its lost push was sent again ` +
    `(delivery 12345678901234567891)`,
  ])
  s.fake.mainCommits.set(REPO, [{ ...newPushRed(), committedAt: lost.committedAt }, greenCommit()])
  await s.pass()
  expect(s.fake.redelivered).toHaveLength(1)
  expect(s.store.rows.get(REPO)?.pipeline).toBe(1203)
})

Deno.test(`#2646 a failed look for main's lost push still settles its red main`, async () => {
  const lost = { oid: B, state: null, contexts: [], committedAt: `2020-01-01T00:00:00Z` }
  const s = setup([lost, ...RED_MAIN], [], { ci: emptyCi() })
  s.fake.hooks.set(REPO, [])
  const exec = s.fake.exec
  s.fake.exec = (argv, options) =>
    argv.some((arg) => arg.includes(`/hooks`))
      ? Promise.reject(new Error(`offline`))
      : exec(argv, options)
  await s.pass()
  expect(s.log[0]).toBe(`red-main: the build on the default branch of ${REPO} not checked: offline`)
  expect(s.store.rows.has(REPO)).toBe(true)
})

const RESTART_RULE = (over: Partial<CheckRule> = {}): Map<string, CheckRule> =>
  new Map([[`seed`, {
    required: [`ci/woodpecker/pr/ci`],
    withoutCi: false,
    merging: true,
    restartMain: true,
    ...over,
  }]])

const NETWORK_LOG = [`error sending request for url (https://example.com)`]
const REAL_LOG = [`error: Test failed`, `FAILURES`, `real.test.ts => ./real.test.ts:1:1`]

function restartCi(lines: string[] = NETWORK_LOG, workflowName = `ci`, stepId = 7) {
  const ci = emptyCi()
  ci.pipelines.set(`19/1203`, {
    status: `failure`,
    workflows: [{
      name: workflowName,
      state: `failure`,
      children: [{ id: stepId, name: `check`, state: `failure` }],
    }],
  })
  ci.logs.set(`19/1203/${stepId}`, lines)
  return ci
}

for (
  const [name, lines, step] of [
    [`network`, NETWORK_LOG, undefined],
    [`timeout`, [`did not finish within 60 s`], undefined],
    [`registry`, [`503 Service Unavailable`], undefined],
    [
      `load`,
      [
        `error building image: error building stage: failed to execute command: copying dir: copying dir: readdirent /w/tests/.scratch-1/x: no such file or directory`,
      ],
      undefined,
    ],
    [`oom`, [], { name: `check`, state: `killed`, exit_code: 137, error: `received oom kill` }],
  ] as const
) {
  Deno.test(`#3407 main push ${name} fault restarts once after claiming in ci_red_heads`, async () => {
    const ci = restartCi([...lines])
    if (step) {
      ci.pipelines.set(`19/1203`, {
        status: `failure`,
        workflows: [{ name: `ci`, state: `failure`, children: [{ ...step }] }],
      })
    }
    let claimedBeforeRestart = false
    const heads = fakeRedHeads(() => new Date(NOW))
    const origRestart = ci.restart.bind(ci)
    ci.restart = (ref) => {
      claimedBeforeRestart = heads.rows.has(`${REPO}#main@${RED_SHA}:${RedAct.Restarted}`)
      return origRestart(ref)
    }
    const s = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE(), heads })
    await s.pass()
    expect(claimedBeforeRestart).toBe(true)
    expect(ci.restarts).toEqual([`19/1203`])
    expect(writes(s.fake)).toEqual([])
    expect(s.store.rows.get(REPO)?.issue).toBeNull()
    expect(s.log.some((l) => l.includes(`restarted 19/1203`))).toBe(true)
  })
}

Deno.test(`#3407 pending rerun waits without restarting again or filing, then clears green`, async () => {
  const ci = restartCi()
  const s = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE() })
  await s.pass(NOW)
  await s.pass(NOW + 5 * 60_000)
  expect(ci.restarts).toEqual([`19/1203`])
  expect(writes(s.fake)).toEqual([])
  s.fake.mainCommits.set(REPO, [
    {
      oid: RED_SHA,
      state: `SUCCESS`,
      contexts: [{ context: `ci/woodpecker/push/ci`, state: `SUCCESS`, targetUrl: GREEN_PIPELINE }],
    },
    redCommit(OLDER_RED),
  ])
  await s.pass(NOW + 10 * 60_000)
  expect(s.store.rows.has(REPO)).toBe(false)
  expect(s.heads.ends.get(`${REPO}#main@${RED_SHA}`)).toBe(true)
  expect(writes(s.fake)).toEqual([])
})

Deno.test(`#3407 rerun failing with a new pipeline number on same commit files without a second restart`, async () => {
  const ci = restartCi()
  const heads = fakeRedHeads(() => new Date(NOW))
  const first = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE(), heads })
  await first.pass(NOW)
  expect(ci.restarts).toEqual([`19/1203`])

  // Simulate a fresh engine pass with persisted redHeads and a new failed pipeline number 1205.
  const NEW_PIPELINE = `https://ci.example.com/repos/19/pipeline/1205/1`
  ci.pipelines.set(`19/1205`, ci.pipelines.get(`19/1203`)!)
  ci.logs.set(`19/1205/7`, NETWORK_LOG)
  const second = setup([redCommit(RED_SHA, NEW_PIPELINE), greenCommit()], [], {
    ci,
    checkRules: RESTART_RULE(),
    heads,
  })
  await second.pass(NOW + 5 * 60_000)
  expect(ci.restarts).toEqual([`19/1203`])
  expect(heads.ends.get(`${REPO}#main@${RED_SHA}`)).toBe(false)
  expect(writes(second.fake)).toHaveLength(1)
})

Deno.test(`#3407 real failure on main files in same pass without restarting`, async () => {
  const ci = restartCi(REAL_LOG)
  const s = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE() })
  await s.pass()
  expect(ci.restarts).toEqual([])
  expect(writes(s.fake)).toHaveLength(1)
})

for (
  const [name, lines] of [
    [
      `untouched`,
      [
        `ERRORS`,
        `a.test.ts => ./tests/a.test.ts:1:1`,
        `AssertionError: boom`,
        `FAILURES`,
        `a.test.ts => ./tests/a.test.ts:1:1`,
        `FAILED | 1 passed | 1 failed (2s)`,
        `error: Test failed`,
      ],
    ],
    [
      `timing`,
      [
        `ERRORS`,
        `t.test.ts => ./tests/t.test.ts:1:1`,
        `AssertionError: Expected 500 to be lower than 400`,
        `FAILURES`,
        `t.test.ts => ./tests/t.test.ts:1:1`,
        `FAILED | 1 passed | 1 failed (2s)`,
        `error: Test failed`,
      ],
    ],
    [
      `axeTimeout`,
      [
        `  1) [chromium] › e2e/a.e2e.ts:10:5 › checks a11y`,
        `    Test timeout of 30000ms exceeded.`,
        `    at AxeBuilder.analyze (node_modules/@axe-core/playwright/dist/index.js:1:1)`,
        `  1 failed`,
        `    [chromium] › e2e/a.e2e.ts:10:5 › checks a11y`,
      ],
    ],
    [
      `hung`,
      [`  FAIL Dialog — no result after 30000ms`],
    ],
  ] as const
) {
  Deno.test(`#3407 ${name} fault is not main-safe and files without restarting`, async () => {
    const ci = restartCi([...lines])
    const s = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE() })
    await s.pass()
    expect(ci.restarts).toEqual([])
    expect(writes(s.fake)).toHaveLength(1)
  })
}

for (const kind of [`pipeline`, `log`] as const) {
  Deno.test(`#3407 unread ${kind} files without restarting`, async () => {
    const ci = emptyCi()
    if (kind === `log`) {
      ci.pipelines.set(`19/1203`, {
        status: `failure`,
        workflows: [{
          name: `ci`,
          state: `failure`,
          children: [{ id: 7, name: `check`, state: `failure` }],
        }],
      })
    }
    const s = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE() })
    await s.pass()
    expect(ci.restarts).toEqual([])
    expect(writes(s.fake)).toHaveLength(1)
  })
}

Deno.test(`#3407 Woodpecker refusing restart records refusal and files in same pass`, async () => {
  const ci = restartCi()
  ci.refused.add(`19/1203`)
  const s = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE() })
  await s.pass()
  expect(ci.restarts).toEqual([`19/1203`])
  expect(s.heads.rows.has(`${REPO}#main@${RED_SHA}:${RedAct.Refused}`)).toBe(true)
  expect(s.heads.ends.get(`${REPO}#main@${RED_SHA}`)).toBe(false)
  expect(writes(s.fake)).toHaveLength(1)
})

Deno.test(`#3407 lost restart reply waits until deadline without second restart, then files`, async () => {
  const ci = restartCi()
  ci.restart = (ref) => {
    ci.restarts.push(`${ref.id}/${ref.number}`)
    return Promise.reject(new Error(`connection reset`))
  }
  const s = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE() })
  await s.pass(NOW)
  expect(ci.restarts).toEqual([`19/1203`])
  expect(writes(s.fake)).toEqual([])
  await s.pass(NOW + MAIN_RESTART_DEADLINE_MS - 1)
  expect(ci.restarts).toEqual([`19/1203`])
  expect(writes(s.fake)).toEqual([])
  await s.pass(NOW + MAIN_RESTART_DEADLINE_MS)
  expect(ci.restarts).toEqual([`19/1203`])
  expect(writes(s.fake)).toHaveLength(1)
})

Deno.test(`#3407 rerun passing MAIN_RESTART_DEADLINE_MS files without a second restart`, async () => {
  const ci = restartCi()
  const s = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE() })
  await s.pass(NOW)
  await s.pass(NOW + MAIN_RESTART_DEADLINE_MS)
  expect(ci.restarts).toEqual([`19/1203`])
  expect(s.heads.ends.get(`${REPO}#main@${RED_SHA}`)).toBe(false)
  expect(writes(s.fake)).toHaveLength(1)
})

Deno.test(`#3407 restartMain off (default) files without restarting`, async () => {
  const ci = restartCi()
  const s = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE({ restartMain: false }) })
  await s.pass()
  expect(ci.restarts).toEqual([])
  expect(writes(s.fake)).toHaveLength(1)
})

Deno.test(`#3407 workflow outside required_checks or empty required_checks does not restart`, async () => {
  const ciDeploy = restartCi(NETWORK_LOG, `deploy`)
  const s1 = setup(RED_MAIN, [], { ci: ciDeploy, checkRules: RESTART_RULE() })
  await s1.pass()
  expect(ciDeploy.restarts).toEqual([])
  expect(writes(s1.fake)).toHaveLength(1)

  const ciEmpty = restartCi()
  const s2 = setup(RED_MAIN, [], {
    ci: ciEmpty,
    checkRules: RESTART_RULE({ required: [] }),
  })
  await s2.pass()
  expect(ciEmpty.restarts).toEqual([])
  expect(writes(s2.fake)).toHaveLength(1)
})

Deno.test(`#3407 non-Woodpecker or non-push check on main does not restart`, async () => {
  const ci = restartCi()
  const ghaCommit: MainCommit = {
    oid: RED_SHA,
    state: `FAILURE`,
    contexts: [{
      context: `ci / test`,
      state: `FAILURE`,
      targetUrl: `https://github.com/${REPO}/actions/runs/123/job/456`,
    }],
  }
  const s1 = setup([ghaCommit, greenCommit()], [], { ci, checkRules: RESTART_RULE() })
  await s1.pass()
  expect(ci.restarts).toEqual([])
  expect(writes(s1.fake)).toHaveLength(1)

  const cronCommit: MainCommit = {
    oid: RED_SHA,
    state: `FAILURE`,
    contexts: [{
      context: `ci/woodpecker/cron/nightly`,
      state: `FAILURE`,
      targetUrl: PIPELINE,
    }],
  }
  const s2 = setup([cronCommit, greenCommit()], [], { ci, checkRules: RESTART_RULE() })
  await s2.pass()
  expect(ci.restarts).toEqual([])
  expect(writes(s2.fake)).toHaveLength(1)
})

Deno.test(`#3407 open fix issue skips restarting main, and filing checks existingFix once`, async () => {
  const ci = restartCi()
  const sOpen = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE() })
  openIssue(sOpen.fake, 42, `Red default branch: old failure`)
  await sOpen.pass()
  expect(ci.restarts).toEqual([])
  expect(writes(sOpen.fake)).toEqual([])
  expect(sOpen.store.rows.get(REPO)?.issue).toBe(`${REPO}#42`)

  const ciFile = restartCi(REAL_LOG)
  let openChecks = 0
  const sFile = setup(RED_MAIN, [], {
    ci: ciFile,
    checkRules: RESTART_RULE(),
    github: {
      openIssueByTitle: () => {
        openChecks++
        return Promise.resolve(null)
      },
    },
  })
  await sFile.pass()
  expect(writes(sFile.fake)).toHaveLength(1)
  expect(openChecks).toBe(2) // once per FIX_PREFIX, not repeated in fileFix
})

Deno.test(`#3407 mixed [ci, deploy] workflow pipeline is not restarted`, async () => {
  const ci = emptyCi()
  ci.pipelines.set(`19/1203`, {
    status: `failure`,
    workflows: [
      {
        name: `ci`,
        state: `failure`,
        children: [{ id: 7, name: `check`, state: `failure` }],
      },
      {
        name: `deploy`,
        state: `success`,
        children: [{ id: 8, name: `publish`, state: `success` }],
      },
    ],
  })
  ci.logs.set(`19/1203/7`, NETWORK_LOG)
  const s = setup(RED_MAIN, [], { ci, checkRules: RESTART_RULE() })
  await s.pass()
  expect(ci.restarts).toEqual([])
  expect(writes(s.fake)).toHaveLength(1)
})

const GHA_RUN = `https://github.com/${REPO}/actions/runs/500/job`
const GHA_TEST_URL = `${GHA_RUN}/101`
const GHA_FINAL_URL = `${GHA_RUN}/102`
const GHA_RETRY_URL = `${GHA_RUN}/199`
const GHA_OTHER_RUN_URL = `https://github.com/${REPO}/actions/runs/501/job/102`
const GHA_FIX_SHA = `d`.repeat(40)
const GHA_NEW_JOB_URL = `${GHA_RUN}/103`

const ghaTwoFailures = (): MainCommit[] => [
  {
    oid: RED_SHA,
    state: `FAILURE`,
    contexts: [
      { context: `ci / test`, state: `FAILURE`, targetUrl: GHA_TEST_URL },
      { context: `ci / final`, state: `FAILURE`, targetUrl: GHA_FINAL_URL },
    ],
  },
  greenCommit(),
]

const ghaReplacement = (
  finalState: string,
  finalUrl: string | null = GHA_FINAL_URL,
  extra: MainCommit[`contexts`] = [],
): MainCommit[] => [
  {
    oid: GHA_FIX_SHA,
    state: finalState === `SUCCESS` || finalState === `NEUTRAL` ? `SUCCESS` : finalState,
    contexts: [
      { context: `ci / test`, state: `SUCCESS`, targetUrl: `${GHA_RUN}/201` },
      { context: `ci / final`, state: finalState, targetUrl: finalUrl },
      ...extra,
    ],
  },
  ...ghaTwoFailures(),
]

const ghaClosedIssue = (
  number: number,
  body: string,
  over: Partial<Texted> = {},
): Texted =>
  texted(number, {
    title: `Red default branch: ci / test, ci / final failed at aaaaaaa`,
    body,
    closedAt: new Date(NOW - HOUR).toISOString(),
    ...over,
  })

const ghaRed = (commits: MainCommit[], remembered: FailedCheck[] = []) => {
  const call = readMain({ commits }, remembered)
  if (call.kind !== `red`) throw new Error(`expected red main`)
  return call.red
}

const ghaCheckBody = (
  testUrl = GHA_TEST_URL,
  finalUrl = GHA_FINAL_URL,
  commit = RED_SHA,
) =>
  `## Evidence\n\n- Pipeline: ${testUrl}\n- First red commit: ${commit}\n` +
  `- Newest red commit: ${commit}\n- Failed checks: ci / test, ci / final\n` +
  `- Check: ci / test at ${commit}: ${testUrl}\n` +
  `- Check: ci / final at ${commit}: ${finalUrl}\n`

Deno.test(`#3485 fixBody records exact per-check evidence lines without mentioning main`, () => {
  const red = ghaRed(ghaTwoFailures())
  const body = fixBody(REPO, red)
  expect(body).toContain(`- Pipeline: ${GHA_TEST_URL}`)
  expect(body).toContain(`- First red commit: ${RED_SHA}`)
  expect(body).toContain(`- Newest red commit: ${RED_SHA}`)
  expect(body).toContain(`- Failed checks: ci / test, ci / final`)
  expect(body).toContain(`- Check: ci / test at ${RED_SHA}: ${GHA_TEST_URL}`)
  expect(body).toContain(`- Check: ci / final at ${RED_SHA}: ${GHA_FINAL_URL}`)
  expect(body).toContain(`Refs`)
  expect(body).toContain(`another issue`)
  expect(body).not.toMatch(/\bmain\b/i)
})

Deno.test(`#3485 successive passes defer duplicate repair while pending replacement runs`, async () => {
  let closed: Texted | null = null
  const s = setup(ghaTwoFailures(), [], {
    github: {
      closedIssueTexts: () => Promise.resolve([]),
      issueText: (ref) =>
        closed && ref === `${REPO}#${closed.number}`
          ? Promise.resolve(closed)
          : Promise.reject(new Error(`HTTP 404`)),
    },
  })
  await s.pass()
  expect(writes(s.fake)).toHaveLength(1)
  const filed = writes(s.fake)[0]
  const title = filed[filed.indexOf(`--title`) + 1]
  const body = filed[filed.indexOf(`--body`) + 1]
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(s.store.failed.get(REPO)).toEqual([
    { context: `ci / test`, commit: RED_SHA, url: GHA_TEST_URL },
    { context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL },
  ])

  // Fix merges and closes #1; test passes while final is pending on the new commit.
  closed = texted(1, {
    title,
    body,
    closedAt: new Date(NOW - HOUR).toISOString(),
  })
  s.fake.issues.set(REPO, [])
  openIssue(s.fake, 1, title, `closed`)
  s.fake.mainCommits.set(REPO, ghaReplacement(`PENDING`))

  await s.pass()
  expect(writes(s.fake)).toHaveLength(1)
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(s.store.failed.get(REPO)).toEqual([
    { context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL },
  ])
  expect(body).toContain(`- Check: ci / final at ${RED_SHA}: ${GHA_FINAL_URL}`)

  // Next pass while replacement is still pending keeps the row without filing.
  await s.pass()
  expect(writes(s.fake)).toHaveLength(1)
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(s.store.failed.get(REPO)).toEqual([
    { context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL },
  ])
})

Deno.test(`#3485 green replacement clears the hold and removes the row`, async () => {
  for (const state of [`SUCCESS`, `NEUTRAL`]) {
    const remembered: FailedCheck[] = [
      { context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL },
    ]
    const s = setup(ghaReplacement(state), [row({ pipeline: 0, issue: `${REPO}#1` })], {
      failed: remembered,
      github: byNumber([ghaClosedIssue(1, ghaCheckBody())]),
    })
    openIssue(s.fake, 1, `Red default branch: ci / test, ci / final failed at aaaaaaa`, `closed`)
    await s.pass()
    expect(s.store.rows.has(REPO)).toBe(false)
    expect(writes(s.fake)).toEqual([])
  }
})

Deno.test(`#3485 failed replacement on newer commit files a new repair`, async () => {
  const remembered: FailedCheck[] = [
    { context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL },
  ]
  const s = setup(
    ghaReplacement(`FAILURE`, `${GHA_RUN}/202`),
    [row({ pipeline: 0, issue: `${REPO}#1` })],
    {
      failed: remembered,
      github: byNumber([ghaClosedIssue(1, ghaCheckBody())]),
    },
  )
  openIssue(s.fake, 1, `Red default branch: ci / test, ci / final failed at aaaaaaa`, `closed`)
  await s.pass()
  expect(writes(s.fake)).toHaveLength(1)
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#2`)
})

Deno.test(`#3485 no pending replacement files a new repair`, () => {
  const closed = [ghaClosedIssue(1, ghaCheckBody())]
  const red = ghaRed(ghaTwoFailures(), [
    { context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL },
  ])
  const onlyFinal = { ...red, url: GHA_FINAL_URL, checks: [red.checks[1]], failed: [`ci / final`] }

  // No newer commit at all.
  expect(coveringIssue(onlyFinal, closed, `acme`, NOW, ghaTwoFailures())).toBeNull()

  // Absent on newer commit.
  const absent: MainCommit[] = [
    {
      oid: GHA_FIX_SHA,
      state: `SUCCESS`,
      contexts: [{ context: `ci / test`, state: `SUCCESS`, targetUrl: `${GHA_RUN}/201` }],
    },
    ...ghaTwoFailures(),
  ]
  expect(coveringIssue(onlyFinal, closed, `acme`, NOW, absent)).toBeNull()

  // SKIPPED or CANCELLED on newer commit.
  expect(coveringIssue(onlyFinal, closed, `acme`, NOW, ghaReplacement(`SKIPPED`))).toBeNull()
  expect(coveringIssue(onlyFinal, closed, `acme`, NOW, ghaReplacement(`CANCELLED`))).toBeNull()
})

Deno.test(`#3485 new job failing alongside covered job files a repair`, () => {
  const closed = [ghaClosedIssue(1, ghaCheckBody())]

  // Extra failing job on the same commit.
  const sameCommit = [
    {
      oid: RED_SHA,
      state: `FAILURE`,
      contexts: [
        { context: `ci / test`, state: `FAILURE`, targetUrl: GHA_TEST_URL },
        { context: `ci / final`, state: `FAILURE`, targetUrl: GHA_FINAL_URL },
        { context: `ci / lint`, state: `FAILURE`, targetUrl: GHA_NEW_JOB_URL },
      ],
    },
    greenCommit(),
  ]
  expect(coveringIssue(ghaRed(sameCommit), closed, `acme`, NOW, sameCommit)).toBeNull()

  // Extra failing job on the newer commit while covered job is pending.
  const newerWithLint = ghaReplacement(`PENDING`, GHA_FINAL_URL, [
    { context: `ci / lint`, state: `FAILURE`, targetUrl: GHA_NEW_JOB_URL },
  ])
  expect(coveringIssue(ghaRed(newerWithLint), closed, `acme`, NOW, newerWithLint)).toBeNull()
})

Deno.test(`#3485 retry with new job ID or different workflow run URL does not match`, () => {
  const closed = [ghaClosedIssue(1, ghaCheckBody())]
  const commits = ghaReplacement(`PENDING`)

  const retryRed = {
    ...ghaRed(ghaTwoFailures()),
    url: GHA_RETRY_URL,
    failed: [`ci / final`],
    checks: [{ context: `ci / final`, commit: RED_SHA, url: GHA_RETRY_URL }],
  }
  expect(coveringIssue(retryRed, closed, `acme`, NOW, commits)).toBeNull()

  const otherRunRed = {
    ...ghaRed(ghaTwoFailures()),
    url: GHA_OTHER_RUN_URL,
    failed: [`ci / final`],
    checks: [{ context: `ci / final`, commit: RED_SHA, url: GHA_OTHER_RUN_URL }],
  }
  expect(coveringIssue(otherRunRed, closed, `acme`, NOW, commits)).toBeNull()
})

Deno.test(`#3485 inconclusive evidence files a repair`, () => {
  const commits = ghaReplacement(`PENDING`)
  const red = {
    ...ghaRed(ghaTwoFailures()),
    url: GHA_FINAL_URL,
    failed: [`ci / final`],
    checks: [{ context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL }],
  }

  // No - Check: lines and different - Pipeline:.
  const legacyDiffPipeline = [ghaClosedIssue(1, `- Pipeline: ${GHA_TEST_URL}\n`)]
  expect(coveringIssue(red, legacyDiffPipeline, `acme`, NOW, commits)).toBeNull()

  // Check with null URL cannot match pending replacement.
  const nullUrlRed = {
    ...red,
    url: null,
    checks: [{ context: `ci / final`, commit: RED_SHA, url: null }],
  }
  const closedWithNoLink = [
    ghaClosedIssue(
      1,
      `- Pipeline: ${GHA_TEST_URL}\n- Check: ci / final at ${RED_SHA}: no check named a link\n`,
    ),
  ]
  expect(coveringIssue(nullUrlRed, closedWithNoLink, `acme`, NOW, commits)).toBeNull()
})

Deno.test(`#3485 pending replacement past 24 hours files a repair`, () => {
  const commits = ghaReplacement(`PENDING`)
  const red = {
    ...ghaRed(ghaTwoFailures()),
    url: GHA_FINAL_URL,
    failed: [`ci / final`],
    checks: [{ context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL }],
  }
  const old = [
    ghaClosedIssue(1, ghaCheckBody(), { closedAt: new Date(NOW - 25 * HOUR).toISOString() }),
  ]
  expect(coveringIssue(red, old, `acme`, NOW, commits)).toBeNull()
})

Deno.test(`#3485 owner, title, and exact link prefix/suffix guards apply to pending replacement`, () => {
  const commits = ghaReplacement(`PENDING`)
  const red = {
    ...ghaRed(ghaTwoFailures()),
    url: GHA_FINAL_URL,
    failed: [`ci / final`],
    checks: [{ context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL }],
  }
  expect(
    coveringIssue(
      red,
      [ghaClosedIssue(1, ghaCheckBody(), { author: `stranger` })],
      `acme`,
      NOW,
      commits,
    ),
  ).toBeNull()
  expect(
    coveringIssue(
      red,
      [ghaClosedIssue(1, ghaCheckBody(), { title: `Fix: something` })],
      `acme`,
      NOW,
      commits,
    ),
  ).toBeNull()
  expect(
    coveringIssue(
      red,
      [ghaClosedIssue(1, ghaCheckBody(GHA_TEST_URL, `${GHA_FINAL_URL}0`))],
      `acme`,
      NOW,
      commits,
    ),
  ).toBeNull()
  expect(
    coveringIssue(
      red,
      [ghaClosedIssue(1, ghaCheckBody(GHA_TEST_URL, `${GHA_FINAL_URL} extra`))],
      `acme`,
      NOW,
      commits,
    ),
  ).toBeNull()
})

Deno.test(`#3485 read-by-number path and closed-search fallback both defer while replacement is pending`, async () => {
  const remembered: FailedCheck[] = [
    { context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL },
  ]
  const closed = ghaClosedIssue(9, ghaCheckBody())

  // Read-by-number path (empty closed search).
  const byNum = setup(ghaReplacement(`PENDING`), [row({ pipeline: 0, issue: `${REPO}#9` })], {
    failed: remembered,
    github: byNumber([closed], []),
  })
  openIssue(byNum.fake, 9, `Red default branch: ci / test, ci / final failed at aaaaaaa`, `closed`)
  await byNum.pass()
  expect(writes(byNum.fake)).toEqual([])
  expect(byNum.store.rows.get(REPO)?.issue).toBe(`${REPO}#9`)

  // Closed-search fallback (row has no issue and no recent streaks).
  const bySearch = setup(ghaReplacement(`PENDING`), [row({ pipeline: 0, issue: null })], {
    failed: remembered,
    github: { closedIssueTexts: () => Promise.resolve([closed]) },
  })
  await bySearch.pass()
  expect(writes(bySearch.fake)).toEqual([])
  expect(bySearch.store.rows.get(REPO)?.issue).toBe(`${REPO}#9`)
})

Deno.test(`#3485 EXPECTED state on newer commit counts as pending and defers`, () => {
  const commits = ghaReplacement(`EXPECTED`)
  const red = {
    ...ghaRed(ghaTwoFailures()),
    url: GHA_FINAL_URL,
    failed: [`ci / final`],
    checks: [{ context: `ci / final`, commit: RED_SHA, url: GHA_FINAL_URL }],
  }
  expect(coveringIssue(red, [ghaClosedIssue(7, ghaCheckBody())], `acme`, NOW, commits)?.number)
    .toBe(7)
})
