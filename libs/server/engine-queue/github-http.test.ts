import "@server/engine-settings/testing.ts"
import { install } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import { stub } from "@std/testing/mock"
import { FakeTime } from "@std/testing/time"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { gatePassedHead } from "./gate-sweep.ts"
import {
  CLOSURE_JQ,
  DELIVERY_PULL_JQ,
  type Exec,
  GATE_PR_FIELDS,
  ghCli,
  type GitHub,
  MERGE_PR_FIELDS,
  PULL_BODY_JQ,
  RAW_FILE,
  REPO_IDENTITY_JQ,
  REPO_NAME_JQ,
  TRAIN_PR_FIELDS,
  WAITING_ISSUES_LIMIT,
  woodpeckerHooksJq,
} from "./github.ts"
import { REST_LOW, restAllowance } from "./github-rest.ts"
import { BODY_MAX_BYTES, CACHE_MAX_ENTRIES, githubHttp, MAX_PAGES } from "./github-http.ts"

const TOKEN = `sample-login`
const API = `https://api.github.com`
const REPO = `acme/shop`
const REF = `${REPO}#3`
const OID = `a`.repeat(40)
const AT = `2026-12-01T10:00:00Z`
const VIEW_ISSUE =
  `number,title,labels,author,milestone,createdAt,updatedAt,state,body,comments,url`
const MERGED_TEXTS = `number,title,body,author,mergedAt,mergeCommit`
const NEVER = new AbortController().signal

interface Sent {
  url: string
  method: string
  headers: Headers
  body: { query: string; variables: Record<string, unknown> } | null
}
type Answer = Response | ((sent: Sent, signal: AbortSignal) => Response | Promise<Response>)

/** The client over a GitHub that gives `answers` in turn: what it was sent, and what `gh` ran. */
function http(...answers: Answer[]) {
  const sent: Sent[] = []
  const ran: string[][] = []
  const gh: Exec = (argv) => {
    ran.push(argv)
    return Promise.resolve({ success: true, code: 0, stdout: `[]`, stderr: `` })
  }
  const fetch = (async (url: URL, init: RequestInit) => {
    const { method = `GET`, body } = init
    const headers = new Headers(init.headers)
    expect(init.redirect).toBe(`manual`)
    const one = { url: url.href, method, headers, body: body ? JSON.parse(String(body)) : null }
    sent.push(one)
    const answer = answers.shift()
    if (!answer) throw new Error(`no answer left for ${url}`)
    return typeof answer === `function` ? await answer(one, init.signal!) : answer
  }) as typeof globalThis.fetch
  const allowance = restAllowance()
  const graphql = restAllowance(`graphql`)
  const exec = githubHttp(gh, { token: TOKEN, fetch, allowance, graphql })
  const run = (...args: string[]) => exec([`gh`, ...args], { signal: NEVER })
  return { exec, run, sent, ran, allowance, graphql }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers })
const item = (fields: Record<string, unknown>) => json({ data: { repository: { item: fields } } })
const END = { hasNextPage: false, endCursor: null }
const more = (endCursor: string | null) => ({ hasNextPage: true, endCursor })
const list = (nodes: unknown[], pageInfo: unknown = END) => ({ nodes, pageInfo })
const checks = (nodes: unknown[], pageInfo: unknown = END, oid = OID) => ({
  nodes: [{ commit: { oid, statusCheckRollup: { contexts: list(nodes, pageInfo) } } }],
})

const printed = (stdout: unknown): RunCommandResult => ({
  success: true,
  code: 0,
  stdout: typeof stdout === `string` ? stdout : JSON.stringify(stdout),
  stderr: ``,
})
const failed = (stderr: string, stdout = ``): RunCommandResult => ({
  success: false,
  code: 1,
  stdout,
  stderr,
})

/** What a caller of the client gets: the answer, or the failure's category and message. */
const outcome = async (read: Promise<unknown>) => {
  try {
    return { answer: await read }
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return { category: `category` in error ? error.category : null, message: error.message }
  }
}

const PERSON = { login: `owner`, id: `U_1` }
const CLOSING = { number: 7, repository: { name: `shop`, owner: { login: `acme` } } }
const STATUS = { __typename: `StatusContext`, context: `ci/one`, state: `SUCCESS`, targetUrl: null }
const RUN = {
  __typename: `CheckRun`,
  name: `build`,
  status: `COMPLETED`,
  conclusion: `FAILURE`,
  detailsUrl: `https://ci.example.com/1`,
}
const COMMENTS = [
  { author: PERSON, body: `first`, createdAt: AT },
  { author: { login: `guest`, id: `U_2` }, body: `second`, createdAt: AT },
]
const PULL = {
  title: `Add a cart`,
  body: `Refs #7`,
  state: `OPEN`,
  headRefOid: OID,
  headRefName: `feat/cart`,
  baseRefName: `main`,
  baseRefOid: `b`.repeat(40),
  isDraft: false,
  mergeable: `MERGEABLE`,
  mergeStateStatus: `CLEAN`,
  isCrossRepository: false,
  url: `https://github.com/acme/shop/pull/3`,
}
const PULL_NODE = {
  ...PULL,
  author: PERSON,
  labels: { nodes: [{ name: `bug` }] },
  comments: list(COMMENTS),
  closingIssuesReferences: list([CLOSING]),
  statusCheckRollup: checks([
    STATUS,
    { ...RUN, checkSuite: { workflowRun: { workflow: { name: `CI` } } } },
    { ...RUN, status: `QUEUED`, conclusion: null, checkSuite: { workflowRun: null } },
  ]),
}
/** {@link PULL_NODE} as `gh pr view --json` prints it. */
const PULL_PRINTED: Record<string, unknown> = {
  ...PULL,
  author: { login: `owner` },
  labels: [{ name: `bug` }],
  comments: COMMENTS.map((comment) => ({ ...comment, author: { login: comment.author.login } })),
  closingIssuesReferences: [CLOSING],
  statusCheckRollup: [
    { ...STATUS, targetUrl: `` },
    { ...RUN, workflowName: `CI` },
    { ...RUN, status: `QUEUED`, conclusion: ``, workflowName: `` },
  ],
}
const pick = (from: Record<string, unknown>, fields: string) =>
  Object.fromEntries(fields.split(`,`).map((field) => [field, from[field]]))

