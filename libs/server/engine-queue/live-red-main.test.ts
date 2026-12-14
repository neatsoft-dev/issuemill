import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type Push, PushKind, type PushOutcome } from "@server/engine-pushes/push.ts"
import { ghCli, type MainCommit } from "./github.ts"
import {
  FIX_LABELS,
  liveRedMains,
  type LiveRedRow,
  readMain,
  type RedStore,
} from "./live-red-main.ts"
import { canceled, deciding } from "./merge-green.ts"
import { redMainTitle } from "./red-main.ts"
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

/** A store over a map, so each test sees the rows a pass left. */
function memoryStore(rows: LiveRedRow[] = []): RedStore & { rows: Map<string, LiveRedRow> } {
  const map = new Map(rows.map((row) => [row.repo, { ...row }]))
  const update = (repo: string, change: Partial<LiveRedRow>) => {
    const row = map.get(repo)
    if (row) map.set(repo, { ...row, ...change })
    return Promise.resolve()
  }
  return {
    rows: map,
    read: (repo) => Promise.resolve(map.has(repo) ? { ...map.get(repo)! } : null),
    claim(main) {
      if (!map.has(main.repo)) map.set(main.repo, { ...main, pushed: false })
      return Promise.resolve()
    },
    setIssue: (repo, issue) => update(repo, { issue }),
    markPushed: (repo) => update(repo, { pushed: true }),
    remove(repo) {
      map.delete(repo)
      return Promise.resolve()
    },
  }
}

interface Setup {
  fake: FakeGh
  store: ReturnType<typeof memoryStore>
  pushes: Push[]
  log: string[]
  pass(): Promise<void>
}

/** A pass over {@link REPO} with `main`'s commits and the store's `rows`. */
function setup(
  main: MainCommit[] | null,
  rows: LiveRedRow[] = [],
  over: { paused?: string | null; push?: PushOutcome } = {},
): Setup {
  const fake = fakeGh()
  fake.issues.set(REPO, [])
  if (main) fake.mainCommits.set(REPO, main)
  const store = memoryStore(rows)
  const pushes: Push[] = []
  const log: string[] = []
  return {
    fake,
    store,
    pushes,
    log,
    pass: () =>
      liveRedMains({
        github: ghCli(fake.exec),
        store,
        push(push) {
          pushes.push(push)
          return Promise.resolve(over.push ?? { sent: true, detail: `sent to the test topic` })
        },
        paused: () => Promise.resolve(over.paused ?? null),
        repos: () => Promise.resolve([REPO]),
        log: (line) => log.push(line),
      }),
  }
}

