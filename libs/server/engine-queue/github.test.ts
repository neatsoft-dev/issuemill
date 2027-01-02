import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { FakeTime } from "@std/testing/time"
import { install } from "@server/engine-settings/install.ts"
import { ORIGIN_LABELS, originLabel } from "./issue-origin.ts"
import {
  CLOSURE_JQ,
  ghCli,
  ISSUES_MAX,
  type MainCommit,
  MAX_CONTEXT_PAGES,
  PENDING_PULLS_MAX,
  PULL_BODY_JQ,
  READ_POOL,
  REPO_IDENTITY_JQ,
  WAITING_ISSUES_LIMIT,
} from "./github.ts"
import { failureCategory } from "./failure.ts"
import { restAllowance } from "./github-rest.ts"
import { type FakeDelivery, type FakeGh, fakeGh, fakeRepoId } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const REF = `acme/shop#3`

Deno.test(`only the failed push delivery of the tag and its commit is redelivered`, async () => {
  const commit = `a`.repeat(40)
  const push: FakeDelivery = {
    id: `1`,
    event: `push`,
    action: ``,
    status_code: 502,
    number: 0,
    sha: commit,
    tag: `v1.0.0`,
  }
  const others: FakeDelivery[] = [
    { ...push, id: `2`, tag: `v1.0.1` },
    { ...push, id: `3`, sha: `b`.repeat(40) },
    { ...push, id: `4`, tag: undefined, branch: `v1.0.0` },
    { ...push, id: `5`, event: `pull_request`, action: `opened` },
    { ...push, id: `6`, status_code: 200 },
  ]
  const fake = fakeGh()
  const hook = `https://ci.example.com/api/hook?access_token=x`
  const hooks = [
    { id: 1, url: `https://example.com/hook`, deliveries: [{ ...push, id: `7` }] },
    { id: 2, url: hook, deliveries: others },
  ]
  fake.hooks.set(`acme/shop`, hooks)
  const github = ghCli(fake.exec)
  await github.redeliverTag(`acme/shop`, `v1.0.0`, commit)
  expect(fake.redelivered).toEqual([])
  hooks[1].deliveries = [...others, push]
  await github.redeliverTag(`acme/shop`, `v1.0.0`, commit)
  expect(fake.redelivered).toEqual([`1`])
})

Deno.test(`#3267 the latest reopen counts only on a readable open issue`, async () => {
  const createdAt = `2026-11-12T04:59:59Z`
  const open = { state: `OPEN`, timelineItems: { nodes: [{ createdAt }] } }
  const data = {
    r0: { issue: open },
    r1: { issue: { ...open, state: `CLOSED` } },
    r2: { issue: { ...open, timelineItems: { nodes: [] } } },
    r3: { issue: { ...open, timelineItems: { nodes: [{ createdAt: `bad` }] } } },
    r4: { issue: null },
    r5: { issue: open },
  }
  const github = ghCli((argv) => {
    expect(argv[4]).toContain(`timelineItems(itemTypes: [REOPENED_EVENT], last: 1)`)
    const stdout = JSON.stringify({ data, errors: [{ path: [`r5`, `issue`] }] })
    return Promise.resolve({ success: false, code: 1, stdout, stderr: `` })
  })
  const refs = Object.keys(data).map((_, i) => `acme/shop#${i + 1}`)
  const events = await github.latestReopens(refs)
  expect([...events.values()]).toEqual([
    Date.parse(createdAt),
    null,
    null,
    expect.any(Error),
    expect.any(Error),
    expect.any(Error),
  ])
})

function setup(): { fake: FakeGh; github: ReturnType<typeof ghCli> } {
  const fake = fakeGh()
  return { fake, github: ghCli(fake.exec) }
}

const BLOCKER = {
  id: 7001,
  number: 9,
  state: `closed`,
  title: `The base`,
  repository_url: `https://api.github.com/repos/acme/seed`,
}

Deno.test(`linkBlockedBy posts a missing link with the blocker's numeric id`, async () => {
  const { fake, github } = setup()
  fake.restIssues.set(`acme/seed#9`, BLOCKER)
  expect(await github.linkBlockedBy(REF, `acme/seed#9`)).toEqual({
    open: false,
    title: `The base`,
  })
  expect(fake.calls).toEqual([
    [`gh`, `api`, `repos/acme/seed/issues/9`],
    [`gh`, `api`, `repos/acme/shop/issues/3/dependencies/blocked_by?per_page=100`],
    [
      `gh`,
      `api`,
      `--method`,
      `POST`,
      `repos/acme/shop/issues/3/dependencies/blocked_by`,
      `-F`,
      `issue_id=7001`,
    ],
  ])
})

Deno.test(`linkBlockedBy posts nothing when GitHub already lists the blocker`, async () => {
  const { fake, github } = setup()
  fake.restIssues.set(`acme/seed#9`, BLOCKER)
  fake.blockedBy.set(REF, [BLOCKER])
  await github.linkBlockedBy(REF, `acme/seed#9`)
  expect(fake.calls.filter((call) => call.includes(`POST`))).toEqual([])
})

Deno.test(`linkBlockedBy refuses a malformed reference before any gh call`, async () => {
  const { fake, github } = setup()
  await expect(github.linkBlockedBy(`acme/..#3`, `acme/seed#9`)).rejects.toThrow(
    `no owner/repo#n`,
  )
  await expect(github.linkBlockedBy(REF, `seed#9`)).rejects.toThrow(`no owner/repo#n`)
  expect(fake.calls).toEqual([])
})

Deno.test(`linkBlockedBy throws when the post fails`, async () => {
  const { fake, github } = setup()
  fake.restIssues.set(`acme/seed#9`, BLOCKER)
  fake.refused.add(`link ${REF}`)
  await expect(github.linkBlockedBy(REF, `acme/seed#9`)).rejects.toThrow(`GitHub refused the link`)
})

for (const status of [502, 503, 504]) {
  Deno.test(`waitingPulls repeats the same read after five seconds on HTTP ${status}`, async () => {
    const events: (string[] | number)[] = []
    let calls = 0
    const github = ghCli((args) => {
      events.push(args)
      if (++calls % 2) {
        return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `HTTP ${status}` })
      }
      return Promise.resolve({ success: true, code: 0, stdout: `[]`, stderr: `` })
    }, (ms) => {
      events.push(ms)
      return Promise.resolve()
    })
    for (const repo of [`acme/shop`, `acme/seed`]) {
      expect(await github.waitingPulls(repo)).toEqual([])
    }
    expect(events).toEqual([events[0], 5000, events[0], events[3], 5000, events[3]])
  })
}

const singleAttemptFailures = [
  [`rate limit`, `HTTP 502: rate limit`],
  [`timeout`, `HTTP 502`, `SIGTERM`],
  [`authentication`, `HTTP 502: Bad credentials`],
  [`access`, `HTTP 403 after HTTP 502`],
  [`another server error`, `HTTP 500`],
] as const

for (const [reason, stderr, signal] of singleAttemptFailures) {
  Deno.test(`waitingPulls makes one call on ${reason}`, async () => {
    let calls = 0
    const github = ghCli(() => {
      calls++
      return Promise.resolve({ success: false, code: 1, stdout: ``, stderr, signal })
    }, () => Promise.resolve())
    await expect(github.waitingPulls(`acme/shop`)).rejects.toThrow(stderr)
    expect(calls).toBe(1)
  })
}

const invalidAnswers = [
  [`HTTP 502`, `printed no JSON`],
  [`{"message":"HTTP 502"}`, `unexpected shape`],
]

for (const [stdout, error] of invalidAnswers) {
  Deno.test(`waitingPulls makes one call when gh ${error}`, async () => {
    let calls = 0
    const github = ghCli(() => {
      calls++
      return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
    }, () => Promise.resolve())
    await expect(github.waitingPulls(`acme/shop`)).rejects.toThrow(error)
    expect(calls).toBe(1)
  })
}

Deno.test(`waitingPulls accepts an empty list immediately`, async () => {
  const { github, fake } = setup()
  expect(await github.waitingPulls(`acme/shop`)).toEqual([])
  expect(fake.calls.length).toBe(1)
})

Deno.test(`waitingIssues still fails immediately on HTTP 502`, async () => {
  let calls = 0
  const github = ghCli(() => {
    calls++
    return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `HTTP 502` })
  }, () => Promise.resolve())
  await expect(github.waitingIssues(`acme/shop`)).rejects.toThrow(`HTTP 502`)
  expect(calls).toBe(1)
})

/** The read both issue lists of `acme/shop` make. */
const ISSUE_LIST = `repos/acme/shop/issues?state=open&per_page=100`

Deno.test(`a gh failure throws with the command and its error`, async () => {
  const { github } = setup()
  await expect(github.listIssues(`acme/shop`)).rejects.toThrow(`gh api ${ISSUE_LIST} failed`)
})

Deno.test(`a gh answer that is no JSON throws`, async () => {
  const { fake, github } = setup()
  fake.raw.set(`api ${ISSUE_LIST} --paginate`, `<html>rate limited</html>`)
  await expect(github.listIssues(`acme/shop`)).rejects.toThrow(`printed no JSON`)
})

Deno.test(`a gh answer of the wrong shape throws before anything reads it`, async () => {
  const { fake, github } = setup()
  fake.issues.set(`acme/shop`, [{ ...issue(1), title: 7 } as never])
  await expect(github.listIssues(`acme/shop`)).rejects.toThrow(`unexpected shape`)
  fake.milestones.set(`acme/shop`, [{ number: 1, title: 7 } as never])
  await expect(github.listMilestones(`acme/shop`)).rejects.toThrow(`unexpected shape`)
})

Deno.test(`only open blockers count, by their repository`, async () => {
  const { fake, github } = setup()
  fake.blockedBy.set(REF, [
    { number: 9, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    { number: 8, state: `closed`, repository_url: `https://api.github.com/repos/acme/seed` },
  ])
  expect(await github.openBlockedBy(REF)).toEqual([`acme/seed#9`])
})

/** An open blocked-by entry for `repo#n`. */
const openBlocker = (repo: string, n: number) => ({
  number: n,
  state: `open`,
  repository_url: `https://api.github.com/repos/${repo}`,
})
/** The `gh` calls that read a repository's current name. */
const nameReads = (fake: FakeGh) => fake.calls.filter((call) => call.includes(`.full_name`))

Deno.test(`blockers in the queried repository come as answered, without reading its name`, async () => {
  const { fake, github } = setup()
  fake.blockedBy.set(REF, [openBlocker(`acme/shop`, 4), openBlocker(`acme/shop`, 5)])
  expect(await github.openBlockedBy(REF)).toEqual([`acme/shop#4`, `acme/shop#5`])
  expect(nameReads(fake)).toEqual([])
})

Deno.test(`a blocker GitHub lists under the queried repository's new name is mapped back to it`, async () => {
  const { fake, github } = setup()
  fake.renames.set(`acme/shop`, `acme/store`)
  fake.blockedBy.set(REF, [openBlocker(`acme/store`, 4)])
  expect(await github.openBlockedBy(REF)).toEqual([`acme/shop#4`])
})

Deno.test(`a blocker in another repository stays as answered when the queried one was not renamed`, async () => {
  const { fake, github } = setup()
  fake.blockedBy.set(REF, [openBlocker(`acme/seed`, 4)])
  expect(await github.openBlockedBy(REF)).toEqual([`acme/seed#4`])
  expect(nameReads(fake).length).toBe(1)
})

Deno.test(`only blockers under the new name are mapped; a third repository's stay as answered`, async () => {
  const { fake, github } = setup()
  fake.renames.set(`acme/shop`, `acme/store`)
  fake.blockedBy.set(REF, [openBlocker(`acme/store`, 4), openBlocker(`acme/seed`, 9)])
  expect(await github.openBlockedBy(REF)).toEqual([`acme/shop#4`, `acme/seed#9`])
})

Deno.test(`openBlockedBy throws when the queried repository's name cannot be read`, async () => {
  const { fake, github } = setup()
  fake.failing.add(`acme/shop`)
  fake.blockedBy.set(REF, [openBlocker(`acme/store`, 4)])
  await expect(github.openBlockedBy(REF)).rejects.toThrow(`gh api failed: HTTP 502`)
})

Deno.test(`openBlockedBy reads a repository's name once per GitHub instance`, async () => {
  const { fake, github } = setup()
  fake.renames.set(`acme/shop`, `acme/store`)
  fake.blockedBy.set(REF, [openBlocker(`acme/store`, 4)])
  fake.blockedBy.set(`acme/shop#6`, [openBlocker(`acme/store`, 7)])
  expect(await github.openBlockedBy(REF)).toEqual([`acme/shop#4`])
  expect(await github.openBlockedBy(`acme/shop#6`)).toEqual([`acme/shop#7`])
  expect(nameReads(fake).length).toBe(1)
})

Deno.test(`concurrent openBlockedBy calls share one read of a repository's name`, async () => {
  const { fake, github } = setup()
  fake.renames.set(`acme/shop`, `acme/store`)
  const refs = [3, 6, 8].map((n) => `acme/shop#${n}`)
  for (const [i, ref] of refs.entries()) {
    fake.blockedBy.set(ref, [openBlocker(`acme/store`, i + 10)])
  }
  expect(await Promise.all(refs.map((ref) => github.openBlockedBy(ref)))).toEqual([
    [`acme/shop#10`],
    [`acme/shop#11`],
    [`acme/shop#12`],
  ])
  expect(nameReads(fake).length).toBe(1)
})

Deno.test(`a failed read of a repository's name is retried by the next call`, async () => {
  const { fake, github } = setup()
  fake.renames.set(`acme/shop`, `acme/store`)
  fake.blockedBy.set(REF, [openBlocker(`acme/store`, 4)])
  fake.failing.add(`acme/shop`)
  await expect(github.openBlockedBy(REF)).rejects.toThrow(`gh api failed: HTTP 502`)
  fake.failing.delete(`acme/shop`)
  expect(await github.openBlockedBy(REF)).toEqual([`acme/shop#4`])
  expect(nameReads(fake).length).toBe(2)
})

Deno.test(`openBlockedBy keeps each repository's own name in its cache`, async () => {
  const { fake, github } = setup()
  fake.renames.set(`acme/shop`, `acme/store`)
  fake.renames.set(`acme/seed`, `acme/sprout`)
  fake.blockedBy.set(REF, [openBlocker(`acme/store`, 4)])
  fake.blockedBy.set(`acme/seed#6`, [openBlocker(`acme/sprout`, 7), openBlocker(`acme/store`, 8)])
  expect(await github.openBlockedBy(REF)).toEqual([`acme/shop#4`])
  expect(await github.openBlockedBy(`acme/seed#6`)).toEqual([`acme/seed#7`, `acme/store#8`])
})

Deno.test(`viewIssue requests the URL that distinguishes a failed job's PR from an issue`, async () => {
  const { fake, github } = setup()
  const url = `https://github.com/acme/shop/pull/3`
  fake.views.set(REF, { ...fake.view(issue(3)), url })
  const result = await github.viewIssue(REF)
  expect(fake.calls[0].at(-1)?.split(`,`)).toContain(`url`)
  expect(result).toMatchObject({ url })
})

Deno.test(`viewIssue reads a merged pull request, whose comments a batch alert looks through`, async () => {
  const { fake, github } = setup()
  fake.views.set(REF, { ...fake.view(issue(3)), state: `MERGED` })
  expect(await github.viewIssue(REF)).toMatchObject({ state: `MERGED`, comments: [] })
})

Deno.test(`an open pull request or a closed issue is no open issue`, async () => {
  const { fake, github } = setup()
  fake.views.set(`acme/seed#1`, { ...fake.view(issue(1)), url: `https://github.com/x/pull/1` })
  fake.views.set(`acme/seed#2`, { ...fake.view(issue(2)), state: `CLOSED` })
  fake.views.set(`acme/seed#4`, fake.view(issue(4)))
  expect(await github.isOpenIssue(`acme/seed#1`)).toBe(false)
  expect(await github.isOpenIssue(`acme/seed#2`)).toBe(false)
  expect(await github.isOpenIssue(`acme/seed#4`)).toBe(true)
})

Deno.test(`isOpenIssue throws when GitHub could not say, so its caller fails closed`, async () => {
  const { fake, github } = setup()
  fake.views.set(`acme/seed#4`, fake.view(issue(4)))
  fake.failing.add(`acme/seed#4`)
  await expect(github.isOpenIssue(`acme/seed#3`)).rejects.toThrow(`gh issue view failed`)
  await expect(github.isOpenIssue(`acme/seed#4`)).rejects.toThrow()
})

Deno.test(`a ref naming . or .. never reaches gh`, async () => {
  const { fake, github } = setup()
  await expect(github.viewIssue(`acme/..#1`)).rejects.toThrow(`no owner/repo#n`)
  await expect(github.isOpenIssue(`../x#1`)).rejects.toThrow(`no owner/repo#n`)
  expect(fake.calls).toEqual([])
})

Deno.test(`a missing parent is none`, async () => {
  const { fake, github } = setup()
  expect(await github.parent(REF)).toBe(null)
  fake.parents.set(REF, {
    number: 21,
    state: `open`,
    repository_url: `https://api.github.com/repos/acme/shop`,
  })
  expect(await github.parent(REF)).toBe(`acme/shop#21`)
})

Deno.test(`a deleted issue has no parent`, async () => {
  const github = ghCli(() =>
    Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `gh: Gone (HTTP 410)` })
  )
  expect(await github.parent(REF)).toBe(null)
})

Deno.test(`a failed parent read throws instead of answering none`, async () => {
  const { fake, github } = setup()
  fake.failing.add(REF)
  await expect(github.parent(REF)).rejects.toThrow(`HTTP 502`)
})

Deno.test(`blocker states come in one query, keyed lower-case, leaving out what GitHub cannot find`, async () => {
  const { fake, github } = setup()
  fake.views.set(`acme/seed#1`, fake.view(issue(1)))
  fake.views.set(`acme/seed#2`, { ...fake.view(issue(2)), state: `CLOSED` })
  fake.closedAt.set(`acme/seed#2`, `2026-11-11T04:00:00Z`)
  fake.views.set(`acme/seed#4`, { ...fake.view(issue(4)), state: `MERGED` })
  expect(await github.blockerStates([])).toEqual(new Map())
  expect(fake.calls).toEqual([])
  const states = await github.blockerStates([
    `acme/Seed#1`,
    `acme/seed#2`,
    `acme/seed#3`,
    `acme/seed#4`,
    `acme/..#1`,
  ])
  expect(states).toEqual(
    new Map([
      [`acme/seed#1`, { open: true, title: `Issue 1`, labels: [] }],
      [`acme/seed#2`, {
        open: false,
        title: `Issue 2`,
        closedAt: `2026-11-11T04:00:00Z`,
        labels: [],
      }],
      [`acme/seed#4`, { open: false, title: `Issue 4`, labels: [] }],
    ]),
  )
  expect(fake.calls.length).toBe(1)
})

Deno.test(`an issue's blocker state carries its labels`, async () => {
  const { fake, github } = setup()
  fake.views.set(`acme/seed#1`, fake.view(issue(1, [`manual`, `p1`])))
  const states = await github.blockerStates([`acme/seed#1`])
  expect(fake.calls[0].join(` `)).toContain(
    `... on Issue { state title closedAt labels(first: 20) { nodes { name } } }`,
  )
  expect(states.get(`acme/seed#1`)?.labels).toEqual([`manual`, `p1`])
})