const ISSUE = {
  number: 3,
  title: `Cart`,
  createdAt: AT,
  updatedAt: AT,
  state: `OPEN`,
  body: `Text`,
  url: `https://github.com/acme/shop/issues/3`,
}
const ISSUE_PRINTED = {
  ...ISSUE,
  labels: [{ name: `bug` }],
  author: { login: `owner` },
  milestone: { title: `One` },
  comments: [{ author: { login: `owner` }, body: `first`, createdAt: AT }],
}
const MERGED = { number: 3, title: `Cart`, body: `Text`, mergedAt: AT, mergeCommit: { oid: OID } }
const MILESTONE = { number: 1, title: `One`, due_on: null, open_issues: 2, closed_issues: 3 }
const TIP = { data: { repository: { defaultBranchRef: { name: `main`, target: { oid: OID } } } } }
const NO_PULL = {
  data: { repository: { item: null } },
  errors: [{
    type: `NOT_FOUND`,
    path: [`repository`, `item`],
    message: `Could not resolve to a PullRequest with the number of 3.`,
  }],
}
const NO_PULL_PRINTED = failed(
  `GraphQL: Could not resolve to a PullRequest with the number of 3. (repository.pullRequest)`,
)
const NOT_FOUND = `GitHub: not found or no access`

/** One read against both clients: what `gh` prints, what GitHub answers, what the caller gets. */
interface Case {
  name: string
  read(github: GitHub): Promise<unknown>
  gh: RunCommandResult
  http(): Response
  /** The answer, or `{ category, message }` of the failure. */
  gives: Record<string, unknown>
}
const tip = (github: GitHub) => github.defaultTip(REPO)
const closure = (github: GitHub) => github.issueClosure(REF)
const branch = (github: GitHub) => github.defaultBranch(REPO)
const CASES: Case[] = [
  {
    name: `a GraphQL read`,
    read: tip,
    gh: printed(TIP),
    http: () => json(TIP),
    gives: { answer: { branch: `main`, oid: OID } },
  },
  {
    name: `a GraphQL field error with partial data`,
    read: tip,
    gh: failed(`gh: Could not resolve to a Ref`, JSON.stringify(TIP)),
    http: () => json({ ...TIP, errors: [{ message: `Could not resolve to a Ref` }] }),
    gives: { category: NOT_FOUND },
  },
  {
    name: `a GraphQL error without data`,
    read: tip,
    gh: failed(`gh: Something went wrong`, `{"errors":[]}`),
    http: () => json({ errors: [{ message: `Something went wrong` }] }),
    gives: {
      category: `GitHub: call failed`,
      message: `gh api graphql failed: gh: Something went wrong`,
    },
  },
  {
    name: `GraphQL text that is no JSON`,
    read: tip,
    gh: printed(`<html>`),
    http: () => new Response(`<html>`),
    gives: { category: null, message: `gh api graphql printed no JSON` },
  },
  {
    name: `a GraphQL answer of an unexpected shape`,
    read: tip,
    gh: printed({ data: { repository: null } }),
    http: () => json({ data: { repository: null } }),
    gives: {
      category: null,
      message:
        `gh api graphql answered an unexpected shape: data.repository must be an object (was null)`,
    },
  },
  {
    name: `a REST read`,
    read: branch,
    gh: printed(`main\n`),
    http: () => json({ default_branch: `main` }),
    gives: { answer: `main` },
  },
  {
    name: `a REST read of a missing issue`,
    read: closure,
    gh: failed(`gh: Not Found (HTTP 404)`, `{"message":"Not Found"}`),
    http: () => json({ message: `Not Found` }, 404),
    gives: { answer: { state: `gone`, reason: null, labels: [] } },
  },
  {
    name: `a REST read of a deleted issue`,
    read: closure,
    gh: failed(`gh: This issue was deleted (HTTP 410)`),
    http: () => json({ message: `This issue was deleted` }, 410),
    gives: { answer: { state: `gone`, reason: null, labels: [] } },
  },
  {
    name: `a refused REST read`,
    read: closure,
    gh: failed(`gh: Forbidden (HTTP 403)`),
    http: () => json({ message: `Forbidden` }, 403),
    gives: {
      category: `GitHub: access refused`,
      message: `gh api failed: gh: Forbidden (HTTP 403)`,
    },
  },
  {
    name: `a REST read GitHub fails with a page that is no JSON`,
    read: branch,
    gh: failed(`gh: HTTP 502`),
    http: () => new Response(`<html>`, { status: 502 }),
    gives: { category: `GitHub: server error`, message: `gh api failed: gh: HTTP 502` },
  },
  {
    name: `a REST read without a filter`,
    read: (github) => github.listMilestones(REPO),
    gh: printed([MILESTONE]),
    http: () => json([MILESTONE]),
    gives: { answer: [MILESTONE] },
  },
  {
    name: `a raw file`,
    read: (github) => github.mainFile(REPO, `README.md`),
    gh: printed(`# Shop\n`),
    http: () => new Response(`# Shop\n`),
    gives: { answer: `# Shop\n` },
  },
  {
    name: `a missing raw file`,
    read: (github) => github.mainFile(REPO, `README.md`),
    gh: failed(`gh: Not Found (HTTP 404)`),
    http: () => json({ message: `Not Found` }, 404),
    gives: { answer: null },
  },
  {
    name: `a pull request to merge`,
    read: (github) => github.mergeView(REF),
    gh: printed(pick(PULL_PRINTED, MERGE_PR_FIELDS)),
    http: () => item(PULL_NODE),
    gives: { answer: pick(PULL_PRINTED, MERGE_PR_FIELDS) },
  },
  {
    name: `a missing pull request to merge`,
    read: (github) => github.mergeView(REF),
    gh: NO_PULL_PRINTED,
    http: () => json(NO_PULL),
    gives: { category: NOT_FOUND },
  },
  {
    name: `a pull request at the gate`,
    read: (github) => github.gateView(REF),
    gh: printed(pick(PULL_PRINTED, GATE_PR_FIELDS)),
    http: () => item(PULL_NODE),
    gives: { answer: pick(PULL_PRINTED, GATE_PR_FIELDS) },
  },
  {
    name: `a missing pull request at the gate`,
    read: (github) => github.gateView(REF),
    gh: NO_PULL_PRINTED,
    http: () => json(NO_PULL),
    gives: { category: NOT_FOUND },
  },
  {
    name: `an issue`,
    read: (github) => github.viewIssue(REF),
    gh: printed(ISSUE_PRINTED),
    http: () =>
      item({
        ...ISSUE,
        labels: { nodes: [{ name: `bug` }] },
        author: PERSON,
        milestone: { title: `One` },
        comments: list([COMMENTS[0]]),
      }),
    gives: { answer: ISSUE_PRINTED },
  },
  {
    name: `a missing issue`,
    read: (github) => github.viewIssue(REF),
    gh: NO_PULL_PRINTED,
    http: () => json(NO_PULL),
    gives: { category: NOT_FOUND },
  },
  {
    name: `a pull request's files`,
    read: (github) => github.pullFiles(REF),
    gh: printed({ files: [{ path: `a.ts`, additions: 1, deletions: 0 }] }),
    http: () => item({ files: list([{ path: `a.ts` }]) }),
    gives: { answer: [`a.ts`] },
  },
  {
    name: `a missing pull request's files`,
    read: (github) => github.pullFiles(REF),
    gh: NO_PULL_PRINTED,
    http: () => json(NO_PULL),
    gives: { answer: null },
  },
  {
    name: `the merged pull requests`,
    read: (github) => github.mergedPullTexts(REPO),
    gh: printed([{ ...MERGED, author: { login: `owner` } }]),
    http: () =>
      json({ data: { repository: { pullRequests: list([{ ...MERGED, author: PERSON }]) } } }),
    gives: {
      answer: [{
        number: 3,
        title: `Cart`,
        body: `Text`,
        author: `owner`,
        mergedAt: AT,
        mergeCommit: OID,
      }],
    },
  },
  {
    name: `the merged pull requests of a missing repository`,
    read: (github) => github.mergedPullTexts(REPO),
    gh: failed(`GraphQL: Could not resolve to a Repository`),
    http: () =>
      json({
        data: { repository: null },
        errors: [{ message: `Could not resolve to a Repository` }],
      }),
    gives: { category: NOT_FOUND },
  },
]