const row = (over: Partial<LiveRedRow> = {}): LiveRedRow => ({
  repo: REPO,
  pipeline: 1203,
  issue: null,
  pushed: true,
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
}

Deno.test(`a red main names its failed push pipeline, the first red commit and failed statuses`, () => {
  expect(readMain({ commits: RED_MAIN })).toEqual({
    kind: `red`,
    red: {
      commit: RED_SHA,
      firstRed: OLDER_RED,
      pipeline: 1203,
      url: PIPELINE,
      failed: [`ci/woodpecker/push/ci`],
    },
  })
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
    red: { commit: RED_SHA, firstRed: RED_SHA, pipeline: 0, url: ACTIONS_JOB, failed: [`test`] },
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
    pipeline: 1203,
    url: PIPELINE,
    failed: [`ci/woodpecker/push/ci`],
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

Deno.test(`a red main with no new row claims one, adopts the open fix issue and pushes once`, async () => {
  const s = setup(RED_MAIN)
  openIssue(s.fake, 40, `Red main: ci fails on the push pipeline`)
  await s.pass()
  expect([...s.store.rows.values()]).toEqual([
    row({ issue: `${REPO}#40`, pushed: true }),
  ])
  expect(writes(s.fake)).toEqual([])
  expect(s.pushes).toEqual([{
    kind: PushKind.Urgent,
    title: redMainTitle(REPO),
    body: `main of ${REPO} is red at aaaaaaa: ${PIPELINE}; fix issue ${REPO}#40`,
  }])
})

Deno.test(`a red main with no row and no fix issue files one with its labels and pushes once`, async () => {
  const s = setup(RED_MAIN)
  await s.pass()
  expect([...s.store.rows.values()]).toEqual([row({ issue: `${REPO}#1`, pushed: true })])
  const [create] = writes(s.fake)
  expect(create.slice(0, 7)).toEqual([
    `gh`,
    `issue`,
    `create`,
    `-R`,
    REPO,
    `--title`,
    `Red main: ci/woodpecker/push/ci failed on main at aaaaaaa`,
  ])
  const body = create[create.indexOf(`--body`) + 1]
  expect(body.startsWith(`<!-- agent -->\n## In short`)).toBe(true)
  for (const part of [`## Why it matters`, `## What I suggest`, `## Done when`, `<details>`]) {
    expect(body).toContain(part)
  }
  expect(body).toContain(PIPELINE)
  expect(body).toContain(`First red commit: ${OLDER_RED}`)
  expect(body).toContain(`Failed checks: ci/woodpecker/push/ci`)
  expect(create.slice(create.indexOf(`--body`) + 2)).toEqual(
    FIX_LABELS.flatMap((label) => [`--label`, label]),
  )
  expect(s.pushes.length).toBe(1)
})

Deno.test(`a repository missing a label still gets its fix issue, without labels`, async () => {
  const s = setup(RED_MAIN)
  s.fake.missingLabels.add(`p1-critical`)
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(writes(s.fake).map((call) => call.includes(`--label`))).toEqual([true, false])
})

Deno.test(`a red streak already recorded with an open fix issue files nothing and pushes nothing`, async () => {
  const s = setup(RED_MAIN, [row({ issue: `${REPO}#40` })])
  openIssue(s.fake, 40, `Red main: x`)
  await s.pass()
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#40` }))
  expect(writes(s.fake)).toEqual([])
  expect(s.pushes).toEqual([])
})

Deno.test(`two passes on one red streak file one issue and send one push`, async () => {
  const s = setup(RED_MAIN)
  await s.pass()
  await s.pass()
  expect(writes(s.fake).length).toBe(1)
  expect(s.pushes.length).toBe(1)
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
  expect(s.store.rows.get(REPO)).toEqual(row({ issue: null, pushed: true }))
  expect(s.log).toContainEqual(
    `red-main: fix issue for main of ${REPO} not filed: gh issue create failed: GitHub refused the create`,
  )
  expect(s.pushes.map((push) => push.body)).toEqual([
    `main of ${REPO} is red at aaaaaaa: ${PIPELINE}; no fix issue yet`,
  ])
  s.fake.refused.delete(`create ${REPO}`)
  await s.pass()
  expect(s.store.rows.get(REPO)?.issue).toBe(`${REPO}#1`)
  expect(s.pushes.length).toBe(1)
})

Deno.test(`a push that did not go out is tried again on the next pass`, async () => {
  const s = setup(RED_MAIN, [], { push: { sent: false, detail: `no topic` } })
  await s.pass()
  await s.pass()
  expect(s.store.rows.get(REPO)?.pushed).toBe(false)
  expect(s.pushes.length).toBe(2)
  expect(writes(s.fake).length).toBe(1)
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
  expect(s.log[2]).toContain(`red-main: main of ${REPO} is green again at`)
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
      [null, `main could not be read: gh api graphql failed: HTTP 502`],
      [[running], `no commit of main has finished checks`],
    ] as const
  ) {
    const s = setup(main ? [...main] : null, [row({ issue: `${REPO}#40` })])
    await s.pass()
    expect(s.store.rows.get(REPO)).toEqual(row({ issue: `${REPO}#40` }))
    expect(writes(s.fake)).toEqual([])
    expect(s.pushes).toEqual([])
    expect(s.log).toEqual([`red-main: main of ${REPO} not checked: ${why}`])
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