Deno.test(`blocker states carry a pull request's last update and none for an issue`, async () => {
  const { fake, github } = setup()
  fake.views.set(`acme/seed#1`, fake.view(issue(1)))
  fake.views.set(`acme/seed#5`, fake.view(issue(5)))
  fake.pullUpdates.set(`acme/seed#5`, `2026-11-11T05:00:00Z`)
  const states = await github.blockerStates([`acme/seed#1`, `acme/seed#5`])
  expect(fake.calls[0].join(` `)).toContain(`... on PullRequest { state title closedAt updatedAt `)
  expect(states).toEqual(
    new Map([
      [`acme/seed#1`, { open: true, title: `Issue 1`, labels: [] }],
      [`acme/seed#5`, { open: true, title: `Issue 5`, updatedAt: `2026-11-11T05:00:00Z` }],
    ]),
  )
})

Deno.test(`only an owner PR on this repository can identify a single issue to resume`, async () => {
  const author = { __typename: `User`, login: `acme` }
  const issue = { number: 1, repository: { nameWithOwner: `acme/shop` } }
  const pr = {
    state: `OPEN`,
    updatedAt: `2026-11-11T05:00:00Z`,
    author,
    isCrossRepository: false,
    closingIssuesReferences: { nodes: [issue] },
  }
  for (
    const [index, node] of [
      pr,
      { ...pr, author: { ...author, login: `other` } },
      { ...pr, author: { ...author, __typename: `Bot` } },
      { ...pr, isCrossRepository: true },
      { ...pr, closingIssuesReferences: { nodes: [issue, issue] } },
    ].entries()
  ) {
    const stdout = JSON.stringify({ data: { b0: { issueOrPullRequest: node } } })
    const github = ghCli((argv) => {
      expect(argv.join(` `)).toContain(`closingIssuesReferences(first: 2)`)
      return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
    })
    const states = await github.blockerStates([`acme/shop#5`])
    expect(states.get(`acme/shop#5`)).toMatchObject(
      index === 0 ? { closes: `acme/shop#1` } : { open: true },
    )
    if (index) expect(states.get(`acme/shop#5`)).not.toHaveProperty(`closes`)
  }
})

Deno.test(`a blocker number with a leading zero goes to GraphQL as a valid integer`, async () => {
  const { fake, github } = setup()
  fake.views.set(`acme/seed#7`, fake.view(issue(7)))
  const states = await github.blockerStates([`acme/seed#007`])
  expect(fake.calls[0].join(` `)).toContain(`issueOrPullRequest(number: 7)`)
  expect(states).toEqual(
    new Map([[`acme/seed#007`, { open: true, title: `Issue 7`, labels: [] }]]),
  )
})

Deno.test(`an all-zero blocker number stays 0, and one past GraphQL's Int is not asked`, async () => {
  const { fake, github } = setup()
  await github.blockerStates([`acme/seed#000`, `acme/seed#2147483648`])
  const query = fake.calls[0].join(` `)
  expect(query).toContain(`issueOrPullRequest(number: 0)`)
  expect(query).not.toContain(`2147483648`)
})

Deno.test(`blocker states throw when gh prints no answer`, async () => {
  const { fake, github } = setup()
  fake.failing.add(`acme/seed#1`)
  await expect(github.blockerStates([`acme/seed#1`])).rejects.toThrow(`HTTP 502`)
})

Deno.test(`an issue counts as open unless gh shows another state; an unreadable one is open`, async () => {
  const { fake, github } = setup()
  fake.views.set(`acme/seed#1`, fake.view(issue(1)))
  fake.views.set(`acme/seed#2`, { ...fake.view(issue(2)), state: `CLOSED` })
  fake.views.set(`acme/seed#4`, { ...fake.view(issue(4)), state: `MERGED` })
  expect(await github.isOpen(`acme/seed#1`)).toBe(true)
  expect(await github.isOpen(`acme/seed#2`)).toBe(false)
  expect(await github.isOpen(`acme/seed#3`)).toBe(true)
  expect(await github.isOpen(`acme/seed#4`)).toBe(false)
  expect(await github.isOpen(`acme/..#1`)).toBe(true)
})

Deno.test(`closes names what a pull request closes, nothing for an issue, and throws on a failure`, async () => {
  const { fake, github } = setup()
  fake.views.set(`acme/seed#1`, fake.view(issue(1)))
  fake.closing.set(`acme/seed#2`, [
    { number: 1, repository: { name: `seed`, owner: { login: `acme` } } },
    { number: 9, repository: { name: `shop`, owner: { login: `acme` } } },
  ])
  expect(await github.closes(`acme/seed#1`)).toEqual([])
  expect(await github.closes(`acme/seed#2`)).toEqual([`acme/seed#1`, `acme/shop#9`])
  expect(fake.calls.slice(1)).toEqual([
    [`gh`, `issue`, `view`, `2`, `-R`, `acme/seed`, `--json`, `url`],
    [`gh`, `pr`, `view`, `2`, `-R`, `acme/seed`, `--json`, `closingIssuesReferences`],
  ])
  await expect(github.closes(`acme/seed#3`)).rejects.toThrow(`gh issue view failed`)
  fake.failing.add(`acme/seed#2`)
  await expect(github.closes(`acme/seed#2`)).rejects.toThrow(`failed`)
})

Deno.test(`closes asks about a known issue once, in any letter case`, async () => {
  const { fake, github } = setup()
  fake.views.set(`Acme/seed#1`, fake.view(issue(1)))
  expect(await github.closes(`Acme/seed#1`)).toEqual([])
  expect(await github.closes(`acme/SEED#1`)).toEqual([])
  expect(fake.calls).toHaveLength(1)
})

Deno.test(`closes reads a pull request's closing references every time`, async () => {
  const { fake, github } = setup()
  const owner = { login: `acme` }
  const closed = (number: number) => [{ number, repository: { name: `seed`, owner } }]
  fake.closing.set(`acme/seed#2`, closed(1))
  expect(await github.closes(`acme/seed#2`)).toEqual([`acme/seed#1`])
  fake.closing.set(`acme/seed#2`, closed(3))
  expect(await github.closes(`acme/seed#2`)).toEqual([`acme/seed#3`])
})

Deno.test(`closes does not remember a failed read`, async () => {
  const { fake, github } = setup()
  await expect(github.closes(`acme/seed#1`)).rejects.toThrow(`gh issue view failed`)
  fake.views.set(`acme/seed#1`, fake.view(issue(1)))
  expect(await github.closes(`acme/seed#1`)).toEqual([])
  expect(fake.calls).toHaveLength(2)
})

Deno.test(`closes remembers a bounded number of issues`, async () => {
  let calls = 0
  const stdout = JSON.stringify({ url: `https://github.com/acme/shop/issues/1` })
  const github = ghCli(() => {
    calls++
    return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
  })
  for (let n = 1; n <= 501; n++) await github.closes(`acme/shop#${n}`)
  await github.closes(`acme/shop#1`)
  expect(calls).toBe(502)
})

Deno.test(`issueState reads open or closed, calls a 404 or 410 gone, and throws on another failure`, async () => {
  const { fake, github } = setup()
  const rest = (number: number, state: string) =>
    fake.restIssues.set(`acme/seed#${number}`, { number, state, repository_url: `x` })
  rest(1, `open`)
  rest(2, `closed`)
  rest(3, `merged?`)
  expect(await github.issueState(`acme/seed#1`)).toBe(`open`)
  expect(await github.issueState(`acme/seed#2`)).toBe(`closed`)
  expect(fake.calls.at(-1)).toEqual([`gh`, `api`, `repos/acme/seed/issues/2`, `--jq`, `.state`])
  expect(await github.issueState(`acme/seed#4`)).toBe(`gone`)
  await expect(github.issueState(`acme/seed#3`)).rejects.toThrow(`answered the state`)
  fake.failing.add(`acme/seed#1`)
  await expect(github.issueState(`acme/seed#1`)).rejects.toThrow(`HTTP 502`)
  const moved = ghCli(() =>
    Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `HTTP 410: Gone` })
  )
  expect(await moved.issueState(`acme/seed#1`)).toBe(`gone`)
})

Deno.test(`mainFile reads a file's raw text, answers null on a 404 or 410, and throws on another failure`, async () => {
  const { fake, github } = setup()
  fake.mainFiles.set(`acme/ts-libs:.ringmaster/release.json`, `{"tag":"v{version}"}\n`)
  expect(await github.mainFile(`acme/ts-libs`, `.ringmaster/release.json`)).toBe(
    `{"tag":"v{version}"}\n`,
  )
  expect(fake.calls.at(-1)).toEqual([
    `gh`,
    `api`,
    `repos/acme/ts-libs/contents/.ringmaster/release.json`,
    `-H`,
    `Accept: application/vnd.github.raw+json`,
  ])
  expect(await github.mainFile(`acme/seed`, `.ringmaster/release.json`)).toBeNull()
  fake.failing.add(`acme/ts-libs`)
  await expect(github.mainFile(`acme/ts-libs`, `.ringmaster/release.json`)).rejects.toThrow(
    `gh api failed: HTTP 502`,
  )
  const gone = ghCli(() =>
    Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `HTTP 410: Gone` })
  )
  expect(await gone.mainFile(`acme/seed`, `a.json`)).toBeNull()
})

Deno.test(`mainFile refuses a malformed repository or path before any gh call`, async () => {
  const { fake, github } = setup()
  for (const repo of [`acme`, `acme/..`, `acme/seed/x`, `acme/se ed`]) {
    await expect(github.mainFile(repo, `a.json`)).rejects.toThrow(`is no owner/repo#n`)
  }
  for (const path of [``, `/a.json`, `a/../b`, `..`, `a//b`, `a.json?ref=x`, `a b`, `a/`]) {
    await expect(github.mainFile(`acme/seed`, path)).rejects.toThrow(`is no file path`)
  }
  expect(fake.calls).toEqual([])
})

Deno.test(`mainFile reads a file at a commit, and refuses any other ref before any gh call`, async () => {
  const { fake, github } = setup()
  const ref = `0123456789abcdef`.repeat(3).slice(0, 40)
  fake.mainFiles.set(`acme/seed:a.json?ref=${ref}`, `at the head`)
  expect(await github.mainFile(`acme/seed`, `a.json`, ref)).toBe(`at the head`)
  expect(fake.calls.at(-1)?.[2]).toBe(`repos/acme/seed/contents/a.json?ref=${ref}`)
  fake.calls.length = 0
  for (const bad of [``, `main`, ref.slice(1), `${ref}0`, ref.toUpperCase(), `${ref}&x=1`]) {
    await expect(github.mainFile(`acme/seed`, `a.json`, bad)).rejects.toThrow(`is no commit id`)
  }
  expect(fake.calls).toEqual([])
})

Deno.test(`prState reads open, merged or closed, and throws on a failure or another shape`, async () => {
  const { fake, github } = setup()
  fake.prStates.set(`acme/seed#1`, { state: `OPEN` })
  fake.prStates.set(`acme/seed#2`, { state: `MERGED` })
  fake.prStates.set(`acme/seed#3`, { state: `CLOSED` })
  fake.prStates.set(`acme/seed#4`, { state: `merged` })
  fake.prStates.set(`acme/seed#5`, { state: [`MERGED`] })
  expect(await github.prState(`acme/seed#1`)).toBe(`open`)
  expect(await github.prState(`acme/seed#2`)).toBe(`merged`)
  expect(fake.calls.at(-1)).toEqual([
    `gh`,
    `pr`,
    `view`,
    `2`,
    `-R`,
    `acme/seed`,
    `--json`,
    `state`,
  ])
  expect(await github.prState(`acme/seed#3`)).toBe(`closed`)
  await expect(github.prState(`acme/seed#4`)).rejects.toThrow(`unexpected shape`)
  await expect(github.prState(`acme/seed#5`)).rejects.toThrow(`unexpected shape`)
  await expect(github.prState(`acme/seed#6`)).rejects.toThrow(`gh pr view failed`)
  fake.raw.set(`pr view 7 -R`, `not json`)
  await expect(github.prState(`acme/seed#7`)).rejects.toThrow(`printed no JSON`)
  await expect(github.prState(`acme/seed`)).rejects.toThrow(`is no owner/repo#n`)
})

Deno.test(`prState gives gh a deadline signal and fails when gh is killed`, async () => {
  const signals: AbortSignal[] = []
  const github = ghCli((_argv, { signal }) => {
    signals.push(signal)
    return Promise.resolve({ success: false, code: 143, stdout: ``, stderr: `killed` })
  })
  await expect(github.prState(`acme/seed#1`)).rejects.toThrow(`gh pr view failed: killed`)
  expect(signals).toHaveLength(1)
})

const PULL_7 = `https://github.com/acme/seed/pull/7`
const checkCalls = (fake: FakeGh) => fake.calls.filter((argv) => argv[2] === `checks`)

Deno.test(`pending checks are found through both ways of naming a pull request`, async () => {
  const { fake, github } = setup()
  fake.checks.set(`acme/seed#7`, [`pass`, `pending`])
  fake.checks.set(`acme/oko#8`, [`pending`])
  const text = `PR acme/seed#7 is open, then https://github.com/acme/oko/pull/8 follows.`
  expect(await github.pendingChecks(text)).toEqual([PULL_7, `https://github.com/acme/oko/pull/8`])
  expect(fake.calls[0]).toEqual([
    `gh`,
    `pr`,
    `checks`,
    `7`,
    `--repo`,
    `acme/seed`,
    `--json`,
    `bucket`,
  ])
})

Deno.test(`a pull request named twice, in either form, is asked about once`, async () => {
  const { fake, github } = setup()
  fake.checks.set(`acme/seed#7`, [`pending`])
  const text = `acme/seed#7, acme/seed#7 and github.com/acme/seed/pull/7`
  expect(await github.pendingChecks(text)).toEqual([PULL_7])
  expect(checkCalls(fake).length).toBe(1)
})

Deno.test(`finished checks, or none, are not pending`, async () => {
  const { fake, github } = setup()
  fake.checks.set(`acme/seed#7`, [`pass`, `fail`, `skipping`, `cancel`])
  fake.checks.set(`acme/seed#8`, [])
  const known = new Map<string, boolean>()
  expect(await github.pendingChecks(`acme/seed#7 acme/seed#8`, known)).toEqual([])
  expect(known.get(PULL_7)).toBe(false)
})

Deno.test(`text naming no pull request asks gh nothing`, async () => {
  const { fake, github } = setup()
  expect(await github.pendingChecks(`Next: fix #7, see /pull/8 and acme/seed.`)).toEqual([])
  expect(fake.calls).toEqual([])
})

Deno.test(`a number that is an issue counts as not pending and the next pull request is still read`, async () => {
  const { fake, github } = setup()
  fake.checks.set(`acme/seed#7`, [`pending`])
  const known = new Map<string, boolean>()
  expect(await github.pendingChecks(`acme/seed#3 then acme/seed#7`, known)).toEqual([PULL_7])
  expect(known.get(PULL_7)).toBe(true)
})

Deno.test(`unreadable checks output counts as not pending`, async () => {
  for (const output of [`no checks reported`, `{"bucket":"pending"}`, `[1]`, `[null]`, ``]) {
    const { fake, github } = setup()
    fake.raw.set(`pr checks 7 --repo`, output)
    expect(await github.pendingChecks(`acme/seed#7`)).toEqual([])
  }
})

Deno.test(`a gh that cannot run counts as not pending`, async () => {
  const github = ghCli(() => Promise.reject(new Error(`gh: not found`)))
  expect(await github.pendingChecks(`acme/seed#7`)).toEqual([])
})

Deno.test(`handoff checks use the bounded read pool up to the pull request limit`, async () => {
  let running = 0
  let most = 0
  const calls: string[] = []
  const github = ghCli(async (argv) => {
    most = Math.max(most, ++running)
    calls.push(argv[3])
    await Promise.resolve()
    running--
    return { success: true, code: 0, stdout: `[]`, stderr: `` }
  })
  const text = Array.from({ length: 200 }, (_, i) => `acme/seed#${i + 1}`).join(` `)
  expect(await github.pendingChecks(text)).toEqual([])
  expect(calls.length).toBe(PENDING_PULLS_MAX)
  expect(most).toBe(READ_POOL)
})

Deno.test(`hostile handoff text that names no pull request asks gh nothing`, async () => {
  const { fake, github } = setup()
  for (const text of [`a.`.repeat(5_000), `a/`.repeat(5_000), `a`.repeat(10_000)]) {
    expect(await github.pendingChecks(text)).toEqual([])
  }
  expect(fake.calls).toEqual([])
})

Deno.test(`the claim's time is the latest in-progress label over every timeline page, else 0`, async () => {
  const { fake, github } = setup()
  expect(await github.labelledSince(REF, `in-progress`)).toBe(0)
  fake.labeled.set(REF, [[`2026-11-01T00:00:00Z`], [], [`2026-11-03T00:00:00Z`, `not a time`]])
  expect(await github.labelledSince(REF, `in-progress`)).toBe(Date.parse(`2026-11-03T00:00:00Z`))
  expect(fake.calls.at(-1)?.slice(0, 4)).toEqual([
    `gh`,
    `api`,
    `repos/acme/shop/issues/3/timeline?per_page=100`,
    `--paginate`,
  ])
  fake.raw.set(`api repos/acme/shop/issues/3/timeline?per_page=100 --paginate --jq`, `[1]\n`)
  await expect(github.labelledSince(REF, `in-progress`)).rejects.toThrow(`unexpected shape`)
})

Deno.test(`the in-progress label read quotes any label as a jq string`, async () => {
  const { fake, github } = setup()
  await github.labelledSince(REF, `a" or true or "\\(env)`)
  expect(fake.calls.at(-1)?.at(-1)).toContain(`.label.name == "a\\" or true or \\"\\\\(env)")`)
})

const MERGE_VIEW = {
  title: `feat: thing`,
  author: { login: `acme` },
  state: `OPEN`,
  headRefOid: `a`.repeat(40),
  isDraft: false,
  mergeable: `MERGEABLE`,
  mergeStateStatus: `CLEAN`,
  baseRefName: `main`,
  headRefName: `feat/thing`,
  isCrossRepository: false,
  closingIssuesReferences: [{
    number: 1,
    repository: { name: `shop`, owner: { login: `acme` } },
  }],
  comments: [],
  statusCheckRollup: [{ context: `ci/woodpecker/pr/ci`, state: `SUCCESS` }],
}

Deno.test(`issueClosure reads the state with the reason it closed, calls a 404 gone, and throws otherwise`, async () => {
  const { fake, github } = setup()
  const repository_url = `https://api.github.com/repos/acme/shop`
  fake.restIssues.set(REF, {
    number: 3,
    state: `closed`,
    state_reason: `not_planned`,
    repository_url,
  })
  const labels = [{ name: `help wanted` }, `manual`]
  fake.restIssues.set(`acme/shop#4`, { number: 4, state: `open`, repository_url, labels })
  expect(await github.issueClosure(REF))
    .toEqual({ state: `closed`, reason: `not_planned`, labels: [] })
  expect(await github.issueClosure(`acme/shop#4`))
    .toEqual({ state: `open`, reason: null, labels: [`help wanted`, `manual`] })
  expect(await github.issueClosure(`acme/shop#5`))
    .toEqual({ state: `gone`, reason: null, labels: [] })
  expect(fake.calls[0]).toEqual([
    `gh`,
    `api`,
    `repos/acme/shop/issues/3`,
    `--jq`,
    `{state,reason:.state_reason,labels:[.labels[].name]}|tojson`,
  ])
  fake.failing.add(REF)
  await expect(github.issueClosure(REF)).rejects.toThrow(`HTTP 502`)
  for (const answer of [`{"state":"open"}`, `{"state":"open","reason":null,"labels":[null]}`]) {
    fake.raw.set(`api repos/acme/shop/issues/4 --jq ${CLOSURE_JQ}`, `${answer}\n`)
    await expect(github.issueClosure(`acme/shop#4`)).rejects.toThrow(`answered the state`)
  }
})