for (const { name, read, gh, http: github, gives } of CASES) {
  Deno.test(`#3356 ${name} reads the same through gh`, async () => {
    const seen = await outcome(read(ghCli(() => Promise.resolve(gh))))
    expect(seen).toMatchObject(gives)
  })
  Deno.test(`#3356 ${name} reads the same over HTTP and starts no gh`, async () => {
    const { exec, ran, sent } = http(github())
    expect(await outcome(read(ghCli(exec)))).toMatchObject(gives)
    expect(ran).toEqual([])
    expect(sent).toHaveLength(1)
    expect(new URL(sent[0].url).origin).toBe(API)
    expect(sent[0].headers.get(`authorization`)).toBe(`Bearer ${TOKEN}`)
  })
}

const REST = {
  default_branch: `main`,
  mergeable: null,
  state: `closed`,
  state_reason: `completed`,
  labels: [{ name: `bug`, color: `red` }],
  files: [{ filename: `a.ts` }],
  status: `ahead`,
  ahead_by: 2,
  allow_merge_commit: false,
  full_name: `acme/shop`,
  id: 12,
  body: null,
  base_commit: { sha: `b1` },
  merge_base_commit: { sha: `m1` },
  truncated: false,
  tree: [{ path: `a.sql` }, { path: `b.ts` }],
}
const HOOKS = [
  { id: 1, config: { url: `https://ci.example.com/api/hook` } },
  { id: 2, config: { url: `https://ci.example.com.evil.example/api/hook` } },
  { id: 3, config: {} },
]
// The right column is what `gh api --jq` prints for the same JSON.
for (
  const [filter, body, stdout] of [
    [`.default_branch`, REST, `main\n`],
    [`.default_branch`, {}, `\n`],
    [`.mergeable`, REST, `\n`],
    [`.state`, REST, `closed\n`],
    [`.files`, REST, `[{"filename":"a.ts"}]\n`],
    [`.status`, REST, `ahead\n`],
    [`.ahead_by`, REST, `2\n`],
    [`.allow_merge_commit`, REST, `false\n`],
    [REPO_NAME_JQ, REST, `acme/shop\n`],
    [REPO_IDENTITY_JQ, REST, `12 acme/shop\n`],
    [PULL_BODY_JQ, REST, `\n`],
    [PULL_BODY_JQ, { body: `Two\nlines` }, `Two\nlines\n`],
    [CLOSURE_JQ, REST, `{"state":"closed","reason":"completed","labels":["bug"]}\n`],
    [`.base_commit.sha, .merge_base_commit.sha`, REST, `b1\nm1\n`],
    [`.truncated, (.tree[].path | select(endswith(".sql")))`, REST, `false\na.sql\n`],
    [`.[].path`, REST.tree, `a.sql\nb.ts\n`],
    [woodpeckerHooksJq(`https://ci.example.com`), HOOKS, `1\n`],
    [
      DELIVERY_PULL_JQ,
      { request: { payload: { pull_request: { number: 3, head: { sha: OID } } } } },
      `3 ${OID}\n`,
    ],
  ] as const
) {
  Deno.test(`#3356 the filter ${filter} prints ${JSON.stringify(stdout)}`, async () => {
    const { run, ran } = http(json(body))
    expect(await run(`api`, `repos/${REPO}`, `--jq`, filter)).toEqual(printed(stdout))
    expect(ran).toEqual([])
  })
}

Deno.test(`#3356 a filter over an unexpected shape fails instead of printing nothing`, async () => {
  const { run } = http(json([]), json({ truncated: false }), new Response(`<html>`))
  for (const filter of [CLOSURE_JQ, `.truncated, (.tree[].path | select(endswith(".sql")))`]) {
    const out = await run(`api`, `repos/${REPO}`, `--jq`, filter)
    expect(out).toEqual(failed(`gh: GitHub answered an unexpected shape\n`))
  }
  expect(await run(`api`, `repos/${REPO}`, `--jq`, `.state`)).toMatchObject({ success: false })
})

