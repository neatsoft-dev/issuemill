import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { closeNarrowedDetailed, closingComment } from "./narrowed.ts"
import { closeOutIssues, IN_PROGRESS, mergedComment } from "./close-out.ts"
import { ghCli, type GitHub } from "./github.ts"
import { githubHttp } from "./github-http.ts"
import { mergeCleanups, PENDING_CLEANUPS_KEY } from "./merge-cleanup.ts"
import type { PushMarks } from "./trouble-pushes.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const REPO = `acme/shop`
const PR = `${REPO}#40`
const HEAD = `a`.repeat(40)
const BRANCH = `feat/cleanup`
const OWNER = { login: `acme` }

function memoryMarks(): PushMarks & { store: Map<string, string> } {
  const store = new Map<string, string>()
  return {
    store,
    get: (key) => Promise.resolve(store.get(key) ?? null),
    set: (key, value) => {
      store.set(key, value)
      return Promise.resolve()
    },
    clear: (key) => {
      store.delete(key)
      return Promise.resolve()
    },
  }
}

function mergedView(over: Record<string, unknown> = {}) {
  return {
    title: `PR 40`,
    author: OWNER,
    state: `MERGED`,
    body: `Narrows #5 to its first step.`,
    comments: [],
    headRefOid: HEAD,
    isDraft: false,
    mergeable: `UNKNOWN`,
    mergeStateStatus: `CLEAN`,
    baseRefName: `main`,
    headRefName: BRANCH,
    isCrossRepository: false,
    statusCheckRollup: [],
    closingIssuesReferences: [],
    ...over,
  }
}

function openIssue(fake: FakeGh, n: number, labels: string[] = [IN_PROGRESS], login = `acme`) {
  const view = fake.view(issue(n), REPO)
  view.labels = labels.map((name) => ({ name }))
  view.author = { login }
  fake.views.set(`${REPO}#${n}`, view)
  return view
}

function issueWrites(fake: FakeGh) {
  return fake.calls.filter((argv) =>
    argv[1] === `issue` && [`comment`, `close`, `edit`].includes(argv[2])
  )
}

Deno.test(`GraphQL exhausted after merge before comment persists, cleans checkout, skips before reset, and finishes after restart`, async () => {
  const home = `/tmp/fake-home`
  const main = `${home}/shop`
  const tree = `${home}/worktrees/shop/feat-cleanup`
  const head = HEAD

  const fake = fakeGh()
  openIssue(fake, 1)
  fake.mergeViews.set(PR, mergedView({ headRefOid: head, body: `Closes #1.` }))
  const marks = memoryMarks()
  let nowMs = Date.parse(`2027-01-02T10:00:00Z`)
  let resetAt = 0

  const firstGithub = ghCli(async (argv, options) => {
    if (argv[1] === `issue` && argv[2] === `comment`) {
      resetAt = nowMs + 10 * 60_000
      throw new Error(`GraphQL rate limit exceeded`)
    }
    return await fake.exec(argv, options)
  })

  const first = mergeCleanups({
    github: firstGithub,
    marks,
    graphqlReset: () => resetAt,
    now: () => new Date(nowMs),
  })

  const checkouts = {
    exec: (argv: string[]) => {
      const ok = (stdout = ``) => Promise.resolve({ success: true, stdout, stderr: ``, code: 0 })
      if (argv.includes(`worktree`) && argv.includes(`list`)) {
        return ok(
          `worktree ${main}\nHEAD ${head}\nbranch refs/heads/main\n\n` +
            `worktree ${tree}\nHEAD ${head}\nbranch refs/heads/${BRANCH}\n`,
        )
      }
      if (argv.includes(`rev-parse`)) return ok(`${head}\n`)
      return ok()
    },
    home,
    active: () => Promise.resolve([]),
  }

  const lines = await first.finish(
    { pr: PR, head, branch: BRANCH, issues: [`${REPO}#1`], builtFor: null, body: `Closes #1.` },
    checkouts,
  )
  expect(lines.some((l) => l.includes(`removed the worktree ${tree}`))).toBe(true)
  expect(lines.some((l) =>
    l.includes(`cleanup pending (commentIssue failed on ${REPO}#1)`) &&
    l.includes(`retry at ${new Date(resetAt).toISOString()}`)
  )).toBe(true)
  expect(marks.store.has(PENDING_CLEANUPS_KEY)).toBe(true)

  // Simulated restart: fresh instance loading from the same PushMarks.
  fake.calls.length = 0
  const second = mergeCleanups({
    github: ghCli(fake.exec),
    marks,
    graphqlReset: () => resetAt,
    now: () => new Date(nowMs),
  })
  await second.load()
  expect(second.nextRetryAt()).toBe(resetAt)

  // Before reset: zero GitHub requests.
  nowMs += 5 * 60_000
  expect(await second.resume()).toEqual([])
  expect(fake.calls).toEqual([])

  // After reset: rechecks merged PR and posts the missing comment once without removing label again.
  nowMs = resetAt
  const resumed = await second.resume()
  expect(resumed).toContain(`commented the merge on ${REPO}#1`)
  expect(marks.store.has(PENDING_CLEANUPS_KEY)).toBe(false)
  expect(second.nextRetryAt()).toBe(0)
  expect(issueWrites(fake)).toEqual([
    [`gh`, `issue`, `comment`, `1`, `--repo`, REPO, `--body`, mergedComment(PR)],
  ])
})