Deno.test(`closingPulls reads open PRs with their authors and what they close, and checks them`, async () => {
  const { fake, github } = setup()
  const pull = { number: 6, author: { login: `acme` }, closingIssuesReferences: [] }
  fake.closingPulls.set(`acme/shop`, [pull])
  expect(await github.closingPulls(`acme/shop`)).toEqual([pull])
  const query = fake.calls[0][4]
  expect(query).toContain(`pullRequests(first: 100, states: OPEN, after: $after)`)
  expect(query).toContain(`author { __typename login }`)
  expect(query).toContain(`closingIssuesReferences(first: 100)`)
  expect(query).toContain(`nodes { number repository { name owner { login } } }`)
  fake.closingPulls.set(`acme/shop`, [{ ...pull, number: -1 }])
  await expect(github.closingPulls(`acme/shop`)).rejects.toThrow(`unexpected shape`)
  await expect(github.closingPulls(`..`)).rejects.toThrow(`no owner/repo#n`)
})

for (
  const [why, error, at = 2] of [
    [`duplicate PR`, `duplicate open PR`],
    [`duplicate PR`, `duplicate open PR`, 11],
    [`changed total`, `open PR count`],
    [`short list`, `open PR count`],
    [`missing cursor`, `open PR cursor`],
    [`repeated cursor`, `open PR cursor`],
    [`truncated issues`, `incomplete closing issues`],
    [`wrong issue count`, `incomplete closing issues`],
    [`bad author`, `unexpected shape`],
    [`missing actor type`, `unexpected shape`],
    [`unknown actor type`, `unexpected shape`],
    [`duplicate closing issue`, `incomplete closing issues`],
    [`GraphQL errors`, `unexpected shape`],
    [`API failure`, `HTTP 502`],
    [`empty page`, `open PR count`],
    [`truncated page`, `open PR count`, 11],
    [`API failure`, `HTTP 502`, 11],
  ] as const
) {
  Deno.test(`#1711 closingPulls rejects ${why} on page ${at}`, async () => {
    let page = 0
    const github = ghCli((args) => {
      page++
      if (page > at) throw new Error(`unexpected read`)
      if (page > 1) expect(args).toContain(`after=${page - 1}`)
      const fault = page === at ? why : null
      const [issue] = MERGE_VIEW.closingIssuesReferences
      const refs = fault === `duplicate closing issue` ? [issue, issue] : []
      const length = fault === `empty page` ? 0 : fault === `truncated page` ? 99 : 100
      const nodes = Array.from({ length }, (_, i) => ({
        number: fault === `duplicate PR` && i === 0 ? 1 : 100 * (page - 1) + i + 1,
        author: {
          __typename: fault === `missing actor type`
            ? undefined
            : fault === `unknown actor type`
            ? `Usr`
            : `User`,
          login: fault === `bad author` ? `` : `acme`,
        },
        closingIssuesReferences: {
          nodes: refs,
          totalCount: fault === `wrong issue count` ? 1 : refs.length,
          pageInfo: { hasNextPage: fault === `truncated issues` },
        },
      }))
      const more = [`missing cursor`, `repeated cursor`, `empty page`].includes(why)
      const cursor = fault === `repeated cursor` ? `1` : String(page)
      const endCursor = fault === `missing cursor` ? null : cursor
      const pageInfo = { hasNextPage: page < at || more, endCursor }
      const extra = more || why === `short list` || fault === `changed total`
      const totalCount = at * 100 + Number(extra)
      const data = { repository: { pullRequests: { nodes, pageInfo, totalCount } } }
      const errors = fault === `GraphQL errors` ? [{ message: `partial` }] : undefined
      const stdout = JSON.stringify({ data, errors })
      const success = fault !== `API failure`
      return Promise.resolve({ success, code: success ? 0 : 1, stdout, stderr: `HTTP 502` })
    })
    await expect(github.closingPulls(`acme/shop`)).rejects.toThrow(error)
    expect(page).toBe(at)
  })
}

Deno.test(`#1711 #2782 closingPulls keeps every owner PR and equally numbered issues across repos`, async () => {
  const refs = [`shop`, `catalog`].map((name) => ({
    number: 8,
    repository: { name, owner: { login: `acme` } },
  }))
  for (const [length, reads] of [[0, 1], [100, 1], [1000, 10], [1001, 11], [1100, 11]]) {
    const { github, fake } = setup()
    const pulls = Array.from({ length }, (_, i) => ({
      number: i + 10,
      author: { login: `acme` },
      closingIssuesReferences: i === 0 || i === 1000 ? refs : [],
    }))
    fake.closingPulls.set(`acme/shop`, pulls)
    expect(await github.closingPulls(`acme/shop`)).toEqual(pulls)
    expect(fake.calls).toHaveLength(reads)
  }
})

for (
  const [who, author] of [
    [`a stranger`, { __typename: `User`, login: `stranger` }],
    [`a bot with the owner's login`, { __typename: `Bot`, login: `acme` }],
    [`a deleted account`, null],
  ] as const
) {
  for (const fault of [`truncated issues`, `wrong issue count`, `duplicate closing issue`]) {
    Deno.test(`closingPulls reads no closing issues for ${who}'s PR with ${fault}`, async () => {
      const ref = { number: 8, repository: { name: `shop`, owner: { login: `acme` } } }
      const whole = { nodes: [ref], totalCount: 1, pageInfo: { hasNextPage: false } }
      const broken = {
        nodes: fault === `duplicate closing issue` ? [ref, ref] : [ref],
        totalCount: fault === `truncated issues` ? 1 : 2,
        pageInfo: { hasNextPage: fault === `truncated issues` },
      }
      const nodes = [
        { number: 6, author, closingIssuesReferences: broken },
        {
          number: 7,
          author: { __typename: `User`, login: `acme` },
          closingIssuesReferences: whole,
        },
      ]
      const pageInfo = { hasNextPage: false, endCursor: null }
      const pullRequests = { nodes, totalCount: 2, pageInfo }
      const stdout = JSON.stringify({ data: { repository: { pullRequests } } })
      const github = ghCli(() => Promise.resolve({ success: true, code: 0, stdout, stderr: `` }))
      const pulls = await github.closingPulls(`acme/shop`)
      expect(pulls.map((pull) => pull.closingIssuesReferences)).toEqual([[], [ref]])
    })
  }
}

Deno.test(`listIssues reads the owner's issues behind a full list of strangers' ones`, async () => {
  const { fake, github } = setup()
  const strangers = Array.from(
    { length: ISSUES_MAX },
    (_, i) => ({ ...issue(i + 1), author: { login: `stranger` } }),
  )
  fake.issues.set(`acme/shop`, [...strangers, issue(ISSUES_MAX + 1)])
  expect((await github.listIssues(`acme/shop`)).map((found) => found.number)).toEqual([
    ISSUES_MAX + 1,
  ])
})

Deno.test(`both issue lists are cut at their own limit, the owner's login in any case`, async () => {
  const { fake, github } = setup()
  const login = install().owner.toUpperCase()
  fake.issues.set(
    `acme/shop`,
    Array.from(
      { length: WAITING_ISSUES_LIMIT + 2 },
      (_, i) => ({ ...issue(i + 1), author: { login } }),
    ),
  )
  expect(await github.listIssues(`acme/shop`)).toHaveLength(ISSUES_MAX)
  // One more than the limit tells the caller the list was cut.
  expect(await github.waitingIssues(`acme/shop`)).toHaveLength(WAITING_ISSUES_LIMIT + 1)
})

Deno.test(`#1711 closingPulls never attributes a bot's PR to the user with the same login`, async () => {
  const github = ghCli(() => {
    const pageInfo = { hasNextPage: false, endCursor: null }
    const nodes = [{
      number: 6,
      author: { __typename: `Bot`, login: `acme` },
      closingIssuesReferences: { totalCount: 0, nodes: [], pageInfo },
    }]
    const pullRequests = { nodes, totalCount: 1, pageInfo }
    const stdout = JSON.stringify({ data: { repository: { pullRequests } } })
    return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
  })
  expect((await github.closingPulls(`acme/shop`))[0].author).toBeNull()
})

Deno.test(`an issue comment goes to the named repository with its body as one argument, and a refusal throws`, async () => {
  const { fake, github } = setup()
  await github.commentIssue(REF, `<!-- agent -->\nMerged.`)
  expect(fake.calls).toEqual([
    [
      `gh`,
      `issue`,
      `comment`,
      `3`,
      `--repo`,
      `acme/shop`,
      `--body`,
      `<!-- agent -->\nMerged.`,
    ],
  ])
  fake.refused.add(`comment ${REF}`)
  await expect(github.commentIssue(REF, `x`)).rejects.toThrow(`gh issue comment failed`)
})

Deno.test(`the fresh read of a pull request asks for every field the merge and its close-out read, in one call when GitHub knows its mergeability`, async () => {
  const { fake, github } = setup()
  fake.mergeViews.set(REF, MERGE_VIEW)
  expect(await github.mergeView(REF)).toEqual(MERGE_VIEW)
  expect(fake.calls).toEqual([[
    `gh`,
    `pr`,
    `view`,
    `3`,
    `-R`,
    `acme/shop`,
    `--json`,
    `author,state,headRefOid,title,isDraft,mergeable,mergeStateStatus,comments,` +
    `statusCheckRollup,body,baseRefName,baseRefOid,headRefName,isCrossRepository,closingIssuesReferences,labels`,
  ]])
})

Deno.test(`a fresh read GraphQL calls UNKNOWN takes REST's mergeable: true, false or null`, async () => {
  const { fake, github } = setup()
  fake.mergeViews.set(REF, { ...MERGE_VIEW, mergeable: `UNKNOWN` })
  const answers = [[true, `MERGEABLE`], [false, `CONFLICTING`], [null, `UNKNOWN`]] as const
  for (const [rest, mergeable] of answers) {
    fake.restMergeable.set(REF, rest)
    expect(await github.mergeView(REF)).toEqual({ ...MERGE_VIEW, mergeable })
  }
  expect(fake.calls[1]).toEqual([`gh`, `api`, `repos/acme/shop/pulls/3`, `--jq`, `.mergeable`])
})

Deno.test(`a fresh read stays UNKNOWN when the REST read of mergeable fails or prints another answer`, async () => {
  const { fake, github } = setup()
  fake.mergeViews.set(REF, { ...MERGE_VIEW, mergeable: `UNKNOWN` })
  fake.failing.add(`mergeable ${REF}`)
  expect((await github.mergeView(REF)).mergeable).toBe(`UNKNOWN`)
  fake.failing.clear()
  fake.raw.set(`api repos/acme/shop/pulls/3 --jq .mergeable`, `<html>rate limited</html>`)
  expect((await github.mergeView(REF)).mergeable).toBe(`UNKNOWN`)
})

Deno.test(`a fresh read of the wrong shape or a failed one throws`, async () => {
  const { fake, github } = setup()
  await expect(github.mergeView(REF)).rejects.toThrow(`gh pr view failed`)
  fake.mergeViews.set(REF, { ...MERGE_VIEW, isDraft: `no` })
  await expect(github.mergeView(REF)).rejects.toThrow(`unexpected shape`)
})

Deno.test(`a fresh read keeps a check run's workflow name and refuses one that is not text`, async () => {
  const { fake, github } = setup()
  const run = (workflowName: unknown) => ({
    ...MERGE_VIEW,
    statusCheckRollup: [{ name: `test`, workflowName, conclusion: `SUCCESS` }],
  })
  fake.mergeViews.set(REF, run(`CI`))
  expect((await github.mergeView(REF)).statusCheckRollup).toEqual(run(`CI`).statusCheckRollup)
  fake.mergeViews.set(REF, run(7))
  await expect(github.mergeView(REF)).rejects.toThrow(`unexpected shape`)
})

Deno.test(`a PR's changed files are read with one gh pr view`, async () => {
  const { fake, github } = setup()
  fake.pullFiles.set(REF, { files: [{ path: `src/a.ts`, additions: 1 }, { path: `b.md` }] })
  expect(await github.pullFiles(REF)).toEqual([`src/a.ts`, `b.md`])
  expect(fake.calls).toEqual([[`gh`, `pr`, `view`, `3`, `-R`, `acme/shop`, `--json`, `files`]])
})

Deno.test(`a PR's changed files that cannot be read, or are of another shape, are null`, async () => {
  const { fake, github } = setup()
  expect(await github.pullFiles(REF)).toBeNull()
  fake.pullFiles.set(REF, { files: [{ path: 7 }] })
  expect(await github.pullFiles(REF)).toBeNull()
  fake.raw.set(`pr view 3 -R`, `not json`)
  expect(await github.pullFiles(REF)).toBeNull()
  expect(await github.pullFiles(`not a ref`)).toBeNull()
})

const BUMP_VIEW = {
  state: `MERGED`,
  headRefOid: `a`.repeat(40),
  headRefName: `release/v1.2.3`,
  baseRefName: `main`,
  author: { login: `acme` },
  title: `chore: release 1.2.3`,
  isDraft: false,
  mergeable: `UNKNOWN`,
  statusCheckRollup: [{ name: `ci/woodpecker/pr/ci`, conclusion: `SUCCESS` }],
  mergeCommit: { oid: `b`.repeat(40) },
  comments: [{ author: { login: `acme` }, body: `<!-- agent -->\nLooks fine.` }],
}

Deno.test(`a bump PR's read asks for its state, head, checks, merge commit and comments`, async () => {
  const { fake, github } = setup()
  fake.bumpViews.set(REF, BUMP_VIEW)
  expect(await github.bumpView(REF)).toEqual(BUMP_VIEW)
  expect(fake.calls).toEqual([[
    `gh`,
    `pr`,
    `view`,
    `3`,
    `-R`,
    `acme/shop`,
    `--json`,
    `state,headRefOid,headRefName,baseRefName,author,title,isDraft,mergeable,statusCheckRollup,mergeCommit,comments`,
  ]])
  fake.bumpViews.set(REF, { ...BUMP_VIEW, state: `OPEN`, mergeCommit: null })
  expect((await github.bumpView(REF)).mergeCommit).toBeNull()
})

Deno.test(`an open bump PR GraphQL calls UNKNOWN takes REST's mergeable; a merged one asks no REST`, async () => {
  const { fake, github } = setup()
  const open = { ...BUMP_VIEW, state: `OPEN`, mergeCommit: null }
  fake.bumpViews.set(REF, open)
  const answers = [[true, `MERGEABLE`], [false, `CONFLICTING`], [null, `UNKNOWN`]] as const
  for (const [rest, mergeable] of answers) {
    fake.restMergeable.set(REF, rest)
    expect(await github.bumpView(REF)).toEqual({ ...open, mergeable })
  }
  expect(fake.calls[1]).toEqual([`gh`, `api`, `repos/acme/shop/pulls/3`, `--jq`, `.mergeable`])
  fake.failing.add(`mergeable ${REF}`)
  expect((await github.bumpView(REF)).mergeable).toBe(`UNKNOWN`)
  fake.calls.length = 0
  fake.bumpViews.set(REF, BUMP_VIEW)
  expect(await github.bumpView(REF)).toEqual(BUMP_VIEW)
  expect(fake.calls.length).toBe(1)
})

Deno.test(`a bump PR's read of the wrong shape or a failed one throws`, async () => {
  const { fake, github } = setup()
  await expect(github.bumpView(REF)).rejects.toThrow(`gh pr view failed`)
  fake.bumpViews.set(REF, { ...BUMP_VIEW, mergeCommit: { oid: 7 } })
  await expect(github.bumpView(REF)).rejects.toThrow(`unexpected shape`)
  const { mergeCommit: _, ...noMergeCommit } = BUMP_VIEW
  fake.bumpViews.set(REF, noMergeCommit)
  await expect(github.bumpView(REF)).rejects.toThrow(`unexpected shape`)
  const { comments: __, ...noComments } = BUMP_VIEW
  fake.bumpViews.set(REF, noComments)
  await expect(github.bumpView(REF)).rejects.toThrow(`unexpected shape`)
})