const view = (
  kind: string,
  fields: string,
  n = `3`,
) => [kind, `view`, n, `-R`, REPO, `--json`, fields]
const pulls = (
  state: string,
  limit: string,
  fields: string,
) => [`pr`, `list`, `-R`, REPO, `--state`, state, `--limit`, limit, `--json`, fields]
const gql = (...rest: string[]) => [`api`, `graphql`, ...rest]
for (
  const args of [
    [`pr`, `merge`, `3`, `-R`, REPO, `--squash`],
    [`issue`, `comment`, `3`, `-R`, REPO, `--body`, `text`],
    [`api`, `repos/${REPO}/statuses/${OID}`, `-f`, `state=success`],
    [`api`, `--method`, `DELETE`, `repos/${REPO}/git/refs/heads/x`],
    [`api`, `-X`, `POST`, `repos/${REPO}/issues`],
    [`api`, `repos/${REPO}`, `--method`, `DELETE`],
    [`api`, `repos/${REPO}/issues`, `--paginate`, `--slurp`],
    [`api`, `repos/${REPO}`, `--jq`, `.unknown`],
    [`api`, `repos/${REPO}`, `-H`, `Accept: text/html`],
    [`api`, `repos/${REPO}`, `--jq`, `.state`, `-X`, `DELETE`],
    gql(`-f`, `query=mutation { a }`),
    gql(`-f`, `query=query { a }`, `--paginate`),
    gql(`-f`, `query=query { a }`, `-F`, `body=@/etc/passwd`),
    gql(`-f`, `owner=acme`),
    view(`pr`, `number,title`),
    view(`issue`, `files`),
    view(`pr`, `files`, `feat/cart`),
    [...view(`pr`, `files`).slice(0, 5), `--web`, `--json`, `files`],
    pulls(`closed`, `50`, MERGED_TEXTS),
    pulls(`merged`, `50`, `number`),
    [`search`, `prs`, `--json`, `url`],
    [`label`, `create`, `bug`],
  ]
) {
  Deno.test(`#3356 gh ${args.join(` `).slice(0, 90)} runs gh with the same arguments`, async () => {
    const { run, ran, sent } = http()
    expect(await run(...args)).toEqual(printed(`[]`))
    expect([ran, sent]).toEqual([[[`gh`, ...args]], []])
  })
}

Deno.test(`#3356 GraphQL variables keep their types`, async () => {
  const { run, sent } = http(json({ data: {} }))
  const query = `query($a: Int!) { a }`
  await run(...gql(`-f`, `query=${query}`, `-F`, `a=5`, `-f`, `b=5`, `-f`, `c=x=\ny`))
  expect(sent[0]).toMatchObject({
    url: `${API}/graphql`,
    method: `POST`,
    body: { query, variables: { a: 5, b: `5`, c: `x=\ny` } },
  })
})

// The quota.

const NOW = 1_800_000_000_000
const RESET = NOW / 1000 + 60
const USED_UP = `API rate limit already exceeded for user ID 5.`
for (
  const [name, read, answer] of [
    [`a query answered 200`, tip, () => json({ errors: [{ message: USED_UP }] })],
    [`a query answered 403`, tip, () => json({ message: USED_UP }, 403)],
    [
      `a view answered 200`,
      (github) => github.gateView(REF),
      () => json({ errors: [{ message: USED_UP }] }),
    ],
    [
      `a view answered 403`,
      (github) => github.gateView(REF),
      () => json({ message: USED_UP }, 403),
    ],
  ] satisfies [string, Case[`read`], () => Response][]
) {
  Deno.test(`#3356 a used-up quota on ${name} pauses GraphQL over HTTP and gh once, REST goes on`, async () => {
    using _ = new FakeTime(NOW)
    const { exec, ran, sent } = http(
      answer(),
      answer(),
      json({ default_branch: `main` }),
    )
    const resets: number[] = []
    const github = ghCli(exec, undefined, (reset) => resets.push(reset))
    const paused = /GitHub GraphQL rate limited, retry at/
    await Promise.all([1, 2].map(() => expect(read(github)).rejects.toThrow(paused)))
    expect([...new Set(resets)]).toEqual([NOW + 60_000])
    await expect(github.mergeView(REF)).rejects.toThrow(paused)
    await expect(github.openIssueTexts(REPO)).rejects.toThrow(paused)
    expect(await github.defaultBranch(REPO)).toBe(`main`)
    expect(sent.map(({ url }) => url.slice(API.length))).toEqual([
      `/graphql`,
      `/graphql`,
      `/repos/acme/shop`,
    ])
    expect(ran).toEqual([])
  })
}

/** The headers GitHub sends with `remaining` requests left until `reset`, in seconds. */
const left = (remaining: number, reset = RESET, resource = `core`) => ({
  "x-ratelimit-remaining": `${remaining}`,
  "x-ratelimit-reset": `${reset}`,
  "x-ratelimit-resource": resource,
})

for (
  const [name, answer] of [
    [`a refused answer`, () => json({ message: USED_UP }, 403, left(0))],
    [`a 429`, () => json({ message: USED_UP }, 429, left(0))],
    [`the last one allowed`, () => json({ default_branch: `main` }, 200, left(0))],
  ] as const
) {
  Deno.test(`#3528 no REST request goes out after ${name} until the reset in its headers`, async () => {
    using time = new FakeTime(NOW)
    const { exec, ran, sent, allowance } = http(
      answer(),
      json({ data: { repository: { nameWithOwner: REPO } } }),
      json({ default_branch: `main` }, 200, left(4999, RESET + 3600)),
    )
    const github = ghCli(exec, undefined, undefined, allowance)
    await github.defaultBranch(REPO).catch(() => {})
    expect(allowance.retryAt()).toBe(RESET * 1000)
    time.tick(59_999)
    // A read over HTTP, one `gh` makes and a write are all refused here; GraphQL goes on.
    await expect(github.defaultBranch(REPO)).rejects.toThrow(`gh api failed`)
    await expect(github.triggerPipeline(REF, OID)).rejects.toThrow(`failed (HTTP 403)`)
    await expect(github.rerunFailed(REPO, `1`)).rejects.toThrow(`gh run rerun failed`)
    await exec([`gh`, `api`, `graphql`, `-f`, `query=query { a }`], { signal: NEVER })
    await github.openIssueTexts(REPO)
    expect(sent.map(({ url }) => url.slice(API.length))).toEqual([`/repos/acme/shop`, `/graphql`])
    expect(ran.map((argv) => argv[1])).toEqual([`issue`])
    time.tick(1)
    expect(await github.defaultBranch(REPO)).toBe(`main`)
    expect(allowance.shortage()).toBeNull()
  })
}

Deno.test(`a GraphQL refusal pauses GraphQL until the reset in its headers, not REST`, async () => {
  using time = new FakeTime(NOW)
  const refusal = { errors: [{ message: `API rate limit already exceeded for user ID 1` }] }
  const { exec, sent, ran, allowance, graphql } = http(
    json(refusal, 200, left(0, RESET + 600, `graphql`)),
    json({ default_branch: `main` }),
  )
  let told = 0
  const github = ghCli(exec, undefined, (reset) => told = reset, allowance, graphql)
  const until = `retry at ${new Date((RESET + 600) * 1000).toISOString()}`
  await expect(github.prStates([REF])).rejects.toThrow(until)
  expect(told).toBe((RESET + 600) * 1000)
  // Past any pause a refusal without headers would start.
  time.tick(600_000)
  await expect(github.openIssueTexts(REPO)).rejects.toThrow(until)
  expect(await github.defaultBranch(REPO)).toBe(`main`)
  expect([sent.length, ran.length]).toEqual([2, 0])
})