Deno.test(`lost response on long comment thread (>100 comments across 2 GraphQL pages via githubHttp) posts no duplicate`, async () => {
  const comment = mergedComment(PR)
  const page1Nodes = Array.from({ length: 100 }, (_, i) => ({
    author: { __typename: `User`, login: `other` },
    body: `noise ${i}`,
    createdAt: `2027-01-01T00:00:00Z`,
  }))
  const page2Nodes = [
    {
      author: { __typename: `User`, login: `acme`, id: `U_123` },
      body: `${comment}\r\n\r\nExtra detail`,
      createdAt: `2027-01-02T00:00:00Z`,
    },
  ]
  const requests: { after: string | null }[] = []
  const fakeFetch: typeof fetch = (_input, init) => {
    const body = JSON.parse(String(init?.body ?? `{}`))
    if (String(body.query ?? ``).includes(`pullRequest(number:`)) {
      return Promise.resolve(Response.json({
        data: {
          repository: {
            item: {
              author: { __typename: `User`, login: `acme`, id: `U_123` },
              state: `MERGED`,
              headRefOid: HEAD,
              title: `PR 40`,
              isDraft: false,
              mergeable: `UNKNOWN`,
              mergeStateStatus: `CLEAN`,
              comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
              statusCheckRollup: {
                nodes: [{ commit: { oid: HEAD, statusCheckRollup: null } }],
              },
              body: `Closes #1.`,
              baseRefName: `main`,
              baseRefOid: HEAD,
              headRefName: BRANCH,
              isCrossRepository: false,
              closingIssuesReferences: {
                nodes: [],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
              labels: { nodes: [] },
            },
          },
        },
      }))
    }
    const after = body.variables?.after ?? null
    if (String(body.query ?? ``).includes(`issueOrPullRequest`)) requests.push({ after })
    if (after === null) {
      return Promise.resolve(Response.json({
        data: {
          repository: {
            item: {
              number: 1,
              title: `issue 1`,
              body: `Issue body`,
              state: `OPEN`,
              url: `https://github.com/${REPO}/issues/1`,
              author: { __typename: `User`, login: `acme`, id: `U_123` },
              labels: { nodes: [] },
              milestone: null,
              createdAt: `2027-01-01T00:00:00Z`,
              updatedAt: `2027-01-01T00:00:00Z`,
              comments: {
                nodes: page1Nodes,
                pageInfo: { hasNextPage: true, endCursor: `cursor-100` },
              },
            },
          },
        },
      }))
    }
    return Promise.resolve(Response.json({
      data: {
        repository: {
          item: {
            comments: {
              nodes: page2Nodes,
              pageInfo: { hasNextPage: false, endCursor: `cursor-101` },
            },
          },
        },
      },
    }))
  }

  const fake = fakeGh()
  fake.mergeViews.set(PR, mergedView({ body: `Closes #1.` }))
  const exec = githubHttp(fake.exec, { token: `tok`, fetch: fakeFetch })
  const github = ghCli(exec)
  const marks = memoryMarks()
  const nowMs = Date.parse(`2027-01-02T10:00:00Z`)
  await marks.set(
    PENDING_CLEANUPS_KEY,
    JSON.stringify([{
      pr: PR,
      head: HEAD,
      ordinary: [`${REPO}#1`],
      narrowed: null,
      nextRetryAt: nowMs,
      operation: `commentIssue`,
    }]),
  )

  const runner = mergeCleanups({ github, marks, now: () => new Date(nowMs) })
  const lines = await runner.resume()

  expect(lines).toEqual([])
  expect(requests).toEqual([{ after: null }, { after: `cursor-100` }])
  expect(issueWrites(fake)).toEqual([])
  expect(marks.store.has(PENDING_CLEANUPS_KEY)).toBe(false)
})

Deno.test(`partial progress across multiple ordinary issues skips completed writes and finishes remaining`, async () => {
  const fake = fakeGh()
  openIssue(fake, 1)
  openIssue(fake, 2)
  openIssue(fake, 3)
  fake.mergeViews.set(PR, mergedView({ body: `Closes #1, #2, #3.` }))
  const marks = memoryMarks()
  let nowMs = Date.parse(`2027-01-02T10:00:00Z`)
  let resetAt = 0

  const failingGithub = ghCli(async (argv, options) => {
    if (argv[1] === `issue` && argv[2] === `comment` && argv[3] === `2`) {
      resetAt = nowMs + 60_000
      throw new Error(`quota exhausted`)
    }
    return await fake.exec(argv, options)
  })

  const first = mergeCleanups({
    github: failingGithub,
    marks,
    graphqlReset: () => resetAt,
    now: () => new Date(nowMs),
  })
  await first.finish(
    {
      pr: PR,
      head: HEAD,
      branch: BRANCH,
      issues: [`${REPO}#1`, `${REPO}#2`, `${REPO}#3`],
      builtFor: null,
      body: `Closes #1, #2, #3.`,
    },
    null,
  )

  // #1 got label removed + comment; #2 got label removed then failed comment; #3 untouched.
  expect(fake.views.get(`${REPO}#1`)!.labels).toEqual([])
  expect(fake.views.get(`${REPO}#2`)!.labels).toEqual([])
  expect(fake.views.get(`${REPO}#3`)!.labels).toEqual([{ name: IN_PROGRESS }])

  const stored = JSON.parse(marks.store.get(PENDING_CLEANUPS_KEY)!)
  expect(stored[0].ordinary).toEqual([`${REPO}#2`, `${REPO}#3`])

  fake.calls.length = 0
  nowMs = resetAt
  const second = mergeCleanups({
    github: ghCli(fake.exec),
    marks,
    graphqlReset: () => resetAt,
    now: () => new Date(nowMs),
  })
  await second.resume()

  expect(issueWrites(fake)).toEqual([
    [`gh`, `issue`, `comment`, `2`, `--repo`, REPO, `--body`, mergedComment(PR)],
    [`gh`, `issue`, `edit`, `3`, `-R`, REPO, `--remove-label`, IN_PROGRESS],
    [`gh`, `issue`, `comment`, `3`, `--repo`, REPO, `--body`, mergedComment(PR)],
  ])
  expect(marks.store.has(PENDING_CLEANUPS_KEY)).toBe(false)
})

Deno.test(`narrowed cleanup exhausted after commentIssue skips comment on retry and closes issue`, async () => {
  const fake = fakeGh()
  openIssue(fake, 5, [])
  fake.stepHits.set(REPO, [{ number: 6, body: `Step of #5`, author: OWNER }])
  fake.mergeViews.set(PR, mergedView({ body: `Narrows #5.` }))
  const marks = memoryMarks()
  let nowMs = Date.parse(`2027-01-02T10:00:00Z`)
  let resetAt = 0

  const failingGithub = ghCli(async (argv, options) => {
    if (argv[1] === `issue` && argv[2] === `close` && argv[3] === `5`) {
      resetAt = nowMs + 60_000
      throw new Error(`quota exhausted`)
    }
    return await fake.exec(argv, options)
  })

  const runner = mergeCleanups({
    github: failingGithub,
    marks,
    graphqlReset: () => resetAt,
    now: () => new Date(nowMs),
  })
  const lines = await runner.finish(
    { pr: PR, head: HEAD, branch: BRANCH, issues: [], builtFor: `${REPO}#5`, body: `Narrows #5.` },
    null,
  )
  expect(lines.some((l) => l.includes(`closeIssue failed on ${REPO}#5`))).toBe(true)

  fake.calls.length = 0
  nowMs = resetAt
  const resumed = mergeCleanups({
    github: ghCli(fake.exec),
    marks,
    graphqlReset: () => resetAt,
    now: () => new Date(nowMs),
  })
  await resumed.resume()

  expect(issueWrites(fake)).toEqual([
    [`gh`, `issue`, `close`, `5`, `-R`, REPO, `--reason`, `completed`],
  ])
  expect(marks.store.has(PENDING_CLEANUPS_KEY)).toBe(false)
})

Deno.test(`narrowed cleanup lost response on closeIssue sees already CLOSED and makes no writes`, async () => {
  const fake = fakeGh()
  openIssue(fake, 5, [])
  fake.stepHits.set(REPO, [{ number: 6, body: `Step of #5`, author: OWNER }])
  fake.mergeViews.set(PR, mergedView({ body: `Narrows #5.` }))
  const marks = memoryMarks()
  let nowMs = Date.parse(`2027-01-02T10:00:00Z`)

  const lostClose = ghCli(async (argv, options) => {
    const res = await fake.exec(argv, options)
    if (argv[1] === `issue` && argv[2] === `close`) throw new Error(`lost response`)
    return res
  })

  const runner = mergeCleanups({
    github: lostClose,
    marks,
    now: () => new Date(nowMs),
    retryDelayMs: 30_000,
  })
  await runner.finish(
    { pr: PR, head: HEAD, branch: BRANCH, issues: [], builtFor: `${REPO}#5`, body: `Narrows #5.` },
    null,
  )
  expect(fake.views.get(`${REPO}#5`)!.state).toBe(`CLOSED`)

  fake.calls.length = 0
  nowMs += 30_000
  const resumed = mergeCleanups({
    github: ghCli(fake.exec),
    marks,
    now: () => new Date(nowMs),
  })
  await resumed.resume()

  expect(issueWrites(fake)).toEqual([])
  expect(marks.store.has(PENDING_CLEANUPS_KEY)).toBe(false)
})

for (const op of [`repoName`, `stepIssues`] as const) {
  Deno.test(`narrowed cleanup fails closed when ${op} fails and records operation`, async () => {
    const fake = fakeGh()
    openIssue(fake, 5, [])
    fake.stepHits.set(REPO, [{ number: 6, body: `Step of #5`, author: OWNER }])
    const github = ghCli(fake.exec)
    const wrapped: Pick<
      GitHub,
      `viewIssue` | `repoName` | `stepIssues` | `commentIssue` | `closeIssue`
    > = {
      ...github,
      repoName: op === `repoName`
        ? () => Promise.reject(new Error(`repo read failed`))
        : github.repoName,
      stepIssues: op === `stepIssues`
        ? () => Promise.reject(new Error(`search failed`))
        : github.stepIssues,
    }
    const result = await closeNarrowedDetailed(wrapped, PR, `${REPO}#5`, `Narrows #5.`)
    expect(result.done).toBe(false)
    expect(result.failure?.operation).toBe(op)
    expect(issueWrites(fake)).toEqual([])
  })
}

Deno.test(`resume recheck holds entry without writes when mergeView fails`, async () => {
  const fake = fakeGh()
  openIssue(fake, 1)
  fake.failing.add(`view ${PR}`)
  const marks = memoryMarks()
  const nowMs = Date.parse(`2027-01-02T10:00:00Z`)
  await marks.set(
    PENDING_CLEANUPS_KEY,
    JSON.stringify([{
      pr: PR,
      head: HEAD,
      ordinary: [`${REPO}#1`],
      narrowed: null,
      nextRetryAt: nowMs,
      operation: `commentIssue`,
    }]),
  )

  const runner = mergeCleanups({
    github: ghCli(fake.exec),
    marks,
    now: () => new Date(nowMs),
    retryDelayMs: 60_000,
  })
  const lines = await runner.resume()
  expect(lines[0]).toContain(`mergeView failed`)
  expect(lines[0]).toContain(`retry at ${new Date(nowMs + 60_000).toISOString()}`)
  expect(issueWrites(fake)).toEqual([])
  const saved = JSON.parse(marks.store.get(PENDING_CLEANUPS_KEY)!)
  expect(saved[0].operation).toBe(`mergeView`)
  expect(saved[0].nextRetryAt).toBe(nowMs + 60_000)
})

for (
  const [label, view] of [
    [`PR is OPEN`, mergedView({ state: `OPEN` })],
    [`headRefOid mismatch`, mergedView({ headRefOid: `b`.repeat(40) })],
    [`outside PR author`, mergedView({ author: { login: `stranger` } })],
    [`unreadable PR author`, mergedView({ author: null })],
  ] as const
) {
  Deno.test(`resume recheck drops entry with 0 writes when ${label}`, async () => {
    const fake = fakeGh()
    openIssue(fake, 1)
    fake.mergeViews.set(PR, view)
    const marks = memoryMarks()
    const nowMs = Date.parse(`2027-01-02T10:00:00Z`)
    await marks.set(
      PENDING_CLEANUPS_KEY,
      JSON.stringify([{
        pr: PR,
        head: HEAD,
        ordinary: [`${REPO}#1`],
        narrowed: null,
        nextRetryAt: nowMs,
        operation: `commentIssue`,
      }]),
    )
    const runner = mergeCleanups({ github: ghCli(fake.exec), marks, now: () => new Date(nowMs) })
    const lines = await runner.resume()
    expect(lines[0]).toContain(`cleanup dropped`)
    expect(issueWrites(fake)).toEqual([])
    expect(marks.store.has(PENDING_CLEANUPS_KEY)).toBe(false)
  })
}

Deno.test(`outside-author issue is skipped and not retried while owner issue finishes`, async () => {
  const fake = fakeGh()
  openIssue(fake, 1, [IN_PROGRESS], `stranger`)
  openIssue(fake, 2, [IN_PROGRESS], `acme`)
  const result = await closeOutIssues(ghCli(fake.exec), PR, [`${REPO}#1`, `${REPO}#2`])
  expect(result.remaining).toEqual([])
  expect(result.failure).toBeNull()
  expect(result.lines).toContain(`${REPO}#1 not closed out: outside author`)
  expect(result.lines).toContain(`commented the merge on ${REPO}#2`)
  expect(fake.views.get(`${REPO}#1`)!.labels).toEqual([{ name: IN_PROGRESS }])
})

Deno.test(`corrupt JSON in PushMarks fails safely without throwing`, async () => {
  const fake = fakeGh()
  const marks = memoryMarks()
  await marks.set(PENDING_CLEANUPS_KEY, `{not-json`)
  const runner = mergeCleanups({
    github: ghCli(fake.exec),
    marks,
    now: () => new Date(`2027-01-02T10:00:00Z`),
  })
  await runner.load()
  const lines = await runner.resume()
  expect(lines[0]).toContain(`corrupt JSON`)
  expect(fake.calls).toEqual([])
})

Deno.test(`closeNarrowedDetailed treats CRLF comment body as already posted`, async () => {
  const fake = fakeGh()
  const view = openIssue(fake, 5, [])
  view.comments = [{ author: OWNER, body: `${closingComment(PR).replace(`\n`, `\r\n`)}\r\n` }]
  fake.stepHits.set(REPO, [{ number: 6, body: `Step of #5`, author: OWNER }])
  const result = await closeNarrowedDetailed(ghCli(fake.exec), PR, `${REPO}#5`, `Narrows #5.`)
  expect(result.done).toBe(true)
  expect(issueWrites(fake)).toEqual([
    [`gh`, `issue`, `close`, `5`, `-R`, REPO, `--reason`, `completed`],
  ])
})

Deno.test(`concurrent finish() calls for different PRs preserve both entries`, async () => {
  const fake = fakeGh()
  openIssue(fake, 1)
  openIssue(fake, 2)
  const store = new Map<string, string>()
  let releaseGets!: () => void
  const getsGate = new Promise<void>((resolve) => {
    releaseGets = resolve
  })
  let getCount = 0

  const marks: PushMarks = {
    async get(key) {
      const value = store.get(key) ?? null
      getCount += 1
      if (getCount === 1) {
        // Yield after reading so an unserialized second caller reads the same stale snapshot.
        const timer = setTimeout(releaseGets, 20)
        await getsGate
        clearTimeout(timer)
      } else {
        releaseGets()
      }
      return value
    },
    set(key, value) {
      store.set(key, value)
      return Promise.resolve()
    },
    clear(key) {
      store.delete(key)
      return Promise.resolve()
    },
  }

  const failingGithub = ghCli(async (argv, options) => {
    if (argv[1] === `issue` && argv[2] === `comment`) {
      throw new Error(`quota exhausted`)
    }
    return await fake.exec(argv, options)
  })

  const runner = mergeCleanups({
    github: failingGithub,
    marks,
    now: () => new Date(`2027-01-02T10:00:00Z`),
  })

  await Promise.all([
    runner.finish(
      {
        pr: `${REPO}#10`,
        head: HEAD,
        branch: `feat/10`,
        issues: [`${REPO}#1`],
        builtFor: null,
        body: `Closes #1.`,
      },
      null,
    ),
    runner.finish(
      {
        pr: `${REPO}#20`,
        head: HEAD,
        branch: `feat/20`,
        issues: [`${REPO}#2`],
        builtFor: null,
        body: `Closes #2.`,
      },
      null,
    ),
  ])

  const saved = JSON.parse(store.get(PENDING_CLEANUPS_KEY) ?? `[]`) as { pr: string }[]
  expect(saved.map((e) => e.pr).sort()).toEqual([`${REPO}#10`, `${REPO}#20`])
})

Deno.test(`finish() during in-flight resume() keeps the new entry when resume() finishes`, async () => {
  const pr10 = `${REPO}#10`
  const pr20 = `${REPO}#20`
  const fake = fakeGh()
  openIssue(fake, 1)
  openIssue(fake, 2)
  fake.mergeViews.set(pr10, mergedView({ body: `Closes #1.` }))

  const marks = memoryMarks()
  const nowMs = Date.parse(`2027-01-02T10:00:00Z`)
  await marks.set(
    PENDING_CLEANUPS_KEY,
    JSON.stringify([{
      pr: pr10,
      head: HEAD,
      ordinary: [`${REPO}#1`],
      narrowed: null,
      nextRetryAt: nowMs,
      operation: `commentIssue`,
    }]),
  )

  let enteredMergeView!: () => void
  const mergeViewStarted = new Promise<void>((resolve) => {
    enteredMergeView = resolve
  })
  let releaseMergeView!: () => void
  const mergeViewGate = new Promise<void>((resolve) => {
    releaseMergeView = resolve
  })

  const github = ghCli(async (argv, options) => {
    if (argv[1] === `issue` && argv[2] === `comment` && argv[3] === `2`) {
      throw new Error(`quota exhausted`)
    }
    return await fake.exec(argv, options)
  })
  const wrapped: MergeCleanupDepsGithub = {
    ...github,
    async mergeView(pr) {
      if (pr === pr10) {
        enteredMergeView()
        await mergeViewGate
      }
      return await github.mergeView(pr)
    },
  }

  const runner = mergeCleanups({
    github: wrapped,
    marks,
    now: () => new Date(nowMs),
  })

  const resumePromise = runner.resume()
  await mergeViewStarted

  const finishLines = await runner.finish(
    {
      pr: pr20,
      head: HEAD,
      branch: `feat/20`,
      issues: [`${REPO}#2`],
      builtFor: null,
      body: `Closes #2.`,
    },
    null,
  )
  expect(finishLines.some((l) => l.includes(`cleanup pending`))).toBe(true)

  releaseMergeView()
  await resumePromise

  const saved = JSON.parse(marks.store.get(PENDING_CLEANUPS_KEY) ?? `[]`) as { pr: string }[]
  expect(saved.map((e) => e.pr)).toEqual([pr20])
})

type MergeCleanupDepsGithub = Pick<
  GitHub,
  | `mergeView`
  | `viewIssue`
  | `removeLabel`
  | `commentIssue`
  | `repoName`
  | `stepIssues`
  | `closeIssue`
>

Deno.test(`finish() on corrupt JSON logs not saved, keeps cached nextRetryAt, and preserves store`, async () => {
  const fake = fakeGh()
  openIssue(fake, 1)
  const marks = memoryMarks()
  const nowMs = Date.parse(`2027-01-02T10:00:00Z`)
  const retryAt = nowMs + 120_000
  await marks.set(
    PENDING_CLEANUPS_KEY,
    JSON.stringify([{
      pr: `${REPO}#10`,
      head: HEAD,
      ordinary: [`${REPO}#1`],
      narrowed: null,
      nextRetryAt: retryAt,
      operation: `commentIssue`,
    }]),
  )

  const failingGithub = ghCli(async (argv, options) => {
    if (argv[1] === `issue` && argv[2] === `comment`) {
      throw new Error(`quota exhausted`)
    }
    return await fake.exec(argv, options)
  })
  const runner = mergeCleanups({
    github: failingGithub,
    marks,
    now: () => new Date(nowMs),
  })
  await runner.load()
  expect(runner.nextRetryAt()).toBe(retryAt)

  await marks.set(PENDING_CLEANUPS_KEY, `{corrupt`)
  const lines = await runner.finish(
    {
      pr: PR,
      head: HEAD,
      branch: BRANCH,
      issues: [`${REPO}#1`],
      builtFor: null,
      body: `Closes #1.`,
    },
    null,
  )

  expect(lines.some((l) => l.includes(`not saved`))).toBe(true)
  expect(lines.some((l) => l.includes(`cleanup pending`))).toBe(false)
  expect(runner.nextRetryAt()).toBe(retryAt)
  expect(marks.store.get(PENDING_CLEANUPS_KEY)).toBe(`{corrupt`)
})