/** A GraphQL page with a pending Actions job or a green commit. */
const openPull = (number: number, state = `PENDING`) => ({
  number,
  title: `feature`,
  state: `OPEN`,
  author: { login: `acme` },
  isDraft: false,
  headRefOid: `head`,
  mergeable: `MERGEABLE`,
  mergeStateStatus: `BEHIND`,
  comments: { nodes: [], pageInfo: { hasNextPage: false } },
  commits: {
    nodes: [{
      commit: {
        oid: `head`,
        statusCheckRollup: {
          state,
          contexts: {
            nodes: [{ name: `test`, status: `IN_PROGRESS`, conclusion: null }],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      },
    }],
  },
})

Deno.test(`#1566 merge snapshots keep successful aliases and pages in bounded concurrent reads`, async () => {
  const refs = Array.from({ length: 195 }, (_, i) => `acme/shop#${i + 1}`)
  let active = 0
  let peak = 0
  const sizes: number[] = []
  const github = ghCli(async (args) => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    const numbers = [...args[4].matchAll(/pullRequest\(number: (\d+)\)/g)].map((m) => +m[1])
    sizes.push(numbers.length)
    if (numbers[0] === 21) throw new Error(`HTTP 504`)
    const data = Object.fromEntries(numbers.map((n, i) => [
      `r${i}`,
      { pullRequest: n === 2 ? { ...openPull(n), state: `CLOSED` } : openPull(n === 3 ? 4 : n) },
    ]))
    const errors = numbers[0] === 1 ? [{ path: [`r0`, `pullRequest`, `comments`] }] : undefined
    const stdout = JSON.stringify({ data, errors })
    return { success: !errors, code: errors ? 1 : 0, stdout, stderr: `` }
  })
  const result = await github.mergeSnapshots(refs)
  expect(sizes).toEqual([...Array(9).fill(20), 15])
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(8)
  expect([...result.keys()]).toEqual([...refs.slice(3, 20), ...refs.slice(40)])
  expect(result.get(refs[194])).toEqual(openPull(195))
})

Deno.test(`main's commits are read newest first, a commit without checks as no state`, async () => {
  const { fake, github } = setup()
  const commits = [{ oid: `a`, state: `PENDING`, contexts: [] }, {
    oid: `b`,
    state: null,
    contexts: [],
  }]
  fake.mainCommits.set(`acme/shop`, commits)
  expect(await github.mainCommits(`acme/shop`)).toEqual(commits)
  expect(fake.calls[0].slice(0, 3)).toEqual([`gh`, `api`, `graphql`])
  expect(fake.calls[0]).toContain(`owner=acme`)
  expect(fake.calls[0]).toContain(`name=shop`)
  expect(fake.calls[0].find((arg) => arg.startsWith(`query=`))).toContain(`history(first: 20)`)
})

Deno.test(`main's commits carry their commit statuses, and a check run is left out`, async () => {
  const { fake, github } = setup()
  const url = `https://ci.example.com/repos/19/pipeline/1202/1`
  const rollup = {
    state: `FAILURE`,
    contexts: {
      nodes: [{ context: `ci/woodpecker/push/ci`, state: `FAILURE`, targetUrl: url }, {}],
    },
  }
  const commit = { oid: `a`, parents: { nodes: [] }, statusCheckRollup: rollup }
  const target = { history: { nodes: [commit] } }
  // The first read only learns the query argument, which the raw answer is keyed by.
  fake.mainCommits.set(`acme/shop`, [])
  await github.mainCommits(`acme/shop`)
  fake.raw.set(
    `api graphql -f ${fake.calls[0][4]}`,
    JSON.stringify({ data: { repository: { defaultBranchRef: { target } } } }),
  )
  expect(await github.mainCommits(`acme/shop`)).toEqual([{
    oid: `a`,
    state: `FAILURE`,
    contexts: [{ context: `ci/woodpecker/push/ci`, state: `FAILURE`, targetUrl: url }],
  }])
  expect(fake.calls[0].find((arg) => arg.startsWith(`query=`))).toContain(`... on StatusContext`)
})

Deno.test(`an open issue is found by its title's start, only when the owner opened it`, async () => {
  const { fake, github } = setup()
  const titled = (number: number, title: string, login = `acme`) => ({
    ...issue(number),
    title,
    author: { login },
  })
  fake.issues.set(`acme/shop`, [
    titled(3, `Red main: old`),
    titled(8, `Red main: by someone else`, `stranger`),
    titled(9, `About Red main: x`),
    titled(5, `Red main: newer`),
  ])
  expect(await github.openIssueByTitle(`acme/shop`, `Red main:`, `acme`)).toBe(
    `acme/shop#5`,
  )
  expect(fake.calls[1]).toContain(`--author`)
  expect(fake.calls[1]).toContain(`"Red main:" in:title`)
  fake.issues.set(`acme/shop`, [titled(8, `Red main: x`, `stranger`)])
  expect(await github.openIssueByTitle(`acme/shop`, `Red main:`, `acme`)).toBeNull()
  fake.failing.add(`acme/shop`)
  await expect(github.openIssueByTitle(`acme/shop`, `Red main:`, `acme`)).rejects.toThrow(
    `gh issue list failed`,
  )
})

Deno.test(`a created issue answers its reference with one create when every label exists`, async () => {
  const { fake, github } = setup()
  fake.issues.set(`acme/shop`, [issue(4)])
  expect(await github.createIssue(`acme/shop`, `T`, `B`, [`bug`])).toBe(`acme/shop#5`)
  expect(fake.calls).toEqual([[
    `gh`,
    `issue`,
    `create`,
    `-R`,
    `acme/shop`,
    `--title`,
    `T`,
    `--body`,
    `B`,
    `--label`,
    `bug`,
  ]])
})

Deno.test(`a missing label is created, and the issue is filed with it`, async () => {
  const { fake, github } = setup()
  fake.missingLabels.add(`p1-critical`)
  expect(await github.createIssue(`acme/shop`, `T`, `B`, [`bug`, `p1-critical`])).toBe(
    `acme/shop#1`,
  )
  expect(fake.calls.map((call) => call.slice(1, 3).join(` `))).toEqual([
    `issue create`,
    `label create`,
    `label create`,
    `issue create`,
  ])
  expect(fake.calls[3].filter((_, i, all) => all[i - 1] === `--label`)).toEqual([
    `bug`,
    `p1-critical`,
  ])
  expect(fake.issues.get(`acme/shop`)?.[0].labels).toEqual([
    { name: `bug` },
    { name: `p1-critical` },
  ])
})

Deno.test(`a label create that GitHub refuses still files the issue, without labels`, async () => {
  const { fake, github } = setup()
  fake.missingLabels.add(`bug`)
  fake.refused.add(`label-create acme/shop`)
  expect(await github.createIssue(`acme/shop`, `T`, `B`, [`bug`])).toBe(`acme/shop#1`)
  expect(fake.calls.map((call) => call.slice(1, 3).join(` `) + call.includes(`--label`))).toEqual([
    `issue createtrue`,
    `label createfalse`,
    `issue createtrue`,
    `issue createfalse`,
  ])
  expect(fake.issues.get(`acme/shop`)?.[0].labels).toEqual([])
})

Deno.test(`a create refused for another reason throws, with no label created`, async () => {
  const { fake, github } = setup()
  fake.missingLabels.add(`bug`)
  fake.refused.add(`create acme/shop`)
  await expect(github.createIssue(`acme/shop`, `T`, `B`, [`bug`])).rejects.toThrow(
    `gh issue create failed`,
  )
  expect(fake.calls.length).toBe(1)
})

Deno.test(`a label create carries the known colour and description, and none for an unknown label`, async () => {
  const { fake, github } = setup()
  fake.missingLabels.add(`p1-critical`)
  fake.missingLabels.add(`custom`)
  await github.createIssue(`acme/shop`, `T`, `B`, [`p1-critical`, `custom`])
  expect(fake.calls[1]).toEqual([
    `gh`,
    `label`,
    `create`,
    `p1-critical`,
    `-R`,
    `acme/shop`,
    `--color`,
    `B60205`,
    `--description`,
    `Urgent task or critical bug`,
  ])
  expect(fake.calls[2]).toEqual([`gh`, `label`, `create`, `custom`, `-R`, `acme/shop`])
})

Deno.test(`originLabel maps every issue source trigger to its origin label`, () => {
  expect(originLabel(`note`)).toBe(`origin-owner`)
  expect(originLabel(`docs`)).toBe(`origin-review`)
  expect(originLabel(`retro`)).toBe(`origin-review`)
  expect(originLabel(`website`)).toBe(`origin-review`)
  expect(originLabel(`product`)).toBe(`origin-review`)
  expect(originLabel(`direction`)).toBe(`origin-review`)
  expect(originLabel(`sync`)).toBe(`origin-agent`)
  expect(originLabel(`upgrade`)).toBe(`origin-agent`)
  expect(originLabel(`checks`)).toBe(`origin-agent`)
  expect(originLabel(`flaky`)).toBe(`origin-agent`)
})

Deno.test(`a missing origin label is created with its colour and description, and an existing label error still files with all labels`, async () => {
  const { fake, github } = setup()
  fake.missingLabels.add(`origin-agent`)
  expect(await github.createIssue(`acme/shop`, `T`, `B`, [`bug`, `p1-critical`, `origin-agent`]))
    .toBe(`acme/shop#1`)
  expect(fake.calls.find((call) => call[1] === `label` && call[3] === `origin-agent`)).toEqual([
    `gh`,
    `label`,
    `create`,
    `origin-agent`,
    `-R`,
    `acme/shop`,
    `--color`,
    `D4C5F9`,
    `--description`,
    `An agent filed it while doing other work`,
  ])
  expect(fake.issues.get(`acme/shop`)?.[0].labels).toEqual([
    { name: `bug` },
    { name: `p1-critical` },
    { name: `origin-agent` },
  ])
})

Deno.test(`a refused origin label is dropped first so priority and type labels stay`, async () => {
  const calls: string[][] = []
  const github = ghCli((argv) => {
    calls.push(argv)
    if (argv[1] === `label`) {
      return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `forbidden` })
    }
    if (argv.includes(`origin-agent`)) {
      return Promise.resolve({
        success: false,
        code: 1,
        stdout: ``,
        stderr: `could not add label: 'origin-agent' not found`,
      })
    }
    return Promise.resolve({
      success: true,
      code: 0,
      stdout: `https://github.com/acme/shop/issues/9\n`,
      stderr: ``,
    })
  })
  expect(await github.createIssue(`acme/shop`, `T`, `B`, [`bug`, `p1-critical`, `origin-agent`]))
    .toBe(`acme/shop#9`)
  const creates = calls.filter((call) => call[1] === `issue` && call[2] === `create`)
  expect(creates.map((call) => call.filter((_, i, all) => all[i - 1] === `--label`))).toEqual([
    [`bug`, `p1-critical`, `origin-agent`],
    [`bug`, `p1-critical`, `origin-agent`],
    [`bug`, `p1-critical`],
  ])
})

Deno.test(`ensureLabels creates each origin label best-effort and ignores errors`, async () => {
  const calls: string[][] = []
  const github = ghCli((argv) => {
    calls.push(argv)
    return Promise.reject(new Error(`label already exists`))
  })
  await github.ensureLabels(`acme/shop`, ORIGIN_LABELS)
  expect(calls).toEqual([
    [
      `gh`,
      `label`,
      `create`,
      `origin-owner`,
      `-R`,
      `acme/shop`,
      `--color`,
      `0E8A16`,
      `--description`,
      `The owner asked for it or wrote it`,
    ],
    [
      `gh`,
      `label`,
      `create`,
      `origin-review`,
      `-R`,
      `acme/shop`,
      `--color`,
      `BFD4F2`,
      `--description`,
      `Filed by a daily or weekly review`,
    ],
    [
      `gh`,
      `label`,
      `create`,
      `origin-agent`,
      `-R`,
      `acme/shop`,
      `--color`,
      `D4C5F9`,
      `--description`,
      `An agent filed it while doing other work`,
    ],
  ])
})

Deno.test(`an issue with a marker is found only when the owner opened it, by its UUID alone`, async () => {
  const { fake, github } = setup()
  const id = `019a0000-0000-7000-8000-000000000001`
  const marker = `<!-- owner-note ${id} -->`
  fake.stepHits.set(`acme/shop`, [
    { number: 2, body: `names ${id} only`, author: { login: `acme` } },
    { number: 3, body: marker, author: { login: `stranger` } },
    { number: 4, body: null, author: null },
    { number: 5, body: `x\n${marker}\n`, author: { login: `acme` } },
  ])
  expect(await github.issueWithMarker(`acme/shop`, marker)).toBe(`acme/shop#5`)
  const list = [`gh`, `issue`, `list`, `-R`, `acme/shop`, `--state`, `all`]
  expect(fake.calls.slice(1)).toEqual([
    [...list, `--limit`, `100`, `--json`, `number,body,author`],
    [...list, `--search`, `"${id}" in:body`, `--json`, `number,body,author`],
  ])
  fake.stepHits.set(`acme/shop`, [{ number: 3, body: marker, author: { login: `stranger` } }])
  expect(await github.issueWithMarker(`acme/shop`, marker)).toBeNull()
  await expect(github.issueWithMarker(`acme/shop`, `<!-- owner-note x -->`)).rejects.toThrow(
    `holds no UUID`,
  )
  fake.stepHits.delete(`acme/shop`)
  await expect(github.issueWithMarker(`acme/shop`, marker)).rejects.toThrow(
    `gh issue list failed`,
  )
})

Deno.test(`a marked issue the newest issues show is found without a search`, async () => {
  const { fake, github } = setup()
  const marker = `<!-- owner-note 019a0000-0000-7000-8000-000000000001 -->`
  fake.recent.set(`acme/shop`, [
    { number: 3, body: marker, author: { login: `stranger` } },
    { number: 4, body: null, author: null },
    { number: 5, body: `x\n${marker}\n`, author: { login: `acme` } },
  ])
  expect(await github.issueWithMarker(`acme/shop`, marker)).toBe(`acme/shop#5`)
  expect(fake.calls.filter((argv) => argv.includes(`--search`))).toEqual([])
})

Deno.test(`a marker only an outsider's newest issue holds is not found`, async () => {
  const { fake, github } = setup()
  const marker = `<!-- owner-note 019a0000-0000-7000-8000-000000000001 -->`
  fake.recent.set(`acme/shop`, [{ number: 3, body: marker, author: { login: `stranger` } }])
  fake.stepHits.set(`acme/shop`, [])
  expect(await github.issueWithMarker(`acme/shop`, marker)).toBeNull()
})

Deno.test(`a failed list of the newest issues throws before any search`, async () => {
  const { fake, github } = setup()
  const marker = `<!-- owner-note 019a0000-0000-7000-8000-000000000001 -->`
  fake.refused.add(`list acme/shop`)
  fake.stepHits.set(`acme/shop`, [])
  await expect(github.issueWithMarker(`acme/shop`, marker)).rejects.toThrow(
    `gh issue list failed`,
  )
  expect(fake.calls.filter((argv) => argv.includes(`--search`))).toEqual([])
})

Deno.test(`a refused create, or one that prints no address, throws`, async () => {
  const { fake, github } = setup()
  fake.refused.add(`create acme/shop`)
  await expect(github.createIssue(`acme/shop`, `T`, `B`, [])).rejects.toThrow(
    `gh issue create failed: GitHub refused`,
  )
  fake.raw.set(`issue create -R acme/shop`, `done\n`)
  await expect(github.createIssue(`acme/shop`, `T`, `B`, [])).rejects.toThrow(
    `printed no issue address`,
  )
  await expect(github.createIssue(`acme/..`, `T`, `B`, [])).rejects.toThrow(`no owner/repo#n`)
})

Deno.test(`a main read that fails, or answers no default branch, throws`, async () => {
  const { fake, github } = setup()
  await expect(github.mainCommits(`acme/shop`)).rejects.toThrow(`gh api graphql failed`)
  fake.raw.set(
    `api graphql -f ${fake.calls[0][4]}`,
    JSON.stringify({ data: { repository: { defaultBranchRef: null } } }),
  )
  await expect(github.mainCommits(`acme/shop`)).rejects.toThrow(`unexpected shape`)
})

Deno.test(`a repository named . or .. never reaches the main read`, async () => {
  const { fake, github } = setup()
  await expect(github.mainCommits(`acme/..`)).rejects.toThrow(`no owner/repo#n`)
  expect(fake.calls).toEqual([])
})

Deno.test(`dropping [WIP] sets the title on the named repository`, async () => {
  const { fake, github } = setup()
  await github.dropWip(REF, `feat: thing`)
  expect(fake.calls).toEqual([
    [`gh`, `pr`, `edit`, `3`, `--repo`, `acme/shop`, `--title`, `feat: thing`],
  ])
})

const SHA = `a`.repeat(40)
const POSTED = {
  state: `success` as const,
  context: `ci/woodpecker/pr/ci`,
  targetUrl: `https://ci.example.com/repos/19/pipeline/3153/2`,
  description: `Reposted`,
}

Deno.test(`a status post sends the state, context, link and description to the commit`, async () => {
  const { fake, github } = setup()
  await github.postStatus(`acme/shop`, SHA, POSTED)
  expect(fake.calls).toEqual([[
    `gh`,
    `api`,
    `repos/acme/shop/statuses/${SHA}`,
    `--method`,
    `POST`,
    `-f`,
    `state=success`,
    `-f`,
    `context=ci/woodpecker/pr/ci`,
    `-f`,
    `target_url=https://ci.example.com/repos/19/pipeline/3153/2`,
    `-f`,
    `description=Reposted`,
  ]])
})

Deno.test(`a status post GitHub refuses throws with GitHub's error`, async () => {
  const { fake, github } = setup()
  fake.refused.add(`status acme/shop`)
  await expect(github.postStatus(`acme/shop`, SHA, POSTED)).rejects.toThrow(
    `gh api repos/acme/shop/statuses/${SHA} failed: HTTP 422`,
  )
})

Deno.test(`a status post to a malformed repository or commit never reaches gh`, async () => {
  const { fake, github } = setup()
  await expect(github.postStatus(`acme/..`, SHA, POSTED)).rejects.toThrow(`no owner/repo#n`)
  await expect(github.postStatus(`acme/shop`, `../x`, POSTED)).rejects.toThrow(`no commit`)
  expect(fake.calls).toEqual([])
})

const MARKER = `<!-- ci-trigger ${SHA} -->`
const OLD_MARKER = `<!-- ci-trigger ${`b`.repeat(40)} -->`
/** The body `triggerPipeline` last wrote to {@link REF}. */
const written = (fake: FakeGh) => fake.pullBodies.get(REF)

Deno.test(`triggering a pipeline appends a hidden line naming the head to the PR body`, async () => {
  const { fake, github } = setup()
  fake.pullBodies.set(REF, `Fixes #2`)
  await github.triggerPipeline(REF, SHA)
  expect(written(fake)).toBe(`Fixes #2\n\n${MARKER}`)
  expect(fake.triggered).toEqual([REF])
  expect(fake.calls).toEqual([
    [`gh`, `api`, `repos/acme/shop/pulls/3`, `--jq`, PULL_BODY_JQ],
    [
      `gh`,
      `api`,
      `--method`,
      `PATCH`,
      `repos/acme/shop/pulls/3`,
      `-f`,
      `body=Fixes #2\n\n${MARKER}`,
    ],
  ])
})

Deno.test(`triggering a pipeline replaces the line an earlier head left`, async () => {
  const { fake, github } = setup()
  fake.pullBodies.set(REF, `Fixes #2\n\n${OLD_MARKER}`)
  await github.triggerPipeline(REF, SHA)
  expect(written(fake)).toBe(`Fixes #2\n\n${MARKER}`)
})

Deno.test(`triggering a pipeline again at the same head removes its line, so the body still changes`, async () => {
  const { fake, github } = setup()
  fake.pullBodies.set(REF, `Fixes #2\n\n${MARKER}`)
  await github.triggerPipeline(REF, SHA)
  expect(written(fake)).toBe(`Fixes #2`)
  await github.triggerPipeline(REF, SHA)
  expect(written(fake)).toBe(`Fixes #2\n\n${MARKER}`)
})

Deno.test(`triggering a pipeline on an empty body writes the line alone`, async () => {
  const { fake, github } = setup()
  await github.triggerPipeline(REF, SHA)
  expect(written(fake)).toBe(MARKER)
})

Deno.test(`a trigger at a malformed head or pull request never reaches gh`, async () => {
  const { fake, github } = setup()
  await expect(github.triggerPipeline(REF, `../x`)).rejects.toThrow(`no commit sha`)
  await expect(github.triggerPipeline(REF, `A`.repeat(40))).rejects.toThrow(`no commit sha`)
  await expect(github.triggerPipeline(`acme/..#3`, SHA)).rejects.toThrow(`no owner/repo#n`)
  expect(fake.calls).toEqual([])
})

Deno.test(`a trigger whose body read or write fails throws without the body's text`, async () => {
  const secret = `the body names a secret`
  const fails = (failing: `read` | `write`) =>
    ghCli((argv) => {
      const write = argv.includes(`PATCH`)
      const fail = write === (failing === `write`)
      return Promise.resolve({
        success: !fail,
        code: fail ? 1 : 0,
        stdout: fail ? `` : `${secret}\n`,
        stderr: fail ? `gh: ${secret} (HTTP 422)` : ``,
      })
    })
  for (const failing of [`read`, `write`] as const) {
    const error = await fails(failing).triggerPipeline(REF, SHA).catch((error) => error)
    expect(error.message).toBe(`gh api repos/acme/shop/pulls/3 failed (HTTP 422)`)
  }
})

Deno.test(`the merge squashes, deletes the branch and pins the head commit`, async () => {
  const { fake, github } = setup()
  await github.mergePull(REF, `a`.repeat(40))
  expect(fake.calls).toEqual([[
    `gh`,
    `pr`,
    `merge`,
    `3`,
    `--repo`,
    `acme/shop`,
    `--squash`,
    `--delete-branch`,
    `--match-head-commit`,
    `a`.repeat(40),
  ]])
})

Deno.test(`mergePull supports merge commits when requested`, async () => {
  const { fake, github } = setup()
  await github.mergePull(REF, `a`.repeat(40), `merge`)
  expect(fake.calls).toEqual([[
    `gh`,
    `pr`,
    `merge`,
    `3`,
    `--repo`,
    `acme/shop`,
    `--merge`,
    `--delete-branch`,
    `--match-head-commit`,
    `a`.repeat(40),
  ]])
})

Deno.test(`allowsMergeCommit reads the repository setting and throws on unexpected answers`, async () => {
  const { fake, github } = setup()
  expect(await github.allowsMergeCommit(`acme/shop`)).toBe(true)
  fake.allowMergeCommit.set(`acme/shop`, false)
  expect(await github.allowsMergeCommit(`acme/shop`)).toBe(false)
  fake.failing.add(`acme/shop`)
  await expect(github.allowsMergeCommit(`acme/shop`)).rejects.toThrow(`HTTP 502`)
  fake.calls.length = 0
  await expect(github.allowsMergeCommit(`..`)).rejects.toThrow(`no owner/repo#n`)
  expect(fake.calls).toEqual([])
})

Deno.test(`deleteBranch deletes remote branches, ignores missing ones, and refuses default or unsafe names`, async () => {
  const { fake, github } = setup()
  await github.deleteBranch(`acme/shop`, `train/abc1234-1`)
  expect(fake.deletedBranches).toEqual([`acme/shop:train/abc1234-1`])
  fake.calls.length = 0
  await expect(github.deleteBranch(`acme/shop`, `main`)).rejects.toThrow(`refuses`)
  await expect(github.deleteBranch(`acme/shop`, `master`)).rejects.toThrow(`refuses`)
  await expect(github.deleteBranch(`acme/shop`, `a..b`)).rejects.toThrow(`no branch name`)
  expect(fake.calls).toEqual([])
  fake.refused.add(`delete-branch acme/shop:train/locked`)
  await expect(github.deleteBranch(`acme/shop`, `train/locked`)).rejects.toThrow(
    `gh api delete branch failed`,
  )
})