Deno.test(`#3528 a mergeable read skipped while REST is paused stays unknown`, async () => {
  using _ = new FakeTime(NOW)
  const { exec, allowance } = http(json({ default_branch: `main` }, 200, left(0)))
  const github = ghCli(
    (argv, options) =>
      argv[1] === `pr`
        ? Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({
            number: 3,
            title: `t`,
            body: ``,
            author: { login: `acme` },
            state: `OPEN`,
            mergeable: `UNKNOWN`,
            headRefOid: OID,
            headRefName: `a`,
            baseRefName: `main`,
            isDraft: false,
            isCrossRepository: false,
            labels: [],
            comments: [],
            statusCheckRollup: [],
            closingIssuesReferences: [],
            mergeStateStatus: `UNKNOWN`,
          }),
          stderr: ``,
        })
        : exec(argv, options),
    undefined,
    undefined,
    allowance,
  )
  await github.defaultBranch(REPO)
  expect((await github.mergeView(REF)).mergeable).toBe(`UNKNOWN`)
})

Deno.test(`#3528 the allowance is low below the mark, for REST's own requests and until the reset`, () => {
  using time = new FakeTime(NOW)
  const allowance = restAllowance()
  const saw = (headers: Record<string, string>) => {
    allowance.saw(new Headers(headers))
    return allowance.shortage()
  }
  const low = { reset: RESET * 1000, usedUp: false }
  expect(saw({})).toBeNull()
  expect(saw(left(0, RESET, `search`))).toBeNull()
  expect(saw(left(5, NOW / 1000))).toBeNull()
  expect(saw(left(5, NOW))).toBeNull()
  expect(saw(left(REST_LOW))).toBeNull()
  expect(saw(left(REST_LOW - 1))).toEqual(low)
  // An answer that overtook a later one.
  expect(saw(left(REST_LOW + 5))).toEqual(low)
  expect(allowance.retryAt()).toBe(0)
  expect(saw(left(0))).toEqual({ ...low, usedUp: true })
  time.tick(60_000)
  expect(allowance.shortage()).toBeNull()
  expect(saw(left(5000, RESET + 3600))).toBeNull()
})

// Unchanged answers.

const tagged = (state: string, etag: string) => json({ state }, 200, { etag })
const unchanged = () => new Response(null, { status: 304 })
const asked = (sent: Sent[]) => sent.map(({ headers }) => headers.get(`if-none-match`))
const state = [`api`, `repos/${REPO}/issues/3`, `--jq`, `.state`]

Deno.test(`#3356 an unchanged answer is reused and a changed one replaces it`, async () => {
  const { run, sent } = http(
    tagged(`open`, `"1"`),
    unchanged(),
    tagged(`closed`, `"2"`),
    unchanged(),
  )
  const read = async () => (await run(...state)).stdout
  expect([await read(), await read(), await read(), await read()])
    .toEqual([`open\n`, `open\n`, `closed\n`, `closed\n`])
  expect(asked(sent)).toEqual([null, `"1"`, `"1"`, `"2"`])
})

Deno.test(`#3356 a raw file and the JSON of the same path never share an answer`, async () => {
  const path = `repos/${REPO}/contents/a`
  const { run, sent } = http(tagged(`x`, `"1"`), new Response(`raw`, { headers: { etag: `"2"` } }))
  await run(`api`, path)
  expect((await run(`api`, path, `-H`, RAW_FILE)).stdout).toBe(`raw`)
  expect(asked(sent)).toEqual([null, null])
  expect(sent[1].headers.get(`accept`)).toBe(`application/vnd.github.raw+json`)
})

Deno.test(`#3356 a failed answer is never kept`, async () => {
  const { run, sent } = http(json({ message: `Gone` }, 410, { etag: `"1"` }), tagged(`open`, `"2"`))
  expect((await run(...state)).success).toBe(false)
  expect((await run(...state)).stdout).toBe(`open\n`)
  expect(asked(sent)).toEqual([null, null])
})

Deno.test(`#3356 only the latest answers are kept`, async () => {
  const count = CACHE_MAX_ENTRIES + 1
  const { run, sent } = http(
    ...Array.from({ length: count }, (_, i) => json({}, 200, { etag: `"${i}"` })),
    unchanged(),
    json({}),
  )
  for (let i = 0; i < count; i++) await run(`api`, `items/${i}`)
  await run(`api`, `items/1`)
  await run(`api`, `items/0`)
  expect(asked(sent).slice(count)).toEqual([`"1"`, null])
})

Deno.test(`#3356 a body at the size bound is read, one over it fails, and a full cache drops the oldest`, async () => {
  const big = `x`.repeat(BODY_MAX_BYTES)
  const { run, exec, sent } = http(
    tagged(`open`, `"1"`),
    // The kept answer leaves the cache while GitHub answers that it did not change.
    async () => {
      expect((await run(`api`, `big`)).stdout.length).toBe(BODY_MAX_BYTES)
      return unchanged()
    },
    new Response(big, { headers: { etag: `"2"` } }),
    tagged(`closed`, `"3"`),
    new Response(`${big}x`),
  )
  await run(...state)
  expect((await run(...state)).stdout).toBe(`open\n`)
  expect((await run(...state)).stdout).toBe(`closed\n`)
  expect(asked(sent)).toEqual([null, `"1"`, null, `"1"`])
  const over = await exec([`gh`, `api`, `bigger`], { signal: NEVER })
  expect(over).toEqual(failed(`gh: the answer is over ${BODY_MAX_BYTES} bytes\n`))
})

Deno.test(`#3356 an unasked 304 fails instead of reading as an empty answer`, async () => {
  const { run } = http(unchanged())
  expect(await run(`api`, `rate_limit`)).toEqual(failed(`gh: HTTP 304\n`))
})

// Redirects.

const moved = (location: string) => new Response(null, { status: 301, headers: { location } })

Deno.test(`#3356 a renamed repository is followed on the same origin, three times at most`, async () => {
  const { run, sent } = http(moved(`${API}/repositories/7`), moved(`/repositories/8`), json({}))
  expect((await run(`api`, `repos/acme/old`)).success).toBe(true)
  expect(sent.map(({ url }) => url))
    .toEqual([`${API}/repos/acme/old`, `${API}/repositories/7`, `${API}/repositories/8`])
  const loop = http(...Array.from({ length: 9 }, () => moved(`/again`)))
  expect((await loop.run(`api`, `again`)).stderr).toBe(`gh: HTTP 301\n`)
  expect(loop.sent).toHaveLength(4)
})

for (const location of [`https://evil.example/x`, `//evil.example/x`, `http://api.github.com/x`]) {
  Deno.test(`#3356 ${location} gets no request, as a redirect or as a path`, async () => {
    const { run, sent, ran } = http(moved(location))
    const refused = failed(`gh: refused to send a request outside ${API}\n`)
    expect(await run(`api`, `repos/${REPO}`)).toEqual(refused)
    expect(sent.map(({ url }) => url)).toEqual([`${API}/repos/${REPO}`])
    expect(await run(`api`, location)).toEqual(refused)
    expect([sent.length, ran]).toEqual([1, []])
  })
}

// Timeouts and interruptions.

/** Rejects when `signal` aborts, as the platform's `fetch` does. */
const silent = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => signal.addEventListener(`abort`, () => reject(signal.reason)))
const stalled = (signal: AbortSignal) =>
  new Response(
    new ReadableStream({
      start(body) {
        body.enqueue(new TextEncoder().encode(`{"sta`))
        signal.addEventListener(`abort`, () => body.error(signal.reason))
      },
    }),
  )
for (
  const [when, answer] of [
    [`before the headers`, (_: Sent, signal: AbortSignal) => silent(signal)],
    [`during the body`, (_: Sent, signal: AbortSignal) => stalled(signal)],
  ] as const
) {
  Deno.test(`#3356 a read that times out ${when} fails as a killed gh does`, async () => {
    for (const read of [branch, tip, (github: GitHub) => github.gateView(REF)]) {
      const timer = new AbortController()
      using _ = stub(AbortSignal, `timeout`, () => timer.signal)
      const { exec } = http((sent, signal) => {
        setTimeout(() => timer.abort(new DOMException(TOKEN, `TimeoutError`)))
        return answer(sent, signal)
      })
      const seen = await outcome(read(ghCli(exec)))
      expect(seen).toMatchObject({ category: `GitHub: timed out` })
      expect(JSON.stringify(seen)).not.toContain(TOKEN)
    }
  })

  Deno.test(`#3356 a caller interrupted ${when} ends its own read only`, async () => {
    const mine = new AbortController()
    let answered = () => {}
    const both = new Promise<void>((resolve) => answered = resolve)
    const { exec, sent } = http(
      answer,
      async () => {
        await both
        return json({ state: `open` })
      },
    )
    const argv = [`gh`, ...state]
    const ended = exec(argv, { signal: mine.signal })
    const other = exec(argv, { signal: NEVER })
    mine.abort()
    expect(await ended).toMatchObject({ success: false, signal: `SIGTERM` })
    answered()
    expect(await other).toEqual(printed(`open\n`))
    expect(sent).toHaveLength(2)
  })
}

// The token.

for (
  const [name, answer] of [
    [`a network error`, () => Promise.reject(new TypeError(`failed: Bearer ${TOKEN}`))],
    [`an HTTP error that echoes it`, () => json({ message: `Bad ${TOKEN}` }, 401)],
    [
      `a message that echoes it at the length limit`,
      () => json({ message: `${`x`.repeat(990)}${TOKEN}` }, 500),
    ],
    [`a GraphQL error that echoes it`, () => json({ errors: [{ message: `Bad ${TOKEN}` }] })],
    [`an unexpected shape that echoes it`, () => json({ data: TOKEN })],
  ] satisfies [string, () => Response | Promise<Response>][]
) {
  Deno.test(`#3356 the token is in no error, log line or result of ${name}`, async () => {
    const reads = [branch, tip, (github: GitHub) => github.mergeView(REF)]
    const logged: unknown[][] = []
    using _ = stub(console, `error`, (...line) => void logged.push(line))
    const { exec, ran } = http(...reads.map(() => answer))
    const results: RunCommandResult[] = []
    const github = ghCli(async (argv, options) => {
      const out = await exec(argv, options)
      results.push(out)
      return out
    })
    const errors: unknown[] = []
    for (const read of reads) errors.push(await outcome(read(github)))
    expect(results).toHaveLength(reads.length)
    // Its first letters too, so a cut never leaves a part of it.
    expect(JSON.stringify([results, errors, logged, ran])).not.toContain(TOKEN.slice(0, 6))
  })
}

Deno.test(`#3356 a network error reads as GitHub not reached`, async () => {
  const { exec } = http(() => Promise.reject(new TypeError(`any`)))
  expect(await outcome(branch(ghCli(exec)))).toEqual({
    category: `GitHub: not reached`,
    message: `gh api failed: gh: error connecting to api.github.com`,
  })
})

// Views of many pages.

const comment = (i: number) => ({ author: PERSON, body: `c${i}`, createdAt: AT })
const check = (i: number) => ({ ...STATUS, context: `ci/${i}` })
const range = <T>(from: number, to: number, make: (i: number) => T) =>
  Array.from({ length: to - from }, (_, i) => make(from + i))

Deno.test(`#3356 a view reads every page of comments and of checks`, async () => {
  const next = ({ body }: Sent) => {
    if (body!.variables.after === `c1`) return item({ comments: list(range(100, 150, comment)) })
    const last = body!.variables.after === `s2`
    return item({
      statusCheckRollup: last
        ? checks(range(200, 201, check))
        : checks(range(100, 200, check), more(`s2`)),
    })
  }
  const { exec, sent } = http(
    item({
      ...PULL_NODE,
      comments: list(range(0, 100, comment), more(`c1`)),
      statusCheckRollup: checks(range(0, 100, check), more(`s1`)),
    }),
    next,
    next,
    next,
  )
  const seen = await ghCli(exec).mergeView(REF)
  expect(seen.comments?.map(({ body }) => body)).toEqual(range(0, 150, (i) => `c${i}`))
  expect(seen.statusCheckRollup?.map(({ context }) => context))
    .toEqual(range(0, 201, (i) => `ci/${i}`))
  expect(sent.map(({ body }) => body!.variables.after).toSorted()).toEqual([`c1`, null, `s1`, `s2`])
})