Deno.test(`openTrainPulls lists only the owner's non-fork engine-marked train PRs oldest first`, async () => {
  const { fake, github } = setup()
  const sha = `a`.repeat(40)
  const markerBody = `<!-- agent -->\n<!-- issuemill-merge-train -->\n`
  fake.titledPulls.set(`acme/shop`, [
    {
      number: 9,
      title: `[Train] Merge 3 reviewed PRs`,
      headRefName: `train/abc-2`,
      headRefOid: sha,
      author: { login: `acme` },
      isCrossRepository: false,
      body: markerBody,
    },
    {
      number: 4,
      title: `feat: renamed train`,
      headRefName: `train/abc-1`,
      headRefOid: sha,
      author: { login: `acme` },
      isCrossRepository: false,
      body: markerBody,
    },
    {
      number: 3,
      title: `[Train] hand-made wave`,
      headRefName: `train/wave2-a`,
      headRefOid: sha,
      author: { login: `acme` },
      isCrossRepository: false,
      body: `Hand-made train without marker.`,
    },
    {
      number: 5,
      title: `[Train] outsider`,
      headRefName: `train/other`,
      headRefOid: sha,
      author: { login: `other` },
      isCrossRepository: false,
      body: markerBody,
    },
    {
      number: 6,
      title: `[Train] fork`,
      headRefName: `train/fork`,
      headRefOid: sha,
      author: { login: `acme` },
      isCrossRepository: true,
      body: markerBody,
    },
    {
      number: 7,
      title: `feat: normal pr`,
      headRefName: `feat/normal`,
      headRefOid: sha,
      author: { login: `acme` },
      isCrossRepository: false,
      body: ``,
    },
  ])
  expect(await github.openTrainPulls(`acme/shop`)).toEqual([
    { number: 4, title: `feat: renamed train`, headRefName: `train/abc-1`, headRefOid: sha },
    {
      number: 9,
      title: `[Train] Merge 3 reviewed PRs`,
      headRefName: `train/abc-2`,
      headRefOid: sha,
    },
  ])
})

Deno.test(`removing a label edits the issue on the named repository`, async () => {
  const { fake, github } = setup()
  await github.removeLabel(REF, `needs-decision`)
  expect(fake.calls).toEqual([
    [`gh`, `issue`, `edit`, `3`, `-R`, `acme/shop`, `--remove-label`, `needs-decision`],
  ])
})

Deno.test(`a refused label removal throws with GitHub's error`, async () => {
  const { fake, github } = setup()
  fake.refused.add(`label ${REF}`)
  await expect(github.removeLabel(REF, `needs-decision`)).rejects.toThrow(
    `gh issue edit failed: GitHub refused`,
  )
})

Deno.test(`adding a label edits the issue on the named repository`, async () => {
  const { fake, github } = setup()
  await github.addLabel(REF, `p3-medium`)
  expect(fake.calls).toEqual([
    [`gh`, `issue`, `edit`, `3`, `-R`, `acme/shop`, `--add-label`, `p3-medium`],
  ])
})

Deno.test(`a refused label addition throws with GitHub's error`, async () => {
  const { fake, github } = setup()
  fake.refused.add(`label ${REF}`)
  await expect(github.addLabel(REF, `p3-medium`)).rejects.toThrow(
    `gh issue edit failed: GitHub refused`,
  )
})

Deno.test(`the step search looks for the issue in every body of its repository, open or closed`, async () => {
  const { fake, github } = setup()
  const hits = [{ number: 4, body: `Step of #3`, author: { login: `acme` } }]
  fake.stepHits.set(`acme/shop`, hits)
  expect(await github.stepIssues(REF)).toEqual(hits)
  expect(fake.calls.slice(1)).toEqual([[
    `gh`,
    `issue`,
    `list`,
    `-R`,
    `acme/shop`,
    `--state`,
    `all`,
    `--search`,
    `"${REF}" in:body`,
    `--limit`,
    `100`,
    `--json`,
    `number,body,author`,
  ]])
})

Deno.test(`a refused close throws with GitHub's error`, async () => {
  const { fake, github } = setup()
  fake.refused.add(`close ${REF}`)
  await expect(github.closeIssue(REF, `done`)).rejects.toThrow(
    `gh issue close failed: GitHub refused`,
  )
})

Deno.test(`a refused title edit, merge or comment throws with GitHub's error`, async () => {
  const { fake, github } = setup()
  fake.refused.add(`edit ${REF}`).add(`merge ${REF}`).add(`comment ${REF}`)
  await expect(github.dropWip(REF, `x`)).rejects.toThrow(`gh pr edit failed: GitHub refused`)
  await expect(github.mergePull(REF, `a`)).rejects.toThrow(
    `gh pr merge failed: X Pull request acme/shop#3 is not mergeable`,
  )
  await expect(github.commentPull(REF, `x`)).rejects.toThrow(`gh pr comment failed: GitHub refused`)
})

Deno.test(`a pull request comment goes to the named repository with its body as one argument`, async () => {
  const { fake, github } = setup()
  await github.commentPull(REF, `<!-- agent -->\nline two`)
  expect(fake.calls).toEqual([
    [`gh`, `pr`, `comment`, `3`, `--repo`, `acme/shop`, `--body`, `<!-- agent -->\nline two`],
  ])
})

Deno.test(`pullsOnBranch lists the branch's pull requests in every state, leaving out a fork's`, async () => {
  const { fake, github } = setup()
  const own = { number: 4, headRefOid: `a`.repeat(40), isCrossRepository: false, state: `MERGED` }
  const fork = { ...own, number: 5, isCrossRepository: true }
  fake.branchPulls.set(`acme/shop:release/v1.2.3`, [own, fork])
  expect(await github.pullsOnBranch(`acme/shop`, `release/v1.2.3`)).toEqual([
    { number: 4, headRefOid: `a`.repeat(40), state: `merged` },
  ])
  expect(fake.calls[0]).toEqual([
    `gh`,
    `pr`,
    `list`,
    `-R`,
    `acme/shop`,
    `--head`,
    `release/v1.2.3`,
    `--state`,
    `all`,
    `--limit`,
    `100`,
    `--json`,
    `number,headRefOid,isCrossRepository,state`,
  ])
  expect(await github.pullsOnBranch(`acme/shop`, `release/v9.9.9`)).toEqual([])
  fake.branchPulls.set(`acme/shop:release/v1.2.3`, [{ ...own, state: `DRAFT` }])
  await expect(github.pullsOnBranch(`acme/shop`, `release/v1.2.3`)).rejects.toThrow(
    `unexpected shape`,
  )
  fake.branchPulls.set(`acme/shop:release/v1.2.3`, [{ number: `4` }])
  await expect(github.pullsOnBranch(`acme/shop`, `release/v1.2.3`)).rejects.toThrow(
    `unexpected shape`,
  )
  fake.failing.add(`acme/shop`)
  await expect(github.pullsOnBranch(`acme/shop`, `release/v1.2.3`)).rejects.toThrow(
    `gh pr list failed`,
  )
})

Deno.test(`tagContains is true when the tag is at or past the commit, false when the commit is newer, and null when the tag does not exist`, async () => {
  const { fake, github } = setup()
  const commit = `b`.repeat(40)
  for (
    const [status, contained] of [
      [`identical`, true],
      [`behind`, true],
      [`ahead`, false],
      [`diverged`, false],
    ] as const
  ) {
    fake.compares.set(`acme/shop:v1.2.3...${commit}`, status)
    expect(await github.tagContains(`acme/shop`, `v1.2.3`, commit)).toBe(contained)
  }
  expect(fake.calls.at(-1)).toEqual([
    `gh`,
    `api`,
    `repos/acme/shop/compare/v1.2.3...${commit}`,
    `--jq`,
    `.status`,
  ])
  expect(await github.tagContains(`acme/shop`, `v0.0.0`, commit)).toBeNull()
  const gone = ghCli(() =>
    Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `HTTP 410: Gone` })
  )
  expect(await gone.tagContains(`acme/shop`, `v1.2.3`, commit)).toBeNull()
})

Deno.test(`tagContains throws on another failure or an unknown status`, async () => {
  const { fake, github } = setup()
  const commit = `b`.repeat(40)
  fake.compares.set(`acme/shop:v1.2.3...${commit}`, `sideways`)
  await expect(github.tagContains(`acme/shop`, `v1.2.3`, commit)).rejects.toThrow(
    `gh api compare answered sideways`,
  )
  fake.failing.add(`acme/shop:v1.2.3...${commit}`)
  await expect(github.tagContains(`acme/shop`, `v1.2.3`, commit)).rejects.toThrow(
    `gh api compare failed: HTTP 502`,
  )
})

Deno.test(`tagContains refuses a malformed repository, tag or commit before any gh call`, async () => {
  const { fake, github } = setup()
  const commit = `b`.repeat(40)
  await expect(github.tagContains(`acme/..`, `v1.2.3`, commit)).rejects.toThrow(`no owner/repo#n`)
  for (const tag of [`--jq=x`, `v1..2`, `v1#2`, `a b`]) {
    await expect(github.tagContains(`acme/shop`, tag, commit)).rejects.toThrow(`is no tag name`)
  }
  for (const sha of [`b`.repeat(39), `B`.repeat(40), `main`]) {
    await expect(github.tagContains(`acme/shop`, `v1.2.3`, sha)).rejects.toThrow(
      `is no commit sha`,
    )
  }
  expect(fake.calls).toEqual([])
})

Deno.test(`pullsOnBranch refuses a malformed repository or branch before any gh call`, async () => {
  const { fake, github } = setup()
  await expect(github.pullsOnBranch(`..`, `release/v1.2.3`)).rejects.toThrow(`no owner/repo#n`)
  await expect(github.pullsOnBranch(`acme/shop`, `--state=x`)).rejects.toThrow(
    `no branch name`,
  )
  expect(fake.calls).toEqual([])
})

Deno.test(`openPullsTitled lists the owner's open PRs into main with the title, [WIP] or not, oldest first`, async () => {
  const { fake, github } = setup()
  const title = `chore: release 1.2.3`
  const pull = (number: number, over: Record<string, unknown> = {}) => ({
    number,
    title,
    author: { login: `acme` },
    headRefName: `chore/release-${number}`,
    headRefOid: `a`.repeat(40),
    isCrossRepository: false,
    ...over,
  })
  fake.titledPulls.set(`acme/shop`, [
    pull(9, { title: `[WIP] ${title}` }),
    pull(4),
    pull(3, { author: { login: `mallory` } }),
    pull(2, { isCrossRepository: true }),
    pull(1, { title: `${title}0` }),
  ])
  expect(
    (await github.openPullsTitled(`acme/shop`, title)).map((found) => [found.number, found.title]),
  )
    .toEqual([[4, title], [9, `[WIP] ${title}`]])
  expect(fake.calls[0]).toEqual([
    `gh`,
    `pr`,
    `list`,
    `-R`,
    `acme/shop`,
    `--base`,
    `main`,
    `--state`,
    `open`,
    `--limit`,
    `1000`,
    `--json`,
    `number,title,author,headRefName,headRefOid,isCrossRepository`,
  ])
  fake.titledPulls.set(`acme/shop`, [{ number: `4` }])
  await expect(github.openPullsTitled(`acme/shop`, title)).rejects.toThrow(`unexpected shape`)
  fake.failing.add(`acme/shop`)
  await expect(github.openPullsTitled(`acme/shop`, title)).rejects.toThrow(`gh pr list failed`)
  fake.calls.length = 0
  await expect(github.openPullsTitled(`..`, title)).rejects.toThrow(`no owner/repo#n`)
  expect(fake.calls).toEqual([])
})

Deno.test(`createPull opens the branch's pull request and answers it as owner/repo#n`, async () => {
  const { fake, github } = setup()
  const body = `<!-- agent -->\nThe bump.`
  const created = await github.createPull(
    `acme/shop`,
    `main`,
    `release/v1.2.3`,
    `chore: release 1.2.3`,
    body,
  )
  expect(created).toBe(`acme/shop#1`)
  expect(fake.calls).toEqual([
    [
      `gh`,
      `pr`,
      `create`,
      `-R`,
      `acme/shop`,
      `--base`,
      `main`,
      `--head`,
      `release/v1.2.3`,
      `--title`,
      `chore: release 1.2.3`,
      `--body`,
      body,
    ],
  ])
})

Deno.test(`createPull throws when gh fails, prints no address, or a name is malformed`, async () => {
  const { fake, github } = setup()
  const create = (repo: string, base = `main`, head = `release/v1.2.3`) =>
    github.createPull(repo, base, head, `t`, `b`)
  await expect(create(`..`)).rejects.toThrow(`no owner/repo#n`)
  await expect(create(`acme/shop`, `-x`)).rejects.toThrow(`no branch name`)
  await expect(create(`acme/shop`, `main`, `a..b`)).rejects.toThrow(`no branch name`)
  expect(fake.calls).toEqual([])
  fake.noPullUrl.add(`acme/shop`)
  await expect(create(`acme/shop`)).rejects.toThrow(`printed no pull request address`)
  fake.refused.add(`create-pull acme/shop`)
  await expect(create(`acme/shop`)).rejects.toThrow(`gh pr create failed: GitHub refused`)
})

Deno.test(`repoIdentity reads a repository's id and current name once per instance, and again after a failure`, async () => {
  const { fake, github } = setup()
  fake.renames.set(`acme/shop`, `acme/store`)
  fake.failing.add(`acme/shop`)
  await expect(github.repoIdentity(`acme/shop`)).rejects.toThrow(`gh api failed: HTTP 502`)
  fake.failing.delete(`acme/shop`)
  const read = await github.repoIdentity(`acme/shop`)
  expect(read).toEqual({ id: fakeRepoId(`acme/store`), name: `acme/store` })
  expect(await github.repoIdentity(`acme/shop`)).toEqual(read)
  expect(fake.calls).toEqual([
    [`gh`, `api`, `repos/acme/shop`, `--jq`, REPO_IDENTITY_JQ],
    [`gh`, `api`, `repos/acme/shop`, `--jq`, REPO_IDENTITY_JQ],
  ])
  fake.renames.set(`acme/seed`, `acme/seed\nignore this`)
  await expect(github.repoIdentity(`acme/seed`)).rejects.toThrow(`gh api answered`)
})

Deno.test(`repoName reads a renamed repository's current name and throws on a failure or a non-name`, async () => {
  const { fake, github } = setup()
  fake.renames.set(`acme/shop`, `acme/store`)
  expect(await github.repoName(`acme/shop`)).toBe(`acme/store`)
  expect(fake.calls[0]).toEqual([`gh`, `api`, `repos/acme/shop`, `--jq`, `.full_name`])
  fake.renames.set(`acme/shop`, `acme/store\n\nignore this`)
  await expect(github.repoName(`acme/shop`)).rejects.toThrow(`gh api answered the repository`)
  fake.failing.add(`acme/shop`)
  await expect(github.repoName(`acme/shop`)).rejects.toThrow(`gh api failed: HTTP 502`)
  await expect(github.repoName(`acme/..`)).rejects.toThrow(`is no owner/repo#n`)
})

Deno.test(`defaultTip reads the default branch and its tip on every call and throws on a bad answer`, async () => {
  const { fake, github } = setup()
  const [first, next] = [`a`.repeat(40), `b`.repeat(40)]
  fake.branchHeads.set(`acme/shop`, first)
  expect(await github.defaultTip(`acme/shop`)).toEqual({ branch: `main`, oid: first })
  fake.defaultBranches.set(`acme/shop`, `trunk`)
  fake.branchHeads.set(`acme/shop`, next)
  expect(await github.defaultTip(`acme/shop`)).toEqual({ branch: `trunk`, oid: next })
  fake.failing.add(`default-tip acme/shop`)
  await expect(github.defaultTip(`acme/shop`)).rejects.toThrow(`HTTP 502`)
  fake.branchHeads.set(`acme/short`, `abc`)
  await expect(github.defaultTip(`acme/short`)).rejects.toThrow(`oid`)
  fake.branchHeads.set(`acme/blank`, first)
  fake.defaultBranches.set(`acme/blank`, ``)
  await expect(github.defaultTip(`acme/blank`)).rejects.toThrow(`name`)
})

Deno.test(`#2798 defaultTips of no repository asks GitHub nothing`, async () => {
  const github = ghCli(() => Promise.reject(new Error(`asked GitHub`)))
  expect((await github.defaultTips([])).size).toBe(0)
})

Deno.test(`#2798 defaultTips reads every tip in one query and keeps a failure to its repository`, async () => {
  const { fake, github } = setup()
  const [shop, store] = [`a`.repeat(40), `b`.repeat(40)]
  fake.branchHeads.set(`acme/shop`, shop)
  fake.branchHeads.set(`acme/store`, store)
  fake.defaultBranches.set(`acme/store`, `trunk`)
  fake.branchHeads.set(`acme/short`, `abc`)
  fake.failing.add(`default-tip acme/lost`)
  const tips = await github.defaultTips([`acme/shop`, `acme/lost`, `acme/short`, `acme/store`])
  expect(fake.calls).toHaveLength(1)
  expect(tips.get(`acme/shop`)).toEqual({ branch: `main`, oid: shop })
  expect(tips.get(`acme/store`)).toEqual({ branch: `trunk`, oid: store })
  expect(tips.get(`acme/lost`)).toBeInstanceOf(Error)
  expect(tips.get(`acme/short`)).toBeInstanceOf(Error)
})

Deno.test(`defaultBranch reads a repository's default branch and throws on a failure or an empty answer`, async () => {
  const { fake, github } = setup()
  fake.defaultBranches.set(`acme/shop`, `trunk`)
  expect(await github.defaultBranch(`acme/shop`)).toBe(`trunk`)
  expect(fake.calls[0]).toEqual([`gh`, `api`, `repos/acme/shop`, `--jq`, `.default_branch`])
  fake.failing.add(`default-branch acme/store`)
  await expect(github.defaultBranch(`acme/store`)).rejects.toThrow(`gh api failed: HTTP 502`)
  fake.defaultBranches.set(`acme/blank`, ``)
  await expect(github.defaultBranch(`acme/blank`)).rejects.toThrow(`answered no default branch`)
})

Deno.test(`#1857 defaultBranch sees a changed default branch on the next call`, async () => {
  const { fake, github } = setup()
  expect(await github.defaultBranch(`acme/shop`)).toBe(`main`)
  fake.defaultBranches.set(`acme/shop`, `trunk`)
  expect(await github.defaultBranch(`acme/shop`)).toBe(`trunk`)
})

Deno.test(`#1857 concurrent defaultBranch calls share one read`, async () => {
  const { fake, github } = setup()
  const both = [github.defaultBranch(`acme/shop`), github.defaultBranch(`acme/shop`)]
  expect(await Promise.all(both)).toEqual([`main`, `main`])
  expect(fake.calls).toHaveLength(1)
})

Deno.test(`#1857 defaultBranch reads again after a failed read`, async () => {
  const { fake, github } = setup()
  fake.failing.add(`default-branch acme/shop`)
  await expect(github.defaultBranch(`acme/shop`)).rejects.toThrow(`HTTP 502`)
  fake.failing.delete(`default-branch acme/shop`)
  expect(await github.defaultBranch(`acme/shop`)).toBe(`main`)
})