const files = view(`pr`, `files`)
const page = (cursor: string | null) => item({ files: list([{ path: `a` }], more(cursor)) })
Deno.test(`#3356 a list that never ends, or gives no cursor, fails instead of being cut`, async () => {
  const endless = http(...range(0, MAX_PAGES + 1, () => page(`next`)))
  const never = failed(`GraphQL: the files of ${REF} never end\n`)
  expect(await endless.run(...files)).toEqual(never)
  expect(endless.sent).toHaveLength(MAX_PAGES)
  expect(await http(page(null)).run(...files)).toEqual(never)
})

Deno.test(`#3356 a view whose head moves between two pages of checks fails`, async () => {
  const next = `b`.repeat(40)
  for (const second of [checks([check(1)], END, next), { nodes: [] }]) {
    const { run } = http(
      item({ ...PULL_NODE, statusCheckRollup: checks([check(0)], more(`s1`)) }),
      item({ statusCheckRollup: second }),
    )
    expect(await run(...view(`pr`, MERGE_PR_FIELDS)))
      .toEqual(failed(`GraphQL: ${REF} changed during the read\n`))
  }
})

Deno.test(`#3356 a head without checks prints an empty list, and a pull request without a commit null`, async () => {
  const bare = { nodes: [{ commit: { oid: OID, statusCheckRollup: null } }] }
  for (const [raw, shown] of [[bare, []], [{ nodes: [] }, null]]) {
    const { run } = http(item({ ...PULL_NODE, statusCheckRollup: raw }))
    const out = await run(...view(`pr`, MERGE_PR_FIELDS))
    expect(JSON.parse(out.stdout).statusCheckRollup).toEqual(shown)
  }
})

Deno.test(`#3356 a check without its state or of an unknown kind fails the view instead of passing on`, async () => {
  for (const odd of [{ ...STATUS, state: undefined }, { __typename: `New` }]) {
    const { run } = http(item({ ...PULL_NODE, statusCheckRollup: checks([odd]) }))
    expect(await run(...view(`pr`, MERGE_PR_FIELDS)))
      .toEqual(failed(`GraphQL: GitHub answered an unexpected shape\n`))
  }
})

for (
  const [who, author, login] of [
    [`a person`, PERSON, `owner`],
    [`a bot`, { login: `renovate` }, `app/renovate`],
    [`a deleted account`, null, `app/`],
  ] as const
) {
  Deno.test(`#3356 ${who} is the author gh names`, async () => {
    const { run } = http(item({ ...PULL_NODE, author }))
    const out = await run(...view(`pr`, GATE_PR_FIELDS))
    expect(JSON.parse(out.stdout).author).toEqual({ login })
  })
}

for (const [kind, fields] of [[`pr`, GATE_PR_FIELDS], [`issue`, VIEW_ISSUE]]) {
  Deno.test(`#3356 gh ${kind} view marks a comment by a bot or a deleted account on every page`, async () => {
    const by = (author: unknown) => ({ author, body: `text`, createdAt: AT })
    const authors = [by(PERSON), by({ login: `owner` }), by(null)]
    const node = { ...PULL_NODE, ...ISSUE, milestone: null }
    const { run, sent } = http(
      item({ ...node, comments: list(authors, more(`c1`)) }),
      item({ comments: list(authors) }),
    )
    const { comments } = JSON.parse((await run(...view(kind, fields))).stdout)
    const logins = [`owner`, `app/owner`, `app/`]
    expect(comments.map(({ author }: { author: { login: string } }) => author.login))
      .toEqual([...logins, ...logins])
    // The second query asks for comments alone: without the id every person would read as a bot.
    expect(sent[1].body!.query).toContain(`author { login ... on User { id } }`)
  })
}

Deno.test(`#3356 a gate marker counts from the owner, not from a bot of the same login`, async () => {
  const { owner: login } = install()
  const body = `<!-- agent -->\nGate passed.\n<!-- gate-passed ${OID} -->`
  const passedBy = async (author: unknown) => {
    const comments = list([{ author, body, createdAt: AT }])
    const { exec } = http(item({ ...PULL_NODE, comments }))
    return gatePassedHead((await ghCli(exec).gateView(REF)).comments ?? [])
  }
  expect(await passedBy({ login, id: `U_1` })).toBe(OID)
  expect(await passedBy({ login })).toBeNull()
})

Deno.test(`#3356 a check run without a check suite prints no workflow`, async () => {
  const contexts = checks([{ ...RUN, checkSuite: null }])
  const { run } = http(item({ ...PULL_NODE, statusCheckRollup: contexts }))
  const out = await run(...view(`pr`, MERGE_PR_FIELDS))
  expect(out).toMatchObject({ success: true, stderr: `` })
  expect(JSON.parse(out.stdout).statusCheckRollup).toEqual([{ ...RUN, workflowName: `` }])
})

Deno.test(`#3356 a client without a token is refused at once`, () => {
  const gh: Exec = () => Promise.resolve(printed(``))
  expect(() => githubHttp(gh, { token: ``, fetch })).toThrow(`githubHttp needs a GitHub token`)
})

Deno.test(`#3356 an issue's fields are the ones this client reads`, async () => {
  const seen: string[][] = []
  await ghCli((argv) => {
    seen.push(argv)
    return Promise.resolve(printed(ISSUE_PRINTED))
  }).viewIssue(REF)
  expect(seen).toEqual([[`gh`, ...view(`issue`, VIEW_ISSUE)]])
})

const pullPage = (from: number, to: number, pageInfo: unknown) =>
  json({
    data: {
      repository: {
        pullRequests: list(
          range(from, to, (number) => ({
            number,
            title: `t`,
            author: PERSON,
            headRefName: `x`,
            headRefOid: OID,
            isCrossRepository: false,
            body: ``,
          })),
          pageInfo,
        ),
      },
    },
  })

Deno.test(`#3356 a list of pull requests reads each page once, up to its limit`, async () => {
  // A pull request opened between two pages moves one onto the next page again.
  const { run, sent } = http(pullPage(0, 100, more(`p1`)), pullPage(99, 149, END))
  const out = await run(...pulls(`open`, `1000`, TRAIN_PR_FIELDS))
  expect(JSON.parse(out.stdout).map(({ number }: { number: number }) => number))
    .toEqual(range(0, 149, (i) => i))
  expect(sent.map(({ body }) => body!.variables)).toMatchObject([
    { first: 100, after: null },
    { first: 100, after: `p1` },
  ])
  const capped = http(pullPage(0, 50, more(`p1`)))
  expect((await capped.run(...pulls(`open`, `50`, TRAIN_PR_FIELDS))).success).toBe(true)
  expect(capped.sent.map(({ body }) => body!.variables.first)).toEqual([50])
  const lost = http(pullPage(0, 100, more(null)))
  expect(await lost.run(...pulls(`open`, `1000`, TRAIN_PR_FIELDS)))
    .toEqual(failed(`GraphQL: the pull requests of ${REPO} never end\n`))
})