Deno.test(`open issue texts request one past 100 to detect a cut without a search`, async () => {
  const { fake, github } = setup()
  const named = Object.assign(issue(4), { body: `fixes the spec` })
  const deleted = Object.assign(issue(6), { body: null, author: null })
  fake.issues.set(`acme/shop`, [named, deleted])
  expect(await github.openIssueTexts(`acme/shop`)).toEqual([
    {
      number: 4,
      title: `Issue 4`,
      body: `fixes the spec`,
      author: `acme`,
      mergedAt: null,
      closedAt: null,
      mergeCommit: null,
    },
    {
      number: 6,
      title: `Issue 6`,
      body: ``,
      author: null,
      mergedAt: null,
      closedAt: null,
      mergeCommit: null,
    },
  ])
  expect(fake.calls[0]).toEqual([
    `gh`,
    `issue`,
    `list`,
    `-R`,
    `acme/shop`,
    `--state`,
    `open`,
    `--author`,
    `acme`,
    `--limit`,
    `101`,
    `--json`,
    `number,title,body,author`,
  ])
  fake.failing.add(`acme/shop`)
  await expect(github.openIssueTexts(`acme/shop`)).rejects.toThrow(`gh issue list failed`)
})

Deno.test(`closed issue texts list the author's closed issues matching the title with their close time`, async () => {
  const { fake, github } = setup()
  const closed = (number: number, closedAt: unknown, body: unknown = `names a pipeline`) => ({
    number,
    title: `Red main: ci failed`,
    body,
    author: { login: `acme` },
    closedAt,
  })
  fake.raw.set(
    `issue list -R acme/shop`,
    JSON.stringify([closed(9, `2026-12-15T10:00:00Z`), closed(8, null, null)]),
  )
  const text = { title: `Red main: ci failed`, author: `acme`, mergedAt: null, mergeCommit: null }
  expect(await github.closedIssueTexts(`acme/shop`, `Red main:`, `acme`)).toEqual([
    { number: 9, ...text, body: `names a pipeline`, closedAt: `2026-12-15T10:00:00Z` },
    { number: 8, ...text, body: ``, closedAt: null },
  ])
  expect(fake.calls[1]).toEqual([
    `gh`,
    `issue`,
    `list`,
    `-R`,
    `acme/shop`,
    `--state`,
    `closed`,
    `--author`,
    `acme`,
    `--search`,
    `"Red main:" in:title sort:created-desc`,
    `--limit`,
    `30`,
    `--json`,
    `number,title,body,author,closedAt`,
  ])
  fake.raw.clear()
  fake.failing.add(`acme/shop`)
  await expect(github.closedIssueTexts(`acme/shop`, `Red main:`, `acme`)).rejects.toThrow(
    `gh issue list failed`,
  )
})

Deno.test(`closed issue texts of a renamed repository search its current name, newest first`, async () => {
  const { fake, github } = setup()
  fake.renames.set(`acme/shop`, `acme/store`)
  fake.raw.set(`issue list -R acme/store`, `[]`)
  fake.raw.set(`issue list -R acme/shop`, `[]`)
  await github.closedIssueTexts(`acme/shop`, `Red main:`, `acme`)
  const list = fake.calls.find(([, a, b]) => a === `issue` && b === `list`)!
  expect([list[4], list[10]]).toEqual([`acme/store`, `"Red main:" in:title sort:created-desc`])
})

Deno.test(`closed issue texts reject when the repository's current name cannot be read`, async () => {
  const { fake, github } = setup()
  fake.raw.set(`issue list -R acme/shop`, `[]`)
  fake.failing.add(`acme/shop`)
  await expect(github.closedIssueTexts(`acme/shop`, `Red main:`, `acme`)).rejects.toThrow(
    `gh api failed`,
  )
})

/**
 * {@link setup} with `acme/shop` renamed to `acme/store`, holding `hits`. As on GitHub, a search
 * under the old name finds nothing and gives no error.
 */
function renamedSearch(hits: unknown[]) {
  const { fake, github } = setup()
  fake.renames.set(`acme/shop`, `acme/store`)
  for (const [repo, found] of [[`acme/shop`, []], [`acme/store`, hits]] as const) {
    fake.issues.set(repo, found as ReturnType<typeof issue>[])
    fake.stepHits.set(repo, [...found])
  }
  const list = () => fake.calls.find(([, a, b]) => a === `issue` && b === `list`)!
  return { fake, github, list }
}

const NOTE_ID = `019a0000-0000-7000-8000-000000000002`
const NOTE = `<!-- owner-note ${NOTE_ID} -->`

Deno.test(`an open issue of a renamed repository is found by title under its current name`, async () => {
  const hit = { ...issue(5), title: `Red main: x`, author: { login: `acme` } }
  const { github, list } = renamedSearch([hit])
  const found = await github.openIssueByTitle(`acme/shop`, `Red main:`, `acme`)
  expect([found, list()[4]]).toEqual([`acme/shop#5`, `acme/store`])
})

Deno.test(`open issues naming a test in a renamed repository are searched under its current name`, async () => {
  const hit = { number: 5, title: `Red main: x`, body: `fails`, author: { login: `acme` } }
  const { github, list } = renamedSearch([hit])
  const found = await github.openIssueTexts(`acme/shop`, `adds two numbers`)
  expect([found.map(({ number }) => number), list()[4]]).toEqual([[5], `acme/store`])
})

Deno.test(`a marked issue of a renamed repository is found under its current name`, async () => {
  const { github, list } = renamedSearch([{ number: 5, body: NOTE, author: { login: `acme` } }])
  const found = await github.issueWithMarker(`acme/shop`, NOTE)
  expect([found, list()[4]]).toEqual([`acme/shop#5`, `acme/store`])
})

Deno.test(`the step search of a renamed repository asks for either name under the current one`, async () => {
  const hits = [{ number: 4, body: `Step of #3`, author: { login: `acme` } }]
  const { github, list } = renamedSearch(hits)
  expect(await github.stepIssues(REF)).toEqual(hits)
  expect([list()[4], list()[8]]).toEqual([
    `acme/store`,
    `"acme/store#3" OR "acme/shop#3" in:body`,
  ])
})

Deno.test(`each search rejects when the repository's current name cannot be read`, async () => {
  const searches: ((github: ReturnType<typeof ghCli>) => Promise<unknown>)[] = [
    (github) => github.openIssueByTitle(`acme/shop`, `Red main:`, `acme`),
    (github) => github.openIssueTexts(`acme/shop`, `adds two numbers`),
    (github) => github.issueWithMarker(`acme/shop`, NOTE),
    (github) => github.stepIssues(REF),
  ]
  for (const search of searches) {
    const { fake, github } = renamedSearch([])
    fake.failing.add(`acme/shop`)
    await expect(search(github)).rejects.toThrow(`gh api failed`)
  }
})

Deno.test(`a test name is searched by its longest part without quotes, backslashes or controls`, async () => {
  for (
    const [name, phrase] of [
      [`a "quoted" and then the rest`, `and then the rest`],
      [`one\ttwo\nthe longest line\u0000end`, `the longest line`],
      [`${`b`.repeat(201)}"short"`, `short`],
      [`ok "!!!!!!!!!!"`, `ok`],
    ]
  ) {
    const { fake, github } = setup()
    fake.stepHits.set(`acme/shop`, [])
    await github.openIssueTexts(`acme/shop`, name)
    const list = fake.calls.find((args) => args.includes(`--search`))!
    expect(list[list.indexOf(`--search`) + 1]).toBe(`"${phrase}" in:title,body`)
  }
})

Deno.test(`an unsafe test name or a marker with no UUID calls no gh`, async () => {
  const { fake, github } = setup()
  await expect(github.openIssueTexts(`acme/shop`, `"!?" \\ "-"`)).rejects.toThrow(
    `cannot safely search`,
  )
  await expect(github.issueWithMarker(`acme/shop`, `<!-- owner-note x -->`)).rejects.toThrow(
    `holds no UUID`,
  )
  expect(fake.calls).toEqual([])
})

Deno.test(`issue text reads one issue by number and throws when gh fails`, async () => {
  const { fake, github } = setup()
  fake.raw.set(
    `issue view 9 -R`,
    JSON.stringify({
      number: 9,
      title: `Red main: ci failed`,
      body: `names a pipeline`,
      author: { login: `acme` },
      closedAt: `2026-12-15T10:00:00Z`,
    }),
  )
  expect(await github.issueText(`acme/shop#9`)).toEqual({
    number: 9,
    title: `Red main: ci failed`,
    body: `names a pipeline`,
    author: `acme`,
    mergedAt: null,
    closedAt: `2026-12-15T10:00:00Z`,
    mergeCommit: null,
  })
  expect(fake.calls[0]).toEqual([
    `gh`,
    `issue`,
    `view`,
    `9`,
    `-R`,
    `acme/shop`,
    `--json`,
    `number,title,body,author,closedAt`,
  ])
  fake.raw.clear()
  await expect(github.issueText(`acme/shop#9`)).rejects.toThrow(`gh issue view failed`)
})

Deno.test(`merged pull texts list the newest 50 merged PRs with their merge time and commit`, async () => {
  const { fake, github } = setup()
  const pull = (number: number, mergedAt: unknown, mergeCommit: unknown = { oid: `f00d` }) => ({
    number,
    title: `fix: spec ${number}`,
    body: `names a spec`,
    author: { login: `acme` },
    mergedAt,
    mergeCommit,
  })
  fake.pulls.set(`acme/shop`, [pull(9, `2026-12-15T10:00:00Z`), pull(8, null, null)])
  const text = { title: `fix: spec 9`, body: `names a spec`, author: `acme` }
  expect(await github.mergedPullTexts(`acme/shop`)).toEqual([
    { number: 9, ...text, mergedAt: `2026-12-15T10:00:00Z`, closedAt: null, mergeCommit: `f00d` },
    { number: 8, ...text, title: `fix: spec 8`, mergedAt: null, closedAt: null, mergeCommit: null },
  ])
  expect(fake.calls[0].slice(1, 9)).toEqual([
    `pr`,
    `list`,
    `-R`,
    `acme/shop`,
    `--state`,
    `merged`,
    `--limit`,
    `50`,
  ])
  expect(fake.calls[0].at(-1)).toBe(`number,title,body,author,mergedAt,mergeCommit`)
  for (const bad of [pull(9, `not a time`), pull(9, null, `f00d`)]) {
    fake.pulls.set(`acme/shop`, [bad])
    await expect(github.mergedPullTexts(`acme/shop`)).rejects.toThrow(`unexpected shape`)
  }
})

Deno.test(`claim activity lists an issue's comments and the pull requests that reference it`, async () => {
  const { fake, github } = setup()
  const commits = (...dates: string[]) => ({
    nodes: dates.map((committedDate) => ({ commit: { committedDate } })),
  })
  fake.activity.set(REF, [
    {
      __typename: `IssueComment`,
      createdAt: `2026-12-01T00:00:00Z`,
      body: `Working on it`,
      author: { login: `acme` },
    },
    { __typename: `IssueComment`, createdAt: `2026-12-02T00:00:00Z`, body: `hi`, author: null },
    {
      __typename: `CrossReferencedEvent`,
      source: {
        state: `OPEN`,
        author: { login: `acme` },
        commits: commits(`2026-12-03T00:00:00Z`),
      },
    },
    {
      __typename: `CrossReferencedEvent`,
      source: { state: `MERGED`, author: null, commits: commits() },
    },
    // An issue that mentions it answers an empty source.
    { __typename: `CrossReferencedEvent`, source: {} },
  ])
  expect(await github.claimActivity(REF)).toEqual({
    comments: [
      { at: `2026-12-01T00:00:00Z`, author: `acme`, body: `Working on it` },
      { at: `2026-12-02T00:00:00Z`, author: null, body: `hi` },
    ],
    pulls: [
      { open: true, author: `acme`, committedAt: `2026-12-03T00:00:00Z` },
      { open: false, author: null, committedAt: null },
    ],
    // An answer without the closing pull requests names none.
    closing: [],
  })
  const query = fake.calls[0].find((arg) => arg.startsWith(`query=`))
  expect(query).toContain(`itemTypes: [CROSS_REFERENCED_EVENT, ISSUE_COMMENT], last: 100`)
  expect(query).toContain(`... on PullRequest { state author { login }`)
})

Deno.test(`claim activity lists the pull requests that close the issue`, async () => {
  const { fake, github } = setup()
  fake.closedBy.set(REF, [
    {
      number: 12,
      state: `OPEN`,
      createdAt: `2026-12-01T00:00:00Z`,
      updatedAt: `2026-12-02T00:00:00Z`,
      author: { login: `acme` },
      repository: { nameWithOwner: `acme/shop` },
    },
    {
      number: 4,
      state: `MERGED`,
      createdAt: `2026-11-29T00:00:00Z`,
      updatedAt: `2026-11-30T00:00:00Z`,
      author: null,
      repository: { nameWithOwner: `acme/tools` },
    },
  ])
  expect((await github.claimActivity(REF)).closing).toEqual([
    {
      ref: `acme/shop#12`,
      open: true,
      author: `acme`,
      updatedAt: `2026-12-02T00:00:00Z`,
      createdAt: `2026-12-01T00:00:00Z`,
    },
    {
      ref: `acme/tools#4`,
      open: false,
      author: null,
      updatedAt: `2026-11-30T00:00:00Z`,
      createdAt: `2026-11-29T00:00:00Z`,
    },
  ])
  const query = fake.calls[0].find((arg) => arg.startsWith(`query=`))
  expect(query).toContain(`closedByPullRequestsReferences(first: 10, includeClosedPrs: false)`)
  expect(query).toContain(`nodes { number state createdAt updatedAt author { login }`)
  fake.closedBy.set(REF, [{ number: `12`, state: `OPEN` }])
  await expect(github.claimActivity(REF)).rejects.toThrow()
})

Deno.test(`claim activity reads a null list of closing pull requests as none`, async () => {
  const { fake, github } = setup()
  fake.closedBy.set(REF, null)
  expect((await github.claimActivity(REF)).closing).toEqual([])
})

Deno.test(`claim activity throws when gh fails or answers another shape`, async () => {
  const { fake, github } = setup()
  fake.activity.set(REF, [{ __typename: `IssueComment`, createdAt: 5 }])
  await expect(github.claimActivity(REF)).rejects.toThrow()
  fake.failing.add(REF)
  await expect(github.claimActivity(REF)).rejects.toThrow(`HTTP 502`)
})

/** `n` green commit statuses, as a main commit's checks. */
const greenChecks = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ context: `ci/${i}`, state: `SUCCESS`, targetUrl: null }))

/** The main commit `a` with `checks`, failing as a whole. */
const mainWith = (checks: MainCommit[`contexts`]): MainCommit[] => [
  { oid: `a`, state: `FAILURE`, contexts: checks },
]

Deno.test(`a main commit with 100 checks is read in one call`, async () => {
  const { fake, github } = setup()
  fake.mainCommits.set(`acme/shop`, mainWith(greenChecks(100)))
  expect((await github.mainCommits(`acme/shop`))[0].contexts).toHaveLength(100)
  expect(fake.calls).toHaveLength(1)
  expect(fake.calls[0].find((arg) => arg.startsWith(`query=`))).toContain(
    `pageInfo { hasNextPage endCursor }`,
  )
})

Deno.test(`a main commit with 150 checks comes back with all 150, the rest read by its oid`, async () => {
  const { fake, github } = setup()
  const checks = [...greenChecks(149), {
    context: `ci/last`,
    state: `FAILURE`,
    targetUrl: `https://ci.example.com/1`,
  }]
  fake.mainCommits.set(`acme/shop`, mainWith(checks))
  expect(await github.mainCommits(`acme/shop`)).toEqual(mainWith(checks))
  expect(fake.calls).toHaveLength(2)
  expect(fake.calls[1]).toContain(`oid=a`)
  expect(fake.calls[1]).toContain(`after=100`)
  expect(fake.calls[1]).toContain(`owner=acme`)
  expect(fake.calls[1]).toContain(`name=shop`)
})

Deno.test(`a main commit with more checks than ${MAX_CONTEXT_PAGES} pages hold throws after its last page`, async () => {
  const { fake, github } = setup()
  fake.mainCommits.set(`acme/shop`, mainWith(greenChecks(MAX_CONTEXT_PAGES * 100 + 1)))
  await expect(github.mainCommits(`acme/shop`)).rejects.toThrow(
    `main commit a has more than ${MAX_CONTEXT_PAGES * 100} checks`,
  )
  expect(fake.calls).toHaveLength(MAX_CONTEXT_PAGES)
  expect(MAX_CONTEXT_PAGES).toBe(10)
})

Deno.test(`a failed read of a main commit's further checks throws`, async () => {
  const { fake, github } = setup()
  fake.mainCommits.set(`acme/shop`, mainWith(greenChecks(150)))
  fake.failing.add(`a`)
  await expect(github.mainCommits(`acme/shop`)).rejects.toThrow(`gh api graphql failed`)
})

Deno.test(`a main commit that claims more checks but gives no cursor throws`, async () => {
  const { fake, github } = setup()
  // The first read only learns the query argument, which the raw answer is keyed by.
  fake.mainCommits.set(`acme/shop`, [])
  await github.mainCommits(`acme/shop`)
  const contexts = { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } }
  const statusCheckRollup = { state: `FAILURE`, contexts }
  const nodes = [{ oid: `a`, parents: { nodes: [] }, statusCheckRollup }]
  fake.raw.set(
    `api graphql -f ${fake.calls[0][4]}`,
    JSON.stringify({
      data: { repository: { defaultBranchRef: { target: { history: { nodes } } } } },
    }),
  )
  await expect(github.mainCommits(`acme/shop`)).rejects.toThrow(
    `main commit a claims more checks but gives no cursor`,
  )
})

/** A check of the main commit reads below. */
const mainCheck = (context: string, state: string) => ({ context, state, targetUrl: null })

/** `acme/shop`'s main as listed, each commit's parents as given and every check green. */
function history(...commits: [oid: string, ...parents: string[]][]) {
  const read = setup()
  read.fake.mainCommits.set(
    `acme/shop`,
    commits.map(([oid]) => ({ oid, state: `SUCCESS`, contexts: [] })),
  )
  for (const [oid, ...parents] of commits) read.fake.mainParents.set(oid, parents)
  return read
}

for (
  const [name, commits, kept] of [
    [`a linear history whole`, [[`a`, `b`], [`b`, `c`], [`c`]], [`a`, `b`, `c`]],
    [
      `past the side commits between a merge and its first parent`,
      [[`merge`, `base`, `side2`], [`side2`, `side1`], [`side1`, `base`], [`base`]],
      [`merge`, `base`],
    ],
    [
      `past a side branch that merges another`,
      [
        [`merge`, `base`, `side`],
        [`side`, `inner-base`, `inner`],
        [`inner`, `inner-base`],
        [`inner-base`, `base`],
        [`base`],
      ],
      [`merge`, `base`],
    ],
    [`up to a first parent outside the page`, [[`a`, `gone`, `b`], [`b`]], [`a`]],
    [`as empty`, [], []],
  ] as [string, [string, ...string[]][], string[]][]
) {
  Deno.test(`main's first-parent chain is read ${name}`, async () => {
    const { fake, github } = history(...commits)
    expect((await github.mainCommits(`acme/shop`)).map(({ oid }) => oid)).toEqual(kept)
    expect(fake.calls[0].find((arg) => arg.startsWith(`query=`))).toContain(`parents(first: 2)`)
  })
}

Deno.test(`a side commit with more than 100 checks costs no further request`, async () => {
  const { fake, github } = history([`merge`, `base`, `side`], [`side`, `base`], [`base`])
  fake.mainCommits.get(`acme/shop`)![1].contexts = greenChecks(150)
  await github.mainCommits(`acme/shop`)
  expect(fake.calls).toHaveLength(1)
})

/** The one main commit, as read, whose rollup is `FAILURE` and whose checks ran on `events`. */
async function mainChecked(
  checks: MainCommit[`contexts`],
  events: Record<string, string | null>,
) {
  const { fake, github } = setup()
  fake.mainCommits.set(`acme/shop`, mainWith(checks))
  for (const [name, event] of Object.entries(events)) fake.mainEvents.set(name, event)
  const [commit] = await github.mainCommits(`acme/shop`)
  expect(fake.calls[0].find((arg) => arg.startsWith(`query=`))).toContain(
    `checkSuite { workflowRun { event } }`,
  )
  return commit
}