// Issue lists.

const LIST = `${API}/repos/${REPO}/issues?state=open&per_page=100`
const NEXT = `${API}/repositories/1/issues?state=open&per_page=100&after=abc`
const owned = () => ({ login: install().owner, type: `User` })
const row = (number: number, fields: Record<string, unknown> = {}) => ({
  number,
  title: `Issue ${number}`,
  url: `${API}/repos/${REPO}/issues/${number}`,
  html_url: `https://github.com/${REPO}/issues/${number}`,
  labels: [{ id: 1, name: `bug` }],
  user: owned(),
  milestone: null,
  body: null,
  created_at: AT,
  updated_at: AT,
  ...fields,
})
const linked = (next?: string): Record<string, string> =>
  next ? { link: `<${next}>; rel="next", <${LIST}>; rel="first"` } : {}
const rows = (numbers: number[], etag: string, next?: string) =>
  json(numbers.map((number) => row(number)), 200, { etag, ...linked(next) })
const numbers = async (read: Promise<{ number: number }[]>) =>
  (await read).map(({ number }) => number)

Deno.test(`both issue lists of an unchanged repository share one cached answer`, async () => {
  const { exec, sent } = http(rows([2, 1], `"1"`), unchanged())
  const github = ghCli(exec)
  expect(await numbers(github.listIssues(REPO))).toEqual([2, 1])
  expect(await numbers(github.waitingIssues(REPO))).toEqual([2, 1])
  expect(sent.map(({ url }) => url)).toEqual([LIST, LIST])
  expect(asked(sent)).toEqual([null, `"1"`])
})

Deno.test(`an unchanged first page of issues still leads to the second`, async () => {
  const { exec, sent } = http(
    rows([2], `"1"`, NEXT),
    rows([1], `"2"`),
    unchanged(),
    unchanged(),
  )
  const github = ghCli(exec)
  expect(await numbers(github.listIssues(REPO))).toEqual([2, 1])
  expect(await numbers(github.listIssues(REPO))).toEqual([2, 1])
  expect(sent.map(({ url }) => url)).toEqual([LIST, NEXT, LIST, NEXT])
})

Deno.test(`a full last page is read fresh, so the next page it gains is found`, async () => {
  const full = range(2, 102, (n) => n)
  const { exec, sent } = http(
    rows(full, `"1"`),
    rows(full, `"1"`, NEXT),
    rows([1], `"2"`),
    unchanged(),
    unchanged(),
  )
  const github = ghCli(exec)
  expect(await numbers(github.listIssues(REPO))).toEqual(full)
  expect(await numbers(github.listIssues(REPO))).toEqual([...full, 1])
  // Full but no longer the last, the first page is revalidated again.
  expect(await numbers(github.listIssues(REPO))).toEqual([...full, 1])
  expect(asked(sent)).toEqual([null, null, null, `"1"`, `"2"`])
})

Deno.test(`a failure on the second page of issues fails the whole list`, async () => {
  const { exec } = http(rows([2], `"1"`, NEXT), json({ message: `Server Error` }, 500))
  await expect(ghCli(exec).listIssues(REPO)).rejects.toThrow(`Server Error (HTTP 500)`)
})

Deno.test(`a next page of issues on another host is refused`, async () => {
  const { exec, sent } = http(rows([2], `"1"`, `https://example.com/issues?after=abc`))
  await expect(ghCli(exec).listIssues(REPO)).rejects.toThrow(`refused to send a request outside`)
  expect(sent).toHaveLength(1)
})

Deno.test(`a list of issues that never ends fails instead of being cut`, async () => {
  const { exec, sent } = http(...range(0, MAX_PAGES + 1, () => rows([1], `"1"`, NEXT)))
  await expect(ghCli(exec).listIssues(REPO)).rejects.toThrow(`never ends`)
  expect(sent).toHaveLength(MAX_PAGES)
})

Deno.test(`issue rows map alike over HTTP and through gh, without pull requests`, async () => {
  const listed = [
    ...range(100, 100 + WAITING_ISSUES_LIMIT + 1, (n) => row(n, { pull_request: {} })),
    row(5, { user: null }),
    row(4, { user: { login: `dependabot[bot]`, type: `Bot` } }),
    row(3, { user: { login: `guest`, type: `User` } }),
    row(2, { milestone: { number: 1, title: `v1` }, body: `text` }),
    row(2),
  ]
  const gh: Exec = () => Promise.resolve(printed(listed))
  const clients = [ghCli(http(json(listed), json(listed)).exec), ghCli(gh)]
  for (const github of clients) {
    const waiting = await github.waitingIssues(REPO)
    expect(waiting.map(({ number, author }) => [number, author?.login ?? null])).toEqual([
      [5, null],
      [4, `app/dependabot`],
      [3, `guest`],
      [2, install().owner],
    ])
    expect(waiting[3].url).toBe(`https://github.com/${REPO}/issues/2`)
    expect(await github.listIssues(REPO)).toEqual([{
      number: 2,
      title: `Issue 2`,
      labels: [{ name: `bug` }],
      author: { login: install().owner },
      milestone: null,
      createdAt: AT,
      updatedAt: AT,
    }])
  }
})

Deno.test(`a label's timeline is read page by page over HTTP, unchanged pages from cache`, async () => {
  const path = `${API}/repos/${REPO}/issues/3/timeline?per_page=100`
  const added = (name: string, created_at: string) => ({
    event: `labeled`,
    label: { name },
    created_at,
  })
  const early = `2026-12-01T00:00:00Z`
  const late = `2026-12-02T00:00:00Z`
  const { exec, sent } = http(
    json([{ event: `committed` }, added(`ready`, early)], 200, { etag: `"1"`, ...linked(NEXT) }),
    json([added(`ready`, late), added(`other`, `2026-12-03T00:00:00Z`)], 200, { etag: `"2"` }),
    unchanged(),
    unchanged(),
  )
  const github = ghCli(exec)
  expect(await github.labelledSince(REF, `ready`)).toBe(Date.parse(late))
  expect(await github.labelledSince(REF, `ready`)).toBe(Date.parse(late))
  expect(sent.map(({ url }) => url)).toEqual([path, NEXT, path, NEXT])
})