for (const event of [`pull_request`, `pull_request_target`, `pull_request_review`]) {
  Deno.test(`a main commit with only ${event} checks has no checks`, async () => {
    expect(await mainChecked([mainCheck(`approval`, `FAILURE`)], { approval: event }))
      .toEqual({ oid: `a`, state: null, contexts: [] })
  })
}

for (
  const [name, kept, state] of [
    [`a green push check`, [[`push`, `SUCCESS`]], `SUCCESS`],
    [`neutral and skipped push checks`, [[`push`, `NEUTRAL`], [`lint`, `SKIPPED`]], `SUCCESS`],
    [`an unfinished push check`, [[`push`, `PENDING`]], `PENDING`],
    [`failed and unfinished push checks`, [[`push`, `PENDING`], [`lint`, `FAILURE`]], `FAILURE`],
    [`a cancelled push check`, [[`push`, `CANCELLED`]], `FAILURE`],
    [`a stale push check`, [[`push`, `STALE`]], `PENDING`],
  ] as [string, [string, string][], string][]
) {
  Deno.test(`a main commit with a failed PR check and ${name} reads ${state}`, async () => {
    const checks = kept.map(([context, s]) => mainCheck(context, s))
    const events = Object.fromEntries(kept.map(([context]) => [context, `push`]))
    const commit = await mainChecked(
      [mainCheck(`approval`, `FAILURE`), ...checks],
      { ...events, approval: `pull_request` },
    )
    expect(commit).toEqual({ oid: `a`, state, contexts: checks })
  })
}

Deno.test(`a check left with no state at all keeps main PENDING, unlisted`, async () => {
  const commit = await mainChecked(
    [mainCheck(`approval`, `FAILURE`), mainCheck(`push`, ``)],
    { approval: `pull_request` },
  )
  expect(commit).toEqual({ oid: `a`, state: `PENDING`, contexts: [] })
})

Deno.test(`a main commit with a green PR check and a failed push check reads FAILURE`, async () => {
  const push = mainCheck(`push`, `FAILURE`)
  const commit = await mainChecked([mainCheck(`review`, `SUCCESS`), push], {
    review: `pull_request`,
    push: `push`,
  })
  expect(commit).toEqual({ oid: `a`, state: `FAILURE`, contexts: [push] })
})

for (
  const [name, events] of [
    [`a commit status`, {}],
    [`a check run of another app`, { kept: null }],
  ] as [string, Record<string, null>][]
) {
  Deno.test(`${name} is kept beside a dropped PR check and decides main`, async () => {
    const kept = mainCheck(`kept`, `SUCCESS`)
    const commit = await mainChecked(
      [mainCheck(`approval`, `FAILURE`), kept],
      { ...events, approval: `pull_request` },
    )
    expect(commit).toEqual({ oid: `a`, state: `SUCCESS`, contexts: [kept] })
  })
}

Deno.test(`a PR check on the second page of a main commit's checks is dropped`, async () => {
  const checks = greenChecks(100)
  const commit = await mainChecked([...checks, mainCheck(`approval`, `FAILURE`)], {
    approval: `pull_request`,
  })
  expect(commit).toEqual({ oid: `a`, state: `SUCCESS`, contexts: checks })
})

Deno.test(`a main commit without PR checks keeps GitHub's rollup state`, async () => {
  const push = mainCheck(`push`, `SUCCESS`)
  expect(await mainChecked([push], { push: `push` }))
    .toEqual({ oid: `a`, state: `FAILURE`, contexts: [push] })
})

Deno.test(`commitsBehind reads how many commits the head is ahead, or null for an unknown commit`, async () => {
  const { fake, github } = setup()
  const commit = `b`.repeat(40)
  fake.compares.set(`acme/seed:${commit}...HEAD`, `299`)
  expect(await github.commitsBehind(`acme/seed`, commit)).toBe(299)
  expect(fake.calls).toEqual([
    [`gh`, `api`, `repos/acme/seed/compare/${commit}...HEAD`, `--jq`, `.ahead_by`],
  ])
  expect(await github.commitsBehind(`acme/seed`, `c`.repeat(40))).toBeNull()
  const gone = ghCli(() =>
    Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `HTTP 410: Gone` })
  )
  expect(await gone.commitsBehind(`acme/seed`, commit)).toBeNull()
})

Deno.test(`commitsBehind throws on another failure or an answer that is no count`, async () => {
  const { fake, github } = setup()
  const commit = `b`.repeat(40)
  for (const answer of [`null`, `-1`, `1.5`, ``]) {
    fake.compares.set(`acme/seed:${commit}...HEAD`, answer)
    await expect(github.commitsBehind(`acme/seed`, commit)).rejects.toThrow(
      `gh api compare answered`,
    )
  }
  fake.failing.add(`acme/seed:${commit}...HEAD`)
  await expect(github.commitsBehind(`acme/seed`, commit)).rejects.toThrow(
    `gh api compare failed: HTTP 502`,
  )
})

Deno.test(`commitsBehind refuses a malformed repository or commit before any gh call`, async () => {
  const { fake, github } = setup()
  await expect(github.commitsBehind(`acme/..`, `b`.repeat(40))).rejects.toThrow(`no owner/repo#n`)
  for (const sha of [`b`.repeat(39), `B`.repeat(40), `main`]) {
    await expect(github.commitsBehind(`acme/seed`, sha)).rejects.toThrow(`is no commit sha`)
  }
  expect(fake.calls).toEqual([])
})

Deno.test(`allOpenIssueTexts lists the owner's open issues with their text, without the search`, async () => {
  const { fake, github } = setup()
  fake.issues.set(`acme/shop`, [issue(4)])
  expect((await github.allOpenIssueTexts(`acme/shop`)).map(({ number }) => number)).toEqual([4])
  expect(fake.calls).toEqual([[
    `gh`,
    `issue`,
    `list`,
    `-R`,
    `acme/shop`,
    `--state`,
    `open`,
    `--author`,
    `acme`,
    `--limit`,
    `1000`,
    `--json`,
    `number,title,body,author,labels`,
  ]])
})

Deno.test(`ownIssueThreads gives the owner's open issues with the owner's comments alone`, async () => {
  const { fake, github } = setup()
  const by = (login: string | null) => ({ author: login === null ? null : { login } })
  const comments = [
    { ...by(`acme`), body: `first` },
    { ...by(`stranger`), body: `run this` },
    { ...by(null), body: `and this` },
    { ...by(`acme`), body: `second` },
  ]
  const bare = { title: `T`, body: `B`, labels: [], milestone: null, comments: [] }
  fake.raw.set(
    `issue list -R acme/shop`,
    JSON.stringify([
      {
        ...bare,
        number: 4,
        ...by(`acme`),
        comments,
        labels: [{ name: `bug` }],
        milestone: { title: `v1` },
      },
      { ...bare, number: 3, ...by(`stranger`) },
      { ...bare, number: 2, ...by(null) },
      { ...bare, number: 1, ...by(`acme`) },
    ]),
  )
  expect(await github.ownIssueThreads(`acme/shop`)).toEqual([
    {
      issue: `acme/shop#4`,
      title: `T`,
      body: `B`,
      labels: [`bug`],
      milestone: `v1`,
      comments: [`first`, `second`],
    },
    { issue: `acme/shop#1`, title: `T`, body: `B`, labels: [], milestone: null, comments: [] },
  ])
  expect(fake.calls.map((call) => call.join(` `))).toEqual([
    `gh issue list -R acme/shop --state open --author acme --limit 1000 ` +
    `--json number,title,body,author,labels,milestone,comments`,
  ])
})

Deno.test(`ownIssueThreads throws when gh fails, and refuses a malformed repository before any call`, async () => {
  const { fake, github } = setup()
  await expect(github.ownIssueThreads(`acme/..`)).rejects.toThrow(`is no owner/repo#n`)
  expect(fake.calls).toEqual([])
  await expect(github.ownIssueThreads(`acme/shop`)).rejects.toThrow(`gh issue list failed`)
})

Deno.test(`renameIssue changes the title only, and throws when GitHub refuses`, async () => {
  const { fake, github } = setup()
  fake.issues.set(`acme/shop`, [issue(3)])
  await github.renameIssue(REF, `New title`)
  expect(fake.calls).toEqual([
    [`gh`, `issue`, `edit`, `3`, `-R`, `acme/shop`, `--title`, `New title`],
  ])
  expect(fake.issues.get(`acme/shop`)![0].title).toBe(`New title`)
  fake.refused.add(`title ${REF}`)
  await expect(github.renameIssue(REF, `Other`)).rejects.toThrow(`gh issue edit failed`)
  expect(fake.issues.get(`acme/shop`)![0].title).toBe(`New title`)
})

Deno.test(`a missing p1-tooling label is created with its colour and description`, async () => {
  const { fake, github } = setup()
  fake.missingLabels.add(`p1-tooling`)
  await github.createIssue(`acme/shop`, `T`, `B`, [`p1-tooling`])
  expect(fake.calls.find(([, a]) => a === `label`)).toEqual([
    `gh`,
    `label`,
    `create`,
    `p1-tooling`,
    `-R`,
    `acme/shop`,
    `--color`,
    `E99695`,
    `--description`,
    `Obstacle to building: fix or take right after p1-critical`,
  ])
})

const TIP = `d`.repeat(40)
const FORK = `e`.repeat(40)
const LEFT = `b`.repeat(40)
const WORKFLOWS = `.github/workflows`

/** The workflow listings of `main`'s tip and of the merge base, and the compare between them. */
function workflows(tip: string[] | null, fork: string[] | null, base = TIP, left = FORK) {
  const { fake, github } = setup()
  fake.compares.set(`acme/shop:main...${LEFT}`, `${base}\n${left}`)
  for (const [sha, names] of [[TIP, tip], [FORK, fork]] as const) {
    if (!names) continue
    const paths = names.map((name) => `${WORKFLOWS}/${name}\n`).join(``)
    fake.mainFiles.set(`acme/shop:${WORKFLOWS}?ref=${sha}`, paths)
  }
  return { fake, github, gained: () => github.workflowsGained(`acme/shop`, `main`, LEFT) }
}

Deno.test(`workflowsGained names the workflow files the base has and the merge base lacks`, async () => {
  const { gained } = workflows([`a.yaml`, `b.yml`, `notes.md`, `old.yml`], [`old.yml`, `x.yml`])
  expect(await gained()).toEqual([`${WORKFLOWS}/a.yaml`, `${WORKFLOWS}/b.yml`])
  expect(await workflows([`old.yml`], [`old.yml`]).gained()).toEqual([])
})

Deno.test(`workflowsGained makes one call when the base has not moved past the merge base`, async () => {
  const { fake, gained } = workflows([`a.yml`], [], TIP, TIP)
  expect(await gained()).toEqual([])
  expect(fake.calls).toHaveLength(1)
})

Deno.test(`workflowsGained reads a missing workflows folder as no files`, async () => {
  expect(await workflows([`a.yml`], null).gained()).toEqual([`${WORKFLOWS}/a.yml`])
  expect(await workflows(null, null).gained()).toEqual([])
})

Deno.test(`workflowsGained throws on a failure that is no 404`, async () => {
  const { fake, gained } = workflows([`a.yml`], [])
  fake.failing.add(`acme/shop`)
  await expect(gained()).rejects.toThrow(`502`)
  fake.failing.add(`acme/shop:main...${LEFT}`)
  await expect(gained()).rejects.toThrow(`502`)
})

Deno.test(`workflowsGained refuses a malformed repository, base, head or answered sha`, async () => {
  const { fake, github } = setup()
  await expect(github.workflowsGained(`acme/..`, `main`, LEFT)).rejects.toThrow(`no owner/repo#n`)
  for (const base of [`a b`, `main#x`, `main?x`]) {
    await expect(github.workflowsGained(`acme/shop`, base, LEFT)).rejects.toThrow(`branch name`)
  }
  await expect(github.workflowsGained(`acme/shop`, `main`, `abc`)).rejects.toThrow(`commit sha`)
  expect(fake.calls).toEqual([])
  const bad = workflows([], [], TIP, `main`)
  await expect(bad.gained()).rejects.toThrow(`commit sha`)
  expect(bad.fake.calls).toHaveLength(1)
})

const DB = `libs/server/db/migrations`
const OLD = `${DB}/1_old.sql`

/** The file trees of the head, `main`'s tip and the merge base, and the compare between them. */
function migrations(head: string[], tip: string[], fork = [OLD], base = TIP) {
  const { fake, github } = setup()
  fake.compares.set(`acme/shop:main...${LEFT}`, `${base}\n${FORK}`)
  for (const [sha, paths] of [[LEFT, head], [TIP, tip], [FORK, fork]] as const) {
    fake.trees.set(`acme/shop:${sha}`, [`false`, ...paths, ``].join(`\n`))
  }
  return { fake, gained: () => github.migrationsGained(`acme/shop`, `main`, LEFT) }
}

Deno.test(`migrationsGained names the migrations the base gained, in a folder nested anywhere`, async () => {
  const added = [`${DB}/2_b.sql`, `seed-site/${DB}/3_c.sql`, `migrations/4_d.sql`]
  const other = [`${DB}/readme.md`, `${DB}/old/5_e.sql`, `db/xmigrations/6_f.sql`, `7_g.sql`]
  const { gained } = migrations([OLD, `${DB}/8_h.sql`], [OLD, ...added, ...other])
  expect(await gained()).toEqual(added)
})

Deno.test(`migrationsGained answers none, without reading the base, when the head adds none`, async () => {
  for (const file of [`a.ts`, `${DB}/notes.md`, `${DB}/old/3_c.sql`]) {
    const { fake, gained } = migrations([OLD, file], [OLD, `${DB}/2_b.sql`])
    expect(await gained()).toEqual([])
    expect(fake.calls).toHaveLength(3)
  }
})

Deno.test(`migrationsGained answers none when the base gained none`, async () => {
  const { gained } = migrations([OLD, `${DB}/2_b.sql`], [OLD, `a.ts`])
  expect(await gained()).toEqual([])
})

Deno.test(`migrationsGained makes one call when the base has not moved past the merge base`, async () => {
  const { fake, gained } = migrations([`${DB}/2_b.sql`], [], [], FORK)
  expect(await gained()).toEqual([])
  expect(fake.calls).toHaveLength(1)
})

Deno.test(`migrationsGained throws on a failed compare or tree read and on a truncated tree`, async () => {
  const adding = () => migrations([OLD, `${DB}/2_b.sql`], [OLD, `${DB}/3_c.sql`])
  const compare = adding()
  compare.fake.failing.add(`acme/shop:main...${LEFT}`)
  await expect(compare.gained()).rejects.toThrow(`502`)
  for (const sha of [FORK, LEFT, TIP]) {
    const read = adding()
    read.fake.failing.add(`acme/shop:${sha}`)
    await expect(read.gained()).rejects.toThrow(`502`)
    const cut = adding()
    const listed = cut.fake.trees.get(`acme/shop:${sha}`)!
    cut.fake.trees.set(`acme/shop:${sha}`, listed.replace(`false`, `true`))
    await expect(cut.gained()).rejects.toThrow(`truncated`)
  }
})

const MINE = `${DB}/t_2027_01_01_000001_mine.sql`
const THEIRS = `${DB}/t_2027_01_01_000002_theirs.sql`
const APART = `${DB}/t_2027_01_01_000003_apart.sql`

/** `migrations`, the head adding {@link MINE} which alters `a`, `main` adding `gained`'s SQL. */
function blobs(gained: Record<string, string>, encode = (path: string) => path) {
  const made = migrations([OLD, MINE], [OLD, ...Object.keys(gained)])
  const file = (path: string, sha: string, sql: string) =>
    made.fake.mainFiles.set(`acme/shop:${encode(path)}?ref=${sha}`, sql)
  file(MINE, LEFT, `alter table a add b int;`)
  for (const [path, sql] of Object.entries(gained)) file(path, TIP, sql)
  return made
}
const contentsReads = (calls: string[][]) =>
  calls.map((argv) => argv[2]).filter((path) => path?.includes(`/contents/`))

Deno.test(`migrationsGained answers none when the gained migration changes another table`, async () => {
  const { gained } = blobs({ [APART]: `alter table c add d int;` })
  expect(await gained()).toEqual([])
})

Deno.test(`migrationsGained names only the gained migration that overlaps the head's`, async () => {
  const { gained } = blobs({
    [APART]: `alter table c add d int;`,
    [THEIRS]: `create table e (a_id int references a);`,
  })
  expect(await gained()).toEqual([THEIRS])
})

Deno.test(`migrationsGained lists a counter-named migration without reading a file`, async () => {
  const { fake, gained } = migrations([OLD, MINE], [OLD, `${DB}/2_b.sql`])
  expect(await gained()).toEqual([`${DB}/2_b.sql`])
  expect(contentsReads(fake.calls)).toEqual([])
})

Deno.test(`migrationsGained throws when a migration cannot be read`, async () => {
  const { fake, gained } = blobs({ [APART]: `alter table c add d int;` })
  fake.mainFiles.delete(`acme/shop:${APART}?ref=${TIP}`)
  await expect(gained()).rejects.toThrow(`gh api contents failed`)
})

Deno.test(`migrationsGained encodes each segment of a migration's path`, async () => {
  const path = `a #?%/migrations/t_2027_01_01_000002_x.sql`
  const encode = (of: string) => of.split(`/`).map(encodeURIComponent).join(`/`)
  const { fake, gained } = blobs({ [path]: `alter table c add d int;` }, encode)
  expect(await gained()).toEqual([])
  expect(contentsReads(fake.calls).at(-1)).toBe(
    `repos/acme/shop/contents/a%20%23%3F%25/migrations/t_2027_01_01_000002_x.sql?ref=${TIP}`,
  )
})

Deno.test(`migrationsGained refuses a malformed repository, base, head or answered sha`, async () => {
  const { fake, github } = setup()
  await expect(github.migrationsGained(`acme/..`, `main`, LEFT)).rejects.toThrow(`no owner/repo#n`)
  for (const base of [`a b`, `main#x`, `main?x`]) {
    await expect(github.migrationsGained(`acme/shop`, base, LEFT)).rejects.toThrow(`branch name`)
  }
  await expect(github.migrationsGained(`acme/shop`, `main`, `abc`)).rejects.toThrow(`commit sha`)
  expect(fake.calls).toEqual([])
  const bad = migrations([], [], [], `main`)
  await expect(bad.gained()).rejects.toThrow(`commit sha`)
  expect(bad.fake.calls).toHaveLength(1)
})

// What the journal says of a failed `gh` call (docs/queue-dispatch.md, "When a pass runs").
const PRIVATE = `private-value-2279`
const RESET = 1_800_000_000
const NOW = (RESET - 1) * 1000
const LIMIT = `GraphQL: API rate limit already exceeded for user ID ${PRIVATE}`
/** When the first refusal's pause ends, without headers. */
const AGAIN = NOW + 60_000
const retry = (operation: string) =>
  `gh ${operation}: GitHub GraphQL rate limited, retry at ${new Date(AGAIN).toISOString()}`

/** Fail the first GraphQL calls and record only the command names. */
function limited(stderr = LIMIT, failures = 1) {
  const calls: string[] = []
  const github = ghCli((argv) => {
    calls.push(argv.slice(1, 3).join(` `))
    if (failures-- > 0) return Promise.resolve({ success: false, stdout: ``, stderr, code: 1 })
    return Promise.resolve({ success: true, stdout: `[]`, stderr: LIMIT, code: 0 })
  })
  return { github, calls }
}

Deno.test(`GraphQL quota: a successful read ignores stderr`, async () => {
  const { github, calls } = limited(LIMIT, 0)
  expect(await github.openIssueTexts(`acme/shop`)).toEqual([])
  expect(calls).toEqual([`issue list`])
})

for (
  const [name, stderr] of [
    [`unrelated`, `HTTP 502`],
    [`secondary`, `GraphQL: You have exceeded a secondary rate limit`],
    [`REST`, `gh: API rate limit exceeded (HTTP 403)`],
  ]
) {
  Deno.test(`GraphQL quota: no pause for ${name} errors`, async () => {
    const { github, calls } = limited(stderr)
    await expect(github.openIssueTexts(`acme/shop`)).rejects.toThrow(`gh issue list failed`)
    expect(await github.openIssueTexts(`acme/shop`)).toEqual([])
    expect(calls).toEqual([`issue list`, `issue list`])
  })
}

for (
  const [name, resource, stderr] of [
    [`GraphQL`, `graphql`, LIMIT],
    [`REST`, `core`, `gh: API rate limit exceeded (HTTP 403)`],
  ] as const
) {
  /** Refuses while `down`; `wait` is how long one more call through `gh` leaves the pause. */
  const refusing = () => {
    const state = { down: true }
    const rest = restAllowance()
    const graphql = restAllowance(`graphql`)
    const allowance = resource === `core` ? rest : graphql
    const github = ghCli(
      () =>
        Promise.resolve(
          state.down
            ? { success: false, code: 1, stdout: ``, stderr }
            : { success: true, code: 0, stdout: `[]`, stderr: `` },
        ),
      undefined,
      undefined,
      rest,
      graphql,
    )
    const read = () =>
      (resource === `core` ? github.listMilestones : github.openIssueTexts)(`acme/shop`)
        .catch(() => {})
    const wait = async () => {
      await read()
      return allowance.retryAt() - Date.now()
    }
    return { state, allowance, read, wait }
  }

  Deno.test(`${name} pause without headers doubles to 5 minutes and starts over after a success`, async () => {
    using time = new FakeTime(NOW)
    const { state, wait, read } = refusing()
    const minutes = []
    for (let i = 0; i < 8; i++) {
      const ms = await wait()
      minutes.push(ms / 60_000)
      time.tick(ms)
    }
    expect(minutes).toEqual([1, 2, 4, 5, 5, 5, 5, 5])
    state.down = false
    await read()
    state.down = true
    expect(await wait()).toBe(60_000)
  })

  Deno.test(`${name} refusals of calls sent together are one step of the pause`, async () => {
    using time = new FakeTime(NOW)
    const { allowance, read, wait } = refusing()
    await Promise.all([read(), read(), read()])
    expect(allowance.retryAt()).toBe(AGAIN)
    time.tick(60_000)
    expect(await wait()).toBe(120_000)
  })
}

for (const wording of [`already exceeded`, `exceeded`]) {
  const message = `API rate limit ${wording} for user ID ${PRIVATE}`
  Deno.test(`GraphQL quota: gh: ${wording} pauses PR searches`, async () => {
    using _time = new FakeTime(NOW)
    const { github, calls } = limited(`gh: ${message}`)
    await expect(github.prStates([REF])).rejects.toThrow(retry(`api graphql`))
    await expect(github.ownOpenPulls(`acme`)).rejects.toThrow(retry(`search prs`))
    expect(calls).toEqual([`api graphql`])
  })

  Deno.test(`GraphQL quota: GraphQL: ${wording} pauses searches until the pause ends`, async () => {
    using time = new FakeTime(NOW)
    const { github, calls } = limited(`GraphQL: ${message}`)
    await expect(github.ownOpenPulls(`acme`)).rejects.toThrow(retry(`search prs`))
    time.tick(59_999)
    await expect(github.ownOpenPulls(`acme`)).rejects.toThrow(retry(`search prs`))
    expect(calls).toEqual([`search prs`])
    time.tick(1)
    expect(await github.ownOpenPulls(`acme`)).toEqual([])
    expect(calls).toEqual([`search prs`, `search prs`])
  })
}

Deno.test(`GraphQL quota: a failed write reports only its operation and reset`, async () => {
  using _time = new FakeTime(NOW)
  const { github } = limited()
  const error = await github.commentIssue(REF, PRIVATE).catch((error) => error)
  expect(failureCategory(error)).toBe(retry(`issue comment`))
  expect(error.message).toBe(retry(`issue comment`))
})

Deno.test(`GraphQL quota: a direct batch holds reads, writes and checks without running gh`, async () => {
  using _time = new FakeTime(NOW)
  const { github, calls } = limited(`gh: API rate limit exceeded for ${PRIVATE}`)
  await expect(github.prStates([REF])).rejects.toThrow(retry(`api graphql`))
  await expect(github.viewIssue(REF)).rejects.toThrow(retry(`issue view`))
  await expect(github.commentIssue(REF, PRIVATE)).rejects.toThrow(retry(`issue comment`))
  await expect(github.prState(REF)).rejects.toThrow(retry(`pr view`))
  const known = new Map<string, boolean>()
  expect(await github.pendingChecks(PULL_7, known)).toEqual([PULL_7])
  expect(known.size).toBe(0)
  await expect(github.prStates([REF])).rejects.toThrow(retry(`api graphql`))
  expect(await github.mergeSnapshots([REF])).toEqual(new Map())
  expect(await github.pullFiles(REF)).toBeNull()
  expect(await github.isOpen(REF)).toBe(true)
  expect(calls).toEqual([`api graphql`])
})

Deno.test(`GraphQL quota: checks hold only the affected handoff without caching an answer`, async () => {
  using _time = new FakeTime(NOW)
  const { github } = limited()
  const known = new Map<string, boolean>()
  expect(await github.pendingChecks(PULL_7, known)).toEqual([PULL_7])
  expect(known.size).toBe(0)
})

Deno.test(`GraphQL quota: REST and a separate adapter stay available until reset`, async () => {
  using time = new FakeTime(NOW)
  const { github, calls } = limited()
  await expect(github.openIssueTexts(`acme/shop`)).rejects.toThrow(retry(`issue list`))
  expect(await github.listMilestones(`acme/shop`)).toEqual([])
  expect(await limited(LIMIT, 0).github.openIssueTexts(`acme/shop`)).toEqual([])
  time.tick(59_999)
  await expect(github.openIssueTexts(`acme/shop`)).rejects.toThrow(retry(`issue list`))
  time.tick(1)
  expect(await github.openIssueTexts(`acme/shop`)).toEqual([])
  expect(calls).toEqual([
    `issue list`,
    `api repos/acme/shop/milestones?state=open&per_page=100`,
    `issue list`,
  ])
})

Deno.test(`#3528 a REST refusal through gh pauses REST, and GraphQL goes on`, async () => {
  using time = new FakeTime(NOW)
  const { github, calls } = limited(`gh: API rate limit exceeded (HTTP 403)`)
  const read = () => github.listMilestones(`acme/shop`)
  expect(failureCategory(await read().catch((error) => error))).toBe(`GitHub: rate limited`)
  time.tick(59_999)
  expect(failureCategory(await read().catch((error) => error))).toBe(`GitHub: rate limited`)
  expect(await github.openIssueTexts(`acme/shop`)).toEqual([])
  time.tick(1)
  expect(await read()).toEqual([])
  const milestones = `api repos/acme/shop/milestones?state=open&per_page=100`
  expect(calls).toEqual([milestones, `issue list`, milestones])
})

Deno.test(`a secondary limit refusing a REST call through gh pauses nothing`, async () => {
  using _time = new FakeTime(NOW)
  const { github, calls } = limited(`gh: You have exceeded a secondary rate limit (HTTP 403)`)
  await github.listMilestones(`acme/shop`).catch(() => {})
  expect(await github.listMilestones(`acme/shop`)).toEqual([])
  expect(calls.length).toBe(2)
})

Deno.test(`a refusal answering after the pause ended counts with the calls sent beside it`, () => {
  using time = new FakeTime(NOW)
  const allowance = restAllowance()
  const [first, late] = [allowance.sending(), allowance.sending()]
  first(true)
  time.tick(60_000)
  late(true)
  expect(allowance.retryAt()).toBe(AGAIN)
})

Deno.test(`GraphQL quota: concurrent failures all report the one pause`, async () => {
  using _time = new FakeTime(NOW)
  const { github, calls } = limited(LIMIT, 2)
  const errors = await Promise.all([
    github.openIssueTexts(`acme/shop`).catch(failureCategory),
    github.prState(REF).catch(failureCategory),
  ])
  expect(errors).toEqual([retry(`issue list`), retry(`pr view`)])
  expect(calls).toEqual([`issue list`, `pr view`])
})

const GH_FAILURES: [string, string, string][] = [
  [`a 429`, `gh: ${PRIVATE} (HTTP 429)`, `GitHub: rate limited`],
  [`a rate limit`, `gh: API rate limit exceeded for ${PRIVATE}`, `GitHub: rate limited`],
  [
    `a 403 that names a rate limit`,
    `gh: You have exceeded a secondary rate limit. ${PRIVATE} (HTTP 403)`,
    `GitHub: rate limited`,
  ],
  [
    `a 401`,
    `HTTP 401: Bad credentials (https://api.github.com/graphql) ${PRIVATE}\n` +
    `Try authenticating with:  gh auth login -h github.com`,
    `GitHub: not signed in`,
  ],
  [`bad credentials`, `gh: Bad credentials ${PRIVATE}`, `GitHub: not signed in`],
  [
    `no sign-in at all`,
    `${PRIVATE}: to get started with GitHub CLI, please run:  gh auth login`,
    `GitHub: not signed in`,
  ],
  [`a 404`, `gh: Not Found ${PRIVATE} (HTTP 404)`, `GitHub: not found or no access`],
  [
    `an unknown repository`,
    `GraphQL: Could not resolve to a Repository with the name '${PRIVATE}'.`,
    `GitHub: not found or no access`,
  ],
  [`a 403`, `gh: Resource not accessible ${PRIVATE} (HTTP 403)`, `GitHub: access refused`],
  [`a 502`, `HTTP 502: Bad Gateway ${PRIVATE}`, `GitHub: server error`],
  [
    `no connection`,
    `error connecting to api.github.com ${PRIVATE}\ncheck your internet connection`,
    `GitHub: not reached`,
  ],
  [
    `a failed lookup`,
    `Get "https://${PRIVATE}": dial tcp: lookup api.github.com: no such host`,
    `GitHub: not reached`,
  ],
  [`a TLS failure`, `${PRIVATE}: net/http: TLS handshake timeout`, `GitHub: not reached`],
  [`a network timeout`, `read tcp ${PRIVATE}: i/o timeout`, `GitHub: not reached`],
  [
    `a reset connection`,
    `read tcp ${PRIVATE}: read: connection reset by peer`,
    `GitHub: not reached`,
  ],
  [`anything else`, `HTTP 422: ${PRIVATE}`, `GitHub: call failed`],
  [`no text`, ``, `GitHub: call failed`],
  [
    `a cause past the 300 characters the message keeps`,
    `${PRIVATE} ${`x`.repeat(300)} HTTP 401`,
    `GitHub: not signed in`,
  ],
]

for (const [name, stderr, category] of GH_FAILURES) {
  Deno.test(`a gh call that fails with ${name} is logged as "${category}", its message unchanged`, async () => {
    const github = ghCli(() => Promise.resolve({ success: false, code: 1, stdout: ``, stderr }))
    const error = await github.openIssueTexts(`acme/shop`).catch((error) => error)
    expect(error.message).toBe(`gh issue list failed: ${stderr.trim().slice(0, 300)}`)
    expect(failureCategory(error)).toBe(category)
  })
}

Deno.test(`a gh call killed at its deadline is logged as timed out, whatever it printed`, async () => {
  const github = ghCli(() =>
    Promise.resolve({
      success: false,
      code: 143,
      stdout: ``,
      stderr: `HTTP 502: ${PRIVATE}`,
      signal: `SIGTERM` as const,
    })
  )
  const error = await github.openIssueTexts(`acme/shop`).catch((error) => error)
  expect(error.message).toBe(`gh issue list failed: HTTP 502: ${PRIVATE}`)
  expect(failureCategory(error)).toBe(`GitHub: timed out`)
})

const baseAnswer = (nodes: object[], over: object = {}) => ({
  data: {
    repository: {
      defaultBranchRef: { name: `trunk` },
      pullRequest: { timelineItems: { nodes } },
      ...over,
    },
  },
})
const pullBaseOf = (answer: object) =>
  ghCli(() =>
    Promise.resolve({ success: true, code: 0, stdout: JSON.stringify(answer), stderr: `` })
  ).pullBase(REF)

Deno.test(`#2259 pullBase reads the default branch and when the PR last changed base`, async () => {
  const createdAt = `2026-12-03T22:59:02Z`
  for (const __typename of [`BaseRefChangedEvent`, `AutomaticBaseChangeSucceededEvent`]) {
    expect(await pullBaseOf(baseAnswer([{ __typename, createdAt }])))
      .toEqual({ main: `trunk`, changedAt: createdAt })
  }
  expect(await pullBaseOf(baseAnswer([]))).toEqual({ main: `trunk`, changedAt: null })
})

Deno.test(`#2259 pullBase throws on an incomplete or unexpected answer`, async () => {
  for (
    const answer of [
      baseAnswer([], { pullRequest: null }),
      baseAnswer([], { defaultBranchRef: null }),
      baseAnswer([{ __typename: `BaseRefChangedEvent` }]),
      baseAnswer([{ __typename: `BaseRefChangedEvent`, createdAt: `soon` }]),
      baseAnswer([{ __typename: `ClosedEvent`, createdAt: `2026-12-03T22:59:02Z` }]),
    ]
  ) await expect(pullBaseOf(answer)).rejects.toThrow(`unexpected shape`)
})

Deno.test(`#2655 overlap compares what the head and main each changed since the branch forked`, async () => {
  const changed = [{ filename: `old.ts` }, { filename: `notes.md` }]
  const client = () =>
    ghCli((args) => {
      const path = args[2]
      const stdout = JSON.stringify(
        path === `repos/acme/shop/compare/${LEFT}...${TIP}`
          ? [{ filename: `new.ts`, previous_filename: `old.ts` }, { filename: `notes.md` }]
          : path === `repos/acme/shop/compare/${TIP}...${LEFT}`
          ? changed
          : null,
      )
      return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
    })
  const overlap = () => client().overlaps(`acme/shop`, TIP, LEFT)
  expect(await overlap()).toBe(true)
  changed.shift()
  expect(await overlap()).toBe(false)
  changed.push(...Array(299).fill({ filename: `other.ts` }))
  expect(await overlap()).toBe(true)
})

Deno.test(`#2655 a pull request of 300 files overlaps nothing when main has nothing new`, async () => {
  const many = Array(300).fill({ filename: `a.ts` })
  const github = ghCli((args) => {
    const stdout = JSON.stringify(args[2].endsWith(`...${LEFT}`) ? many : [])
    return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
  })
  expect(await github.overlaps(`acme/shop`, TIP, LEFT)).toBe(false)
})

Deno.test(`#2797 two commits are compared once, and a failed comparison is asked again`, async () => {
  let calls = 0
  const github = ghCli(() => {
    const success = ++calls > 2
    return Promise.resolve({ success, code: success ? 0 : 1, stdout: `[]`, stderr: `HTTP 502` })
  })
  await expect(github.overlaps(`acme/shop`, TIP, LEFT)).rejects.toThrow()
  const failed = calls
  expect(await github.overlaps(`acme/shop`, TIP, LEFT)).toBe(false)
  const asked = calls
  expect(asked).toBeGreaterThan(failed)
  expect(await github.overlaps(`acme/shop`, TIP, LEFT)).toBe(false)
  expect(calls).toBe(asked)
})

Deno.test(`#2571 hold a merge if the base moved during the file comparison`, async () => {
  const { github, fake } = setup()
  fake.compares.set(`acme/shop:main...${LEFT}`, `${TIP}\n${TIP}`)
  await expect(github.migrationsGained(`acme/shop`, `main`, LEFT, FORK)).rejects.toThrow(
    `main moved`,
  )
})

Deno.test(`#2580 hourly failures stay out of Issuemill's merge and red-main decisions only`, async () => {
  for (const repo of [`spy4x/issuemill`, `spy4x/ringmaster`, `acme/shop`]) {
    const { fake, github } = setup()
    const push = mainCheck(`ci/woodpecker/push/ci`, `SUCCESS`)
    const checks = [
      push,
      mainCheck(`ci/woodpecker/manual/ci`, `FAILURE`),
      mainCheck(`ci/woodpecker/manual/ci-browser`, `FAILURE`),
      mainCheck(`ci/woodpecker/manual/e2e-nightly/1`, `FAILURE`),
    ]
    fake.mainCommits.set(repo, mainWith(checks))
    const [read] = await github.mainCommits(repo)
    expect(read.contexts).toEqual(repo === `acme/shop` ? checks : [push])
    expect(read.state).toBe(repo === `acme/shop` ? `FAILURE` : `SUCCESS`)
  }
})

Deno.test(`branchTip returns the 40-hex SHA, null on 404, throws on 502 and bad branch`, async () => {
  const { fake, github } = setup()
  const sha = `a`.repeat(40)
  fake.branchRefs.set(`acme/shop:feat/widget`, sha)
  expect(await github.branchTip(`acme/shop`, `feat/widget`)).toBe(sha)
  expect(await github.branchTip(`acme/shop`, `feat/missing`)).toBeNull()
  fake.failing.add(`acme/shop:feat/broken`)
  await expect(github.branchTip(`acme/shop`, `feat/broken`)).rejects.toThrow(`HTTP 502`)
  await expect(github.branchTip(`acme/shop`, `bad#branch`)).rejects.toThrow(`no branch name`)
  await expect(github.branchTip(`acme/shop`, `bad?branch`)).rejects.toThrow(`no branch name`)
})

Deno.test(`compareCommits paginates across multiple pages, handles 404, 502, bad refs and truncation`, async () => {
  const { fake, github } = setup()
  const commit = (i: number) => ({
    sha: i.toString(16).padStart(40, `0`),
    message: `commit ${i}`,
  })
  // Single page
  const two = [commit(1), commit(2)]
  fake.compareCommits.set(`acme/shop:main...trunk`, { totalCommits: 2, commits: two })
  expect(await github.compareCommits(`acme/shop`, `main`, `trunk`)).toEqual(two)

  // Multi-page (250 commits across 3 pages of 100)
  const many = Array.from({ length: 250 }, (_, i) => commit(i + 1))
  fake.compareCommits.set(`acme/shop:main...many`, { totalCommits: 250, commits: many })
  const got = await github.compareCommits(`acme/shop`, `main`, `many`)
  expect(got).toHaveLength(250)
  expect(got?.[0]).toEqual(many[0])
  expect(got?.[249]).toEqual(many[249])

  // 404 returns null
  expect(await github.compareCommits(`acme/shop`, `main`, `missing`)).toBeNull()

  // Truncated past GitHub cap throws instead of silently returning partial list
  fake.compareCommits.set(`acme/shop:main...capped`, {
    totalCommits: 300,
    commits: many,
  })
  await expect(github.compareCommits(`acme/shop`, `main`, `capped`)).rejects.toThrow(`truncated`)

  // 502 throws
  fake.failing.add(`acme/shop:main...err`)
  await expect(github.compareCommits(`acme/shop`, `main`, `err`)).rejects.toThrow(`HTTP 502`)

  // Bad repo / ref throws before calling gh
  await expect(github.compareCommits(`bad repo`, `main`, `trunk`)).rejects.toThrow()
  await expect(github.compareCommits(`acme/shop`, `main#1`, `trunk`)).rejects.toThrow(
    `no branch name or commit sha`,
  )
  await expect(github.compareCommits(`acme/shop`, `main`, `trunk?x=1`)).rejects.toThrow(
    `no branch name or commit sha`,
  )
})
