/**
 * A fake `gh` for the queue's tests: an {@link Exec} that answers the commands `ghCli` sends from
 * maps the test fills, and records every command it was asked to run, `gh` or not.
 *
 * @module
 */
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import {
  BRANCH_PR_FIELDS,
  BUMP_PR_FIELDS,
  type ClosingPull,
  CLOSURE_JQ,
  type CommitStatus,
  DELIVERY_MAIN_JQ,
  DELIVERY_PULL_JQ,
  DELIVERY_TAG_JQ,
  type Exec,
  GATE_PR_FIELDS,
  type GateView,
  type Issue,
  type MainCommit,
  MERGE_PR_FIELDS,
  PULL_BODY_JQ,
  RAW_FILE,
  REPO_IDENTITY_JQ,
  REPO_NAME_JQ,
  TITLED_FIELDS,
  TITLED_PR_FIELDS,
  TRAIN_PR_FIELDS,
  WAITING_PR_FIELDS,
  type WaitingIssue,
  woodpeckerHooksJq,
} from "../github.ts"
import { install } from "@server/engine-settings/+lib.ts"

/**
 * The id the fake answers for the repository GitHub names `current` now: the same for every name
 * that `renames` maps to it, as GitHub keeps a renamed repository's id.
 */
export const fakeRepoId = (current: string): number =>
  [...current].reduce((id, char) => (id * 31 + char.charCodeAt(0)) % 1_000_000_007, 7)

/** An issue as `gh issue view` answers it, with the URL `gh` adds. */
export type View = Issue & {
  state: string
  body: string
  comments: { author: { login: string } | null; body: string }[]
  url: string
}

/** A REST issue as `gh api` answers it. */
export interface RestIssue {
  /** GitHub's numeric id, which a blocked-by link names. */
  id?: number
  number: number
  state: string
  repository_url: string
  title?: string | null
  /** Why a closed issue closed, such as `not_planned`; none when missing. */
  state_reason?: string | null
  /** Its labels, as names or label objects; a sub-issue has them. */
  labels?: (string | { name?: string | null })[]
}

/** A webhook delivery as the fake keeps it, with the pull request or push its payload names. */
export interface FakeDelivery {
  /** Past 2^53, as GitHub's are: the list prints it as a bare number. */
  id: string
  event: string
  action: string
  status_code: number
  number: number
  /** The pull request's head, or the commit a push left on its branch. */
  sha: string
  /** The branch of a `push`; the default branch is `main`. */
  branch?: string
  /** The tag of a `push` of a tag, which then has no `branch`. */
  tag?: string
}

/** A repository's webhook; its URL decides whether it posts to Woodpecker. */
export interface FakeHook {
  id: number
  url: string
  deliveries: FakeDelivery[]
}

/** The fake, with its answers open to the test. */
export interface FakeGh {
  exec: Exec
  /** Every command run, `gh` included as the first word. */
  calls: string[][]
  /** Open issues by repository; a repository not here makes `gh issue list` fail. */
  issues: Map<string, Issue[]>
  /** Open milestones by repository; none when missing. */
  milestones: Map<string, unknown[]>
  /** `gh issue view` answers by `owner/repo#n`; a missing one fails, as a deleted issue does. */
  views: Map<string, View>
  /** Blocked-by lists by `owner/repo#n`; none when missing. */
  blockedBy: Map<string, RestIssue[]>
  /**
   * `gh api repos/<repo>/issues/<n>` answers by `owner/repo#n`; a missing one fails with a 404, a
   * failing one with a 502.
   */
  restIssues: Map<string, RestIssue>
  /** Parents by `owner/repo#n`; a missing one fails with a 404. */
  parents: Map<string, RestIssue>
  /** Open pull requests by repository; none when missing. */
  pulls: Map<string, unknown[]>
  /**
   * When each `owner/repo#n` got `in-progress`, one list per timeline page; no page holds any
   * when missing.
   */
  labeled: Map<string, string[][]>
  /**
   * Open issues by repository as the "Waiting on you" read gives them (`WaitingIssue`);
   * a repository not here makes that read fail.
   */
  waitingIssues: Map<string, unknown[]>
  /** Open pull requests by repository for the "Waiting on you" read; none when missing. */
  waitingPulls: Map<string, unknown[]>
  /** What `gh search prs` lists for the gate sweep; `null` makes the search fail. */
  search: unknown[] | null
  /**
   * Each renamed repository's current `owner/name` by its old one, as `gh api repos/<repo> --jq
   * .full_name` answers it, and the current name of the repository id read ({@link fakeRepoId});
   * a repository not here answers its own name, one in `failing` fails.
   */
  renames: Map<string, string>
  /**
   * Each repository's default branch, as `gh api repos/<repo> --jq .default_branch` answers it; a
   * repository not here answers `main`, and `default-branch <repo>` in `failing` fails the read.
   */
  defaultBranches: Map<string, string>
  /** Whether `owner/repo` allows merge commits; missing ones answer `true`. */
  allowMergeCommit: Map<string, boolean>
  /** Remote branches deleted via `DELETE repos/<repo>/git/refs/heads/<branch>`, as `repo:branch`. */
  deletedBranches: string[]
  /**
   * When each `owner/repo#n` last changed base, as `pullBase` reads it; never when not here.
   * `pull-base <ref>` in `failing` fails the read.
   */
  baseChanges: Map<string, string>
  /** `gh pr view` answers for the gate sweep by `owner/repo#n`; a missing one fails. */
  gateViews: Map<string, unknown>
  /** `gh pr view` answers for merge on green by `owner/repo#n`; a missing one fails. */
  mergeViews: Map<string, unknown>
  /** The merge snapshot nodes by `owner/repo#n`; one not here answers its `gateViews` entry. */
  snapshots: Map<string, unknown>
  /**
   * `gh pr view --json state` answers by `owner/repo#n`, such as `{ state: "MERGED" }`. The head
   * read takes `headRefOid` and `committedDate` from the same entry: without them, its `gateViews`
   * head or one of zeros, committed in 9999, so a PR no test dates is never past a grace period.
   */
  prStates: Map<string, unknown>
  /**
   * The cross-reference events' sources by issue `owner/repo#n`, as the references query reads
   * them, such as `{ merged: true, number: 4, repository: { nameWithOwner: "spy4x/seed" } }`;
   * none when missing, and a ref in `failing` makes the read fail.
   */
  references: Map<string, unknown[]>
  /**
   * The label-history nodes by issue `owner/repo#n`, as the label history query reads them, such
   * as `{ __typename: "UnlabeledEvent", createdAt: "…", label: { name: "manual" } }`; none when
   * missing, and a ref in `failing` makes the read fail.
   */
  history: Map<string, unknown[]>
  /**
   * What the owner-changes query reads of an issue, by `owner/repo#n`; no change when missing, and
   * a ref in `failing` makes the read fail.
   */
  changes: Map<string, {
    lastEditedAt?: string
    editor?: { login: string } | null
    comments?: unknown[]
    events?: unknown[]
  }>
  /**
   * The claim-activity nodes by issue `owner/repo#n`, as the claim activity query reads them, such
   * as `{ __typename: "IssueComment", createdAt: "…", body: "…", author: { login: "acme" } }`;
   * none when missing, and a ref in `failing` makes the read fail.
   */
  activity: Map<string, unknown[]>
  /**
   * The pull requests that close an issue, by issue `owner/repo#n`, as the claim activity query
   * reads them, such as `{ number: 5, state: "OPEN", createdAt: "2026-11-30T00:00:00Z", updatedAt:
   * "2026-12-01T00:00:00Z", author: { login: "acme" }, repository: { nameWithOwner: "acme/shop" }
   * }`; the answer leaves the field out when missing, and answers it `null` for `null`.
   */
  closedBy: Map<string, unknown[] | null>
  /**
   * Pull requests by `owner/repo#n`, each with the `closingIssuesReferences` `gh pr view` answers;
   * `gh issue view --json url` answers one with its pull request URL, as `gh` does.
   */
  closing: Map<string, unknown[]>
  /**
   * The default branch's commits by repository, newest first; a missing one fails. A commit's
   * checks come 100 at a time, the rest by its oid; an oid in `failing` fails that read.
   */
  mainCommits: Map<string, MainCommit[]>
  /** A main commit's parents by its oid; a missing one has the next commit of the list. */
  mainParents: Map<string, string[]>
  /**
   * The workflow event of a main check by its name, which makes it a check run of GitHub Actions;
   * `null` is a check run of another app, and a missing name a check without one.
   */
  mainEvents: Map<string, string | null>
  /**
   * The live tip of the default branch by repository; a missing one is the newest of
   * {@link mainCommits}, and `default-tip owner/repo` in `failing` fails the read.
   */
  branchHeads: Map<string, string>
  /**
   * The default branch's files by `owner/repo:path`, as `gh api .../contents/<path>` prints them
   * with {@link RAW_FILE}; a missing one fails with a 404, a repository in `failing` with a 502.
   * A file at a commit is keyed `owner/repo:path?ref=<id>`.
   */
  mainFiles: Map<string, string>
  /**
   * What `gh api repos/<repo>/compare/<base>...<head>` prints with `--jq .status` or `.ahead_by`,
   * by `owner/repo:base...head`, such as `behind`, `3` or the base and merge base shas on two
   * lines; a missing one fails with a 404, one whose
   * key is in `failing` with a 502. An unset compare of the two shas answers that the base has not
   * moved past the merge base.
   */
  compares: Map<string, string>
  /**
   * What `gh api repos/<repo>/git/ref/heads/<branch> --jq .object.sha` prints, keyed by
   * `owner/repo:branch`; missing fails with 404, key or repo in `failing` fails with 502.
   */
  branchRefs: Map<string, string>
  /**
   * What `gh api repos/<repo>/compare/<base>...<head>?per_page=...&page=...` returns, keyed by
   * `owner/repo:base...head`; missing fails with 404, key or repo in `failing` fails with 502.
   */
  compareCommits: Map<string, { totalCommits: number; commits: { sha: string; message: string }[] }>
  /**
   * What `gh api repos/<repo>/git/trees/<sha>?recursive=1` prints with `--jq` (the `truncated`
   * flag, then paths, one a line), by `owner/repo:sha`; a missing one fails with a 404, one whose
   * key or repository is in `failing` with a 502.
   */
  trees: Map<string, string>
  /**
   * What `gh issue list --search` finds by repository, as `STEP_HIT_FIELDS` asks for it; a
   * repository not here makes the search fail.
   */
  stepHits: Map<string, unknown[]>
  /**
   * What `gh issue list --limit` without `--search` answers by repository, with the same fields; a
   * repository not here lists nothing, and `list <repo>` in `refused` makes it fail.
   */
  recent: Map<string, unknown[]>
  /**
   * The writes GitHub refuses, as `title`, `edit`, `merge`, `comment`, `label`, `link` or `close`,
   * then a space and `owner/repo#n`. A GitHub Actions re-run uses `rerun owner/repo#<run id>`.
   * A close that goes through sets the issue's view to `CLOSED`. A refused merge prints what
   * `gh` prints for a PR GitHub will not merge.
   */
  refused: Set<string>
  /** What `gh pr merge` prints on failure, by `owner/repo#n`, such as a sign-in or network fault. */
  mergeErrors: Map<string, string>
  /**
   * `gh pr checks` buckets by `owner/repo#n`. A missing one fails with no output, as a number that
   * is an issue does; a pending bucket exits non-zero and still prints the JSON, as `gh` does.
   */
  checks: Map<string, string[]>
  /**
   * Labels a repository lacks: `gh issue create` with one fails, as `gh` does. A created issue
   * joins `issues` and `restIssues` as open, numbered after the highest number the fake knows.
   * `create <repo>` in `refused` makes every create there fail. `gh label create` removes its
   * label from here and fails for any other, as for an existing one; `label-create <repo>` in
   * `refused` makes it fail.
   */
  missingLabels: Set<string>
  /** When a ref of `views` that is a pull request was last updated; an issue has no entry. */
  pullUpdates: Map<string, string>
  /** When a closed blocker closed, by ref, as the blocker states query answers it. */
  closedAt: Map<string, string>
  /** Refs and repositories whose every command fails; `blocked_by <ref>` fails that list alone. */
  failing: Set<string>
  /** Raw output by the first four arguments after `gh`, such as `issue list -R x/y`. */
  raw: Map<string, string>
  /** Open PRs by repository. Missing repositories fail the duplicate check. */
  closingPulls: Map<string, ClosingPull[]>
  /**
   * The pull requests on a branch by `owner/repo:branch`, as `BRANCH_PR_FIELDS` asks for them;
   * none when missing, and a repository in `failing` makes the read fail.
   */
  branchPulls: Map<string, unknown[]>
  /**
   * The open pull requests into main by repository, as `TITLED_PR_FIELDS` asks for them; none when
   * missing, and a repository in `failing` makes the read fail.
   */
  titledPulls: Map<string, unknown[]>
  /**
   * The pull requests `gh pr create` opened, in order, numbered after the highest number of the
   * repository in `branchPulls` and here. `create-pull <repo>` in `refused` makes it fail there,
   * and a repository in `noPullUrl` gets an answer with no pull request address.
   */
  createdPulls: {
    repo: string
    base: string
    head: string
    title: string
    body: string
    number: number
  }[]
  /**
   * `gh pr view` answers for the merge of a release's bump PR by `owner/repo#n`; a missing one or
   * one in `failing` fails.
   */
  bumpViews: Map<string, unknown>
  /** `gh pr view --json files` answers by `owner/repo#n`; a missing one or one in `failing` fails. */
  pullFiles: Map<string, unknown>
  /**
   * The squash commit each bump PR merges into, by `owner/repo#n`: a merge that goes through sets
   * its view in `bumpViews` to `MERGED` with this commit.
   */
  squashes: Map<string, string>
  /** Repositories where `gh pr create` succeeds but prints no pull request address. */
  noPullUrl: Set<string>
  /**
   * Webhooks by repository, each with its deliveries newest first; none when missing. `refused`
   * holds `redeliver <delivery id>` for a redelivery GitHub refuses.
   */
  hooks: Map<string, FakeHook[]>
  /** The delivery ids a redelivery was sent for, in order. */
  redelivered: string[]
  /**
   * Pull request bodies by `owner/repo#n`, empty when missing; a body edit sets it. A ref in
   * `failing` fails the read, and `trigger <ref>` in `refused` makes the edit fail.
   */
  pullBodies: Map<string, string>
  /**
   * What `gh api repos/<repo>/pulls/<n> --jq .mergeable` prints by `owner/repo#n`: `null` when
   * missing, as GitHub answers while it works mergeability out. A ref, or `mergeable <ref>`, in
   * `failing` fails the read.
   */
  restMergeable: Map<string, boolean | null>
  /** The pull requests whose body an edit changed, in order. */
  triggered: string[]
  /**
   * The commit statuses posted, in order. A post also sets that context's state and link in the
   * rollup of every merge view whose head is that commit, as GitHub does. `status <repo>` in
   * `refused` makes every post there fail.
   */
  statuses: (CommitStatus & { repo: string; sha: string })[]
  /** The view of `issue` in `repo`, open, with an empty body and no comments. */
  view(issue: Issue, repo?: string): View
}

const done = (stdout: string): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })
const failed = (stderr: string): RunCommandResult => ({
  success: false,
  code: 1,
  stdout: ``,
  stderr,
})

/**
 * One page of a commit's checks from `offset` on, 100 at a time as GitHub's; its cursor is the
 * next offset.
 */
const contextPage = <T>(contexts: readonly T[], offset: number) => ({
  nodes: contexts.slice(offset, offset + 100),
  pageInfo: { hasNextPage: contexts.length > offset + 100, endCursor: `${offset + 100}` },
})

/** A `prStates` entry as the head read answers it (`FakeGh.prStates`); none stays none. */
function headNode(entry: unknown, gate: GateView | undefined) {
  const pr = entry as { state: unknown; headRefOid?: string; committedDate?: string } | undefined
  const committedDate = pr?.committedDate ?? `9999-01-01T00:00:00Z`
  return pr && {
    state: pr.state,
    headRefOid: pr.headRefOid ?? gate?.headRefOid ?? `0`.repeat(40),
    headCommit: { nodes: [{ commit: { committedDate } }] },
  }
}

/** A fake `gh` with nothing in it. */
export function fakeGh(): FakeGh {
  const fake: FakeGh = {
    calls: [],
    issues: new Map(),
    milestones: new Map(),
    views: new Map(),
    blockedBy: new Map(),
    restIssues: new Map(),
    parents: new Map(),
    pulls: new Map(),
    labeled: new Map(),
    waitingIssues: new Map(),
    waitingPulls: new Map(),
    search: [],
    renames: new Map(),
    defaultBranches: new Map(),
    allowMergeCommit: new Map(),
    deletedBranches: [],
    baseChanges: new Map(),
    gateViews: new Map(),
    mergeViews: new Map(),
    snapshots: new Map(),
    prStates: new Map(),
    references: new Map(),
    history: new Map(),
    changes: new Map(),
    activity: new Map(),
    closedBy: new Map(),
    closing: new Map(),
    mainCommits: new Map(),
    mainParents: new Map(),
    mainEvents: new Map(),
    branchHeads: new Map(),
    mainFiles: new Map(),
    compares: new Map(),
    branchRefs: new Map(),
    compareCommits: new Map(),
    trees: new Map(),
    stepHits: new Map(),
    recent: new Map(),
    refused: new Set(),
    mergeErrors: new Map(),
    checks: new Map(),
    missingLabels: new Set(),
    pullUpdates: new Map(),
    closedAt: new Map(),
    failing: new Set(),
    raw: new Map(),
    closingPulls: new Map(),
    branchPulls: new Map(),
    titledPulls: new Map(),
    createdPulls: [],
    bumpViews: new Map(),
    pullFiles: new Map(),
    squashes: new Map(),
    noPullUrl: new Set(),
    hooks: new Map(),
    redelivered: [],
    pullBodies: new Map(),
    restMergeable: new Map(),
    triggered: [],
    statuses: [],
    view: (issue, repo = `spy4x/seed`) => ({
      ...issue,
      state: `OPEN`,
      body: ``,
      comments: [],
      url: `https://github.com/${repo}/issues/${issue.number}`,
    }),
    exec(argv) {
      fake.calls.push(argv)
      if (argv[0] !== `gh`) return Promise.resolve(failed(`${argv[0]}: not found`))
      const raw = fake.raw.get(argv.slice(1, 5).join(` `))
      if (raw !== undefined) return Promise.resolve(done(raw))
      return Promise.resolve(answer(fake, argv.slice(1)))
    },
  }
  return fake
}

/**
 * The answer to a webhook call `redeliverPull` sends, or `null` for any other call. The hook list
 * applies {@link woodpeckerHooksJq} of the installation's Woodpecker and a delivery read one of the
 * `DELIVERY_*_JQ` filters, as `gh` would;
 * any other filter fails. A repository in `failing` fails every hook call.
 */
function hookAnswer(fake: FakeGh, args: string[]): RunCommandResult | null {
  const post = args[1] === `--method` && args[2] === `POST`
  const path = post ? args[3] : args[1]
  const match = /^repos\/([^/]+\/[^/]+)\/hooks(?:\/(\d+)\/deliveries(?:\/(\d+)(\/attempts)?)?)?/
    .exec(path ?? ``)
  if (args[0] !== `api` || !match) return null
  const [, repo, hookId, deliveryId, attempts] = match
  if (fake.failing.has(repo)) return failed(`HTTP 502`)
  const hooks = fake.hooks.get(repo) ?? []
  if (!hookId) {
    const origin = install().woodpeckerUrl
    if (!origin || args[2] !== `--jq` || args[3] !== woodpeckerHooksJq(origin)) {
      return failed(`unknown filter`)
    }
    const ids = hooks.filter((hook) => hook.url.startsWith(`${origin}/`))
      .map((hook) => `${hook.id}\n`)
    return done(ids.join(``))
  }
  const hook = hooks.find((hook) => String(hook.id) === hookId)
  if (!hook) return failed(`HTTP 404: Not Found`)
  if (!deliveryId) {
    const only = path.includes(`status=failure`)
    const kept = hook.deliveries.filter((d) => !only || d.status_code < 200 || d.status_code > 299)
    const list = kept.map(({ id, event, action, status_code }) => ({
      id,
      event,
      action,
      status_code,
    }))
    // GitHub prints the ids as bare numbers past 2^53.
    return done(JSON.stringify(list).replace(/"id":"(\d+)"/g, `"id":$1`))
  }
  const delivery = hook.deliveries.find((d) => d.id === deliveryId)
  if (!delivery) return failed(`HTTP 404: Not Found`)
  if (attempts) {
    if (!post || fake.refused.has(`redeliver ${deliveryId}`)) return failed(`HTTP 422`)
    fake.redelivered.push(deliveryId)
    return done(`{}`)
  }
  if (args[2] !== `--jq`) return failed(`unknown filter`)
  if (args[3] === DELIVERY_MAIN_JQ) return done(`${delivery.branch === `main`} ${delivery.sha}\n`)
  if (args[3] === DELIVERY_TAG_JQ) {
    const ref = delivery.tag ? `refs/tags/${delivery.tag}` : `refs/heads/${delivery.branch}`
    return done(`${ref} ${delivery.sha}\n`)
  }
  if (args[3] !== DELIVERY_PULL_JQ) return failed(`unknown filter`)
  return done(`${delivery.number} ${delivery.sha}\n`)
}

/** One alias of the blocker states query: its index, owner, name and number. */
const BLOCKER_ALIAS =
  /b(\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ issueOrPullRequest\(number: (\d+)\)/g

/**
 * The blocker states query answered from `views`, with the `updatedAt` of a ref in `pullUpdates`
 * (a pull request) and the labels of any other (an issue), as GitHub does, ignoring letter case: a
 * ref with no view is a `null` node and makes `gh` exit non-zero, with the others still printed. A
 * ref in `failing` fails it all.
 */
function blockerAnswer(fake: FakeGh, aliases: RegExpMatchArray[]): RunCommandResult {
  const data: Record<string, unknown> = {}
  let missing = false
  for (const [, index, owner, name, n] of aliases) {
    const ref = `${owner}/${name}#${n}`
    if (fake.failing.has(ref)) return failed(`HTTP 502`)
    // GitHub ignores letter case in a repository's name.
    const view = [...fake.views].find(([key]) => key.toLowerCase() === ref.toLowerCase())?.[1]
    if (!view) missing = true
    const updatedAt = fake.pullUpdates.get(ref)
    // Only an issue answers its labels: the query asks them `... on Issue`.
    const labels = updatedAt ? undefined : { nodes: view?.labels.map(({ name }) => ({ name })) }
    data[`b${index}`] = {
      issueOrPullRequest: view
        ? {
          state: view.state,
          title: view.title,
          closedAt: fake.closedAt.get(ref) ?? null,
          updatedAt,
          labels,
        }
        : null,
    }
  }
  const stdout = JSON.stringify({ data })
  return missing
    ? { success: false, code: 1, stdout, stderr: `gh: Could not resolve` }
    : done(stdout)
}

/**
 * The answer to a body read or edit `triggerPipeline` sends, or to the REST mergeable read of
 * `mergeView`, or `null` for any other call.
 */
function pullBodyAnswer(fake: FakeGh, args: string[]): RunCommandResult | null {
  const edit = args[1] === `--method` && args[2] === `PATCH`
  const path = /^repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec((edit ? args[3] : args[1]) ?? ``)
  if (args[0] !== `api` || !path) return null
  const ref = `${path[1]}#${path[2]}`
  if (!edit) {
    const mergeable = args[3] === `.mergeable`
    if (args[2] !== `--jq` || (args[3] !== PULL_BODY_JQ && !mergeable)) {
      return failed(`unknown filter`)
    }
    if (fake.failing.has(ref)) return failed(`HTTP 502`)
    if (mergeable && fake.failing.has(`mergeable ${ref}`)) return failed(`HTTP 502`)
    if (mergeable) return done(`${fake.restMergeable.get(ref) ?? null}\n`)
    return done(`${fake.pullBodies.get(ref) ?? ``}\n`)
  }
  if (args[4] !== `-f` || !args[5]?.startsWith(`body=`)) return failed(`HTTP 422`)
  if (fake.refused.has(`trigger ${ref}`)) return failed(`HTTP 422: Validation Failed`)
  fake.pullBodies.set(ref, args[5].slice(`body=`.length))
  fake.triggered.push(ref)
  return done(`{}`)
}

/** The answer to a commit status post `postStatus` sends, or `null` for any other call. */
function statusAnswer(fake: FakeGh, args: string[]): RunCommandResult | null {
  const path = /^repos\/([^/]+\/[^/]+)\/statuses\/([0-9a-f]{40})$/.exec(args[1] ?? ``)
  if (args[0] !== `api` || !path || args[2] !== `--method` || args[3] !== `POST`) return null
  const [, repo, sha] = path
  if (fake.refused.has(`status ${repo}`)) return failed(`HTTP 422: Validation Failed`)
  const field = (name: string) =>
    args.find((arg, i) => args[i - 1] === `-f` && arg.startsWith(`${name}=`))
      ?.slice(name.length + 1) ?? ``
  const state = field(`state`) as CommitStatus[`state`]
  const [context, targetUrl] = [field(`context`), field(`target_url`)]
  fake.statuses.push({ repo, sha, state, context, targetUrl, description: field(`description`) })
  for (const [ref, view] of fake.mergeViews) {
    const read = view as { headRefOid?: string; statusCheckRollup?: { context?: string }[] }
    if (!ref.startsWith(`${repo}#`) || read.headRefOid !== sha) continue
    const rollup = (read.statusCheckRollup ?? []).map((check) =>
      check.context === context ? { ...check, state: state.toUpperCase(), targetUrl } : check
    )
    fake.mergeViews.set(ref, { ...read, statusCheckRollup: rollup })
  }
  return done(JSON.stringify({ state, context }))
}

/** GitHub's REST issue list of `repo`: the rows of `waitingIssues` and of `issues`, once each. */
function issueRows(fake: FakeGh, repo: string): RunCommandResult {
  const [waiting, issues] = [fake.waitingIssues.get(repo), fake.issues.get(repo)]
  if (!(waiting ?? issues) || fake.failing.has(repo)) return failed(`could not list ${repo}`)
  type Row = Partial<Omit<WaitingIssue, `author` | `milestone`>> & {
    author?: { login: string } | null
    milestone?: { title: string } | null
  }
  const rows = new Map<unknown, Row>()
  for (const row of [...waiting ?? [], ...issues ?? []] as Row[]) {
    rows.set(row.number, { ...row, ...rows.get(row.number) })
  }
  return done(JSON.stringify(
    [...rows.values()].map(({ url, author, createdAt, updatedAt, ...row }) => ({
      ...row,
      html_url: url ?? `https://github.com/${repo}/issues/${row.number}`,
      user: author &&
        (author.login.startsWith(`app/`)
          ? { login: `${author.login.slice(4)}[bot]`, type: `Bot` }
          : { login: author.login, type: `User` }),
      milestone: row.milestone ?? null,
      created_at: createdAt,
      updated_at: updatedAt,
    })),
  ))
}

/** The repository whose open issues `argv`, a whole `gh` command, lists; else `undefined`. */
export const issueListRepo = (argv: readonly string[]): string | undefined =>
  argv.length === 4 && argv[0] === `gh` && argv[1] === `api` && argv[3] === `--paginate`
    ? /^repos\/([^/]+\/[^/]+)\/issues\?state=open&per_page=100$/.exec(argv[2])?.[1]
    : undefined

function answer(fake: FakeGh, args: string[]): RunCommandResult {
  const json = (value: unknown) => done(JSON.stringify(value))
  const listed = issueListRepo([`gh`, ...args])
  if (listed) return issueRows(fake, listed)
  if (args[0] === `pr` && args[1] === `list` && args.includes(WAITING_PR_FIELDS)) {
    const repo = args[3]
    return fake.failing.has(repo) ? failed(`HTTP 502`) : json(
      (fake.waitingPulls.get(repo) ?? []).slice(0, Number(args[args.indexOf(`--limit`) + 1])),
    )
  }
  if (args[0] === `pr` && args[1] === `view` && args.includes(WAITING_PR_FIELDS)) {
    const pull = fake.waitingPulls.get(args[4])?.find((pr) =>
      (pr as { number: number }).number === Number(args[2])
    )
    return pull ? json(pull) : failed(`HTTP 502`)
  }
  if (args[0] === `pr` && args[1] === `list` && args.includes(BRANCH_PR_FIELDS)) {
    const [repo, branch] = [args[3], args[5]]
    return fake.failing.has(repo) ? failed(`HTTP 502`) : json(
      fake.branchPulls.get(`${repo}:${branch}`) ?? [],
    )
  }
  if (
    args[0] === `pr` && args[1] === `list` &&
    (args.includes(TITLED_PR_FIELDS) || args.includes(TRAIN_PR_FIELDS))
  ) {
    const repo = args[3]
    return fake.failing.has(repo) ? failed(`HTTP 502`) : json(fake.titledPulls.get(repo) ?? [])
  }
  if (args[0] === `pr` && args[1] === `create`) {
    const repo = args[3]
    if (fake.refused.has(`create-pull ${repo}`) || fake.failing.has(repo)) {
      return failed(`GitHub refused the pull request`)
    }
    const after = (flag: string) => args[args.indexOf(flag) + 1]
    const numbers = [
      ...[...fake.branchPulls].filter(([key]) => key.startsWith(`${repo}:`))
        .flatMap(([, pulls]) => pulls.map((pull) => Number((pull as { number: number }).number))),
      ...fake.createdPulls.filter((pull) => pull.repo === repo).map((pull) => pull.number),
    ]
    const number = Math.max(0, ...numbers) + 1
    const [base, head, title, body] = [`--base`, `--head`, `--title`, `--body`].map(after)
    fake.createdPulls.push({ repo, base, head, title, body, number })
    return done(fake.noPullUrl.has(repo) ? `` : `https://github.com/${repo}/pull/${number}\n`)
  }
  if (args[0] === `issue` && args[1] === `comment`) {
    const ref = `${args[4]}#${args[2]}`
    if (fake.refused.has(`comment ${ref}`) || fake.failing.has(ref)) {
      return failed(`GitHub refused the comment`)
    }
    const view = fake.views.get(ref)
    const body = args[args.indexOf(`--body`) + 1]
    if (view) {
      const author = { login: install().owner }
      fake.views.set(ref, { ...view, comments: [...view.comments, { author, body }] })
    }
    return done(``)
  }
  if (args[0] === `search` && args[1] === `prs`) {
    const limit = Number(args[args.indexOf(`--limit`) + 1])
    return fake.search ? json(fake.search.slice(0, limit)) : failed(`HTTP 502`)
  }
  if (args[0] === `pr` && args[1] === `view` && args.includes(GATE_PR_FIELDS)) {
    const ref = `${args[4]}#${args[2]}`
    const view = fake.gateViews.get(ref)
    return view && !fake.failing.has(ref) ? json(view) : failed(`Could not resolve to a PR`)
  }
  if (args[0] === `pr` && args[1] === `view` && args.includes(MERGE_PR_FIELDS)) {
    const ref = `${args[4]}#${args[2]}`
    const view = fake.mergeViews.get(ref)
    return view && !fake.failing.has(ref) ? json(view) : failed(`Could not resolve to a PR`)
  }
  if (args[0] === `pr` && args[1] === `view` && args.includes(BUMP_PR_FIELDS)) {
    const ref = `${args[4]}#${args[2]}`
    const view = fake.bumpViews.get(ref)
    return view && !fake.failing.has(ref) ? json(view) : failed(`Could not resolve to a PR`)
  }
  if (args[0] === `pr` && args[1] === `view` && args.at(-1) === `files`) {
    const ref = `${args[4]}#${args[2]}`
    const files = fake.pullFiles.get(ref)
    return files && !fake.failing.has(ref) ? json(files) : failed(`Could not resolve to a PR`)
  }
  if (args[0] === `pr` && args[1] === `view` && args.at(-1) === `state`) {
    const ref = `${args[4]}#${args[2]}`
    const view = fake.prStates.get(ref)
    return view && !fake.failing.has(ref) ? json(view) : failed(`Could not resolve to a PR`)
  }
  if (args[0] === `pr` && args[1] === `view` && args.at(-1) === `closingIssuesReferences`) {
    const ref = `${args[4]}#${args[2]}`
    const closing = fake.closing.get(ref)
    if (!closing || fake.failing.has(ref)) return failed(`Could not resolve to a PullRequest`)
    return json({ closingIssuesReferences: closing })
  }
  if (args[0] === `run` && args[1] === `rerun`) {
    const ref = `${args[4]}#${args[2]}`
    return fake.refused.has(`rerun ${ref}`)
      ? failed(`HTTP 403: run ${args[2]} cannot be rerun`)
      : done(``)
  }
  if (args[0] === `pr` && [`edit`, `merge`, `comment`, `close`].includes(args[1])) {
    const ref = `${args[4]}#${args[2]}`
    const error = args[1] === `merge` ? fake.mergeErrors.get(ref) : undefined
    if (error) return failed(error)
    if (!fake.refused.has(`${args[1]} ${ref}`)) {
      const squash = args[1] === `merge` ? fake.squashes.get(ref) : undefined
      const view = fake.bumpViews.get(ref)
      if (squash && view) {
        fake.bumpViews.set(ref, { ...view, state: `MERGED`, mergeCommit: { oid: squash } })
      }
      return done(``)
    }
    return failed(
      args[1] === `merge`
        ? `X Pull request ${ref} is not mergeable: the merge commit cannot be cleanly created.`
        : `GitHub refused the ${args[1]}`,
    )
  }
  if (args[0] === `issue` && args[1] === `list` && args.includes(TITLED_FIELDS)) {
    const repo = args[3]
    const list = fake.issues.get(repo)
    if (!list || fake.failing.has(repo)) return failed(`could not search ${repo}`)
    return json(list.map(({ number, title, author }) => ({ number, title, author })))
  }
  if (args[0] === `label` && args[1] === `create`) {
    const repo = args[4]
    if (fake.refused.has(`label-create ${repo}`) || fake.failing.has(repo)) {
      return failed(`GitHub refused the label create`)
    }
    if (!fake.missingLabels.delete(args[2])) return failed(`label '${args[2]}' already exists`)
    return done(``)
  }
  if (args[0] === `issue` && args[1] === `create`) {
    const repo = args[3]
    if (fake.refused.has(`create ${repo}`) || fake.failing.has(repo)) {
      return failed(`GitHub refused the create`)
    }
    const labels = args.flatMap((arg, i) => args[i - 1] === `--label` ? [arg] : [])
    const missing = labels.find((label) => fake.missingLabels.has(label))
    if (missing) return failed(`could not add label: '${missing}' not found`)
    const known = [
      ...fake.issues.get(repo) ?? [],
      ...[...fake.restIssues.keys()].filter((ref) => ref.startsWith(`${repo}#`))
        .map((ref) => ({ number: Number(ref.slice(repo.length + 1)) })),
    ]
    const number = Math.max(0, ...known.map((issue) => issue.number)) + 1
    const title = args[args.indexOf(`--title`) + 1]
    const created: Issue = {
      number,
      title,
      labels: labels.map((name) => ({ name })),
      author: { login: `acme` },
      milestone: null,
      createdAt: `2026-11-20T00:00:00Z`,
      updatedAt: `2026-11-20T00:00:00Z`,
    }
    fake.issues.set(repo, [...fake.issues.get(repo) ?? [], created])
    const repository_url = `https://api.github.com/repos/${repo}`
    fake.restIssues.set(`${repo}#${number}`, { number, state: `open`, repository_url, title })
    return done(`https://github.com/${repo}/issues/${number}\n`)
  }
  if (args[0] === `issue` && args[1] === `list` && args.includes(`--search`)) {
    const repo = args[3]
    const hits = fake.stepHits.get(repo)
    return hits && !fake.failing.has(repo) ? json(hits) : failed(`could not search ${repo}`)
  }
  if (args[0] === `issue` && args[1] === `list` && args.at(-1) === `number,body,author`) {
    const repo = args[3]
    return fake.refused.has(`list ${repo}`)
      ? failed(`could not list ${repo}`)
      : json(fake.recent.get(repo) ?? [])
  }
  if (args[0] === `issue` && args[1] === `close`) {
    const ref = `${args[4]}#${args[2]}`
    if (fake.refused.has(`close ${ref}`) || fake.failing.has(ref)) {
      return failed(`GitHub refused the close`)
    }
    const view = fake.views.get(ref)
    if (view) fake.views.set(ref, { ...view, state: `CLOSED` })
    const rest = fake.restIssues.get(ref)
    if (rest) fake.restIssues.set(ref, { ...rest, state: `closed` })
    return done(``)
  }
  if (args[0] === `issue` && args[1] === `edit` && args[5] === `--title`) {
    const [n, repo, title] = [args[2], args[4], args[6]]
    const ref = `${repo}#${n}`
    if (fake.refused.has(`title ${ref}`) || fake.failing.has(ref)) {
      return failed(`GitHub refused the title`)
    }
    const retitled = <T extends Issue>(issue: T): T =>
      issue.number === Number(n) ? { ...issue, title } : issue
    const view = fake.views.get(ref)
    if (view) fake.views.set(ref, retitled(view))
    const list = fake.issues.get(repo)
    if (list) fake.issues.set(repo, list.map(retitled))
    const rest = fake.restIssues.get(ref)
    if (rest) fake.restIssues.set(ref, { ...rest, title })
    return done(``)
  }
  if (args[0] === `issue` && args[1] === `edit`) {
    const [n, repo, flag, label] = [args[2], args[4], args[5], args[6]]
    const ref = `${repo}#${n}`
    const adding = flag === `--add-label`
    if (fake.refused.has(`label ${ref}`) || fake.failing.has(ref)) {
      return failed(
        adding ? `GitHub refused the label addition` : `GitHub refused the label removal`,
      )
    }
    const updated = <T extends Issue>(issue: T): T => {
      if (issue.number !== Number(n)) return issue
      if (adding) {
        return issue.labels.some(({ name }) => name === label)
          ? issue
          : { ...issue, labels: [...issue.labels, { name: label }] }
      }
      return { ...issue, labels: issue.labels.filter(({ name }) => name !== label) }
    }
    const view = fake.views.get(ref)
    if (view) fake.views.set(ref, updated(view))
    const list = fake.issues.get(repo)
    if (list) fake.issues.set(repo, list.map(updated))
    return done(``)
  }
  const blockers = args[0] === `api` && args[1] === `graphql` &&
    [...(args[3] ?? ``).matchAll(BLOCKER_ALIAS)]
  if (blockers && blockers.length > 0) return blockerAnswer(fake, blockers)
  if (args[0] === `api` && args[1] === `graphql`) {
    const page = [
      ...args[3].matchAll(
        /(r\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ pullRequest\(number: (\d+)\)/g,
      ),
    ]
    if (page.length) {
      const data: Record<string, unknown> = {}
      const errors = []
      const actor = (author: GateView[`author`]) => author && { __typename: `User`, ...author }
      for (const [, alias, owner, repo, n] of page) {
        const ref = `${owner}/${repo}#${n}`
        const gate = fake.gateViews.get(ref) as GateView | undefined
        const pull = args[3].includes(`headCommit:`)
          ? headNode(fake.prStates.get(ref), gate)
          : args[3].includes(`committedDate`) && fake.snapshots.has(ref)
          ? fake.snapshots.get(ref)
          : args[3].includes(`headRefOid`)
          ? gate && {
            ...gate,
            author: actor(gate.author),
            comments: {
              nodes: (gate.comments ?? []).slice(-100).map((c) => ({
                ...c,
                author: actor(c.author),
              })),
              pageInfo: { hasPreviousPage: (gate.comments?.length ?? 0) > 100 },
            },
            closingIssuesReferences: {
              nodes: (gate.closingIssuesReferences ?? []).slice(0, 100),
              pageInfo: { hasNextPage: (gate.closingIssuesReferences?.length ?? 0) > 100 },
            },
          }
          : fake.prStates.get(ref)
        if (!pull || fake.failing.has(ref) || fake.failing.has(`graphql ${ref}`)) {
          errors.push({ path: [alias, `pullRequest`] })
        }
        data[alias] = { pullRequest: pull ?? null }
      }
      return { ...json({ data, errors }), success: errors.length === 0 }
    }
    const defaultRef = (repo: string) => ({
      name: fake.defaultBranches.get(repo) ?? `main`,
      target: { oid: fake.branchHeads.get(repo) ?? fake.mainCommits.get(repo)?.[0]?.oid },
    })
    const tips = [
      ...args[3].matchAll(
        /(r\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ defaultBranchRef/g,
      ),
    ]
    if (tips.length) {
      const lost = (repo: string) => fake.failing.has(`default-tip ${repo}`)
      const data = Object.fromEntries(tips.map(([, alias, owner, repo]) => {
        const ref = `${owner}/${repo}`
        return [alias, lost(ref) ? null : { defaultBranchRef: defaultRef(ref) }]
      }))
      const errors = tips.filter(([, , owner, repo]) => lost(`${owner}/${repo}`))
        .map(([, alias]) => ({ path: [alias] }))
      return { ...json({ data, errors }), success: errors.length === 0 }
    }
    const owner = args.find((arg) => arg.startsWith(`owner=`))?.slice(`owner=`.length)
    const name = args.find((arg) => arg.startsWith(`name=`))?.slice(`name=`.length)
    if (args[3]?.includes(`query ClosingPulls`)) {
      const repo = `${owner}/${name}`
      const list = fake.closingPulls.get(repo)
      if (!list || fake.failing.has(repo)) return failed(`HTTP 502`)
      const start = Number(args.find((arg) => arg.startsWith(`after=`))?.slice(6) ?? 0)
      const end = start + 100
      const nodes = list.slice(start, end).map((
        { number, author, closingIssuesReferences: refs },
      ) => ({
        number,
        author: author && { __typename: `User`, ...author },
        closingIssuesReferences: {
          nodes: refs.slice(0, 100),
          totalCount: refs.length,
          pageInfo: { hasNextPage: refs.length > 100 },
        },
      }))
      const pageInfo = { hasNextPage: end < list.length, endCursor: String(end) }
      const pullRequests = { nodes, pageInfo, totalCount: list.length }
      return json({ data: { repository: { pullRequests } } })
    }
    if (args[3]?.includes(`BASE_REF_CHANGED_EVENT`)) {
      const repo = `${owner}/${name}`
      const ref = `${repo}#${args.find((arg) => arg.startsWith(`number=`))?.slice(7)}`
      if (fake.failing.has(`pull-base ${ref}`)) return failed(`HTTP 502`)
      const at = fake.baseChanges.get(ref)
      const nodes = at ? [{ __typename: `BaseRefChangedEvent`, createdAt: at }] : []
      const defaultBranchRef = { name: fake.defaultBranches.get(repo) ?? `main` }
      const pullRequest = { timelineItems: { nodes } }
      return json({ data: { repository: { defaultBranchRef, pullRequest } } })
    }
    if (args[3]?.includes(`timelineItems`)) {
      const number = args.find((arg) => arg.startsWith(`number=`))?.slice(`number=`.length)
      const ref = `${owner}/${name}#${number}`
      if (fake.failing.has(ref)) return failed(`HTTP 502`)
      // Before the label history: this query names `UNLABELED_EVENT` too.
      if (args[3].includes(`BLOCKED_BY_REMOVED_EVENT`)) {
        const found = fake.changes.get(ref)
        const issue = {
          lastEditedAt: found?.lastEditedAt ?? null,
          editor: found?.editor ?? null,
          comments: { nodes: found?.comments ?? [] },
          events: { nodes: found?.events ?? [] },
        }
        return json({ data: { repository: { issue } } })
      }
      const nodes = args[3].includes(`UNLABELED_EVENT`)
        ? fake.history.get(ref) ?? []
        : args[3].includes(`ISSUE_COMMENT`)
        ? fake.activity.get(ref) ?? []
        : (fake.references.get(ref) ?? []).map((source) => ({ source }))
      const closing = fake.closedBy.get(ref)
      const closedBy = args[3].includes(`closedByPullRequestsReferences`) && closing !== undefined
        ? { closedByPullRequestsReferences: closing && { nodes: closing } }
        : {}
      return json({ data: { repository: { issue: { timelineItems: { nodes }, ...closedBy } } } })
    }
    if (args[3]?.includes(`defaultBranchRef { name`)) {
      const repo = `${owner}/${name}`
      if (fake.failing.has(`default-tip ${repo}`)) return failed(`HTTP 502: Bad Gateway`)
      return json({ data: { repository: { defaultBranchRef: defaultRef(repo) } } })
    }
    const commits = fake.mainCommits.get(`${owner}/${name}`)
    if (!commits) return failed(`HTTP 502`)
    const checkPage = (contexts: MainCommit[`contexts`], offset: number) =>
      contextPage(
        contexts.map((check) => {
          const event = fake.mainEvents.get(check.context)
          if (event === undefined) return check
          return { ...check, checkSuite: { workflowRun: event === null ? null : { event } } }
        }),
        offset,
      )
    if (args[3]?.includes(`object(oid:`)) {
      const oid = args.find((arg) => arg.startsWith(`oid=`))?.slice(`oid=`.length) ?? ``
      const after = Number(args.find((arg) => arg.startsWith(`after=`))?.slice(`after=`.length))
      const found = commits.find((commit) => commit.oid === oid)
      if (!found || fake.failing.has(oid)) return failed(`HTTP 502`)
      const statusCheckRollup = { contexts: checkPage(found.contexts, after) }
      return json({ data: { repository: { object: { statusCheckRollup } } } })
    }
    const nodes = commits.map(({ oid, committedAt, state, contexts }, i) => ({
      oid,
      ...(committedAt ? { committedDate: committedAt } : {}),
      parents: {
        nodes: (fake.mainParents.get(oid) ?? commits.slice(i + 1, i + 2).map((c) => c.oid))
          .map((parent) => ({ oid: parent })),
      },
      statusCheckRollup: state === null ? null : { state, contexts: checkPage(contexts, 0) },
    }))
    const target = { history: { nodes } }
    return json({ data: { repository: { defaultBranchRef: { target } } } })
  }
  if (args[0] === `pr` && args[1] === `checks`) {
    const ref = `${args[4]}#${args[2]}`
    const buckets = fake.checks.get(ref)
    if (!buckets || fake.failing.has(ref)) return failed(`GraphQL: Could not resolve to a PR`)
    const stdout = JSON.stringify(buckets.map((bucket) => ({ bucket })))
    return buckets.includes(`pending`)
      ? { success: false, code: 8, stdout, stderr: `` }
      : done(stdout)
  }
  if (args[0] === `issue` && args[1] === `list`) {
    const repo = args[3]
    const list = fake.issues.get(repo)
    if (!list || fake.failing.has(repo)) return failed(`could not list ${repo}`)
    const flag = (name: string) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
    const author = flag(`--author`)
    const mine = author
      ? list.filter(({ author: by }) => !by || by.login.toLowerCase() === author.toLowerCase())
      : list
    return json(mine.slice(0, Number(flag(`--limit`) ?? mine.length)))
  }
  if (args[0] === `issue` && args[1] === `view`) {
    const ref = `${args[4]}#${args[2]}`
    if (fake.closing.has(ref) && !fake.failing.has(ref) && args[6] === `url`) {
      return json({ url: `https://github.com/${args[4]}/pull/${args[2]}` })
    }
    const view = fake.views.get(ref)
    if (!view || fake.failing.has(ref)) return failed(`Could not resolve to an issue`)
    if (args[6] === `state`) return json({ state: view.state })
    return json(args[6] === `state,url` ? { state: view.state, url: view.url } : view)
  }
  if (args[0] === `pr` && args[1] === `list`) {
    const repo = args[3]
    return fake.failing.has(repo) ? failed(`HTTP 502`) : json(fake.pulls.get(repo) ?? [])
  }
  const hookCall = hookAnswer(fake, args)
  if (hookCall) return hookCall
  const statusCall = statusAnswer(fake, args)
  if (statusCall) return statusCall
  const bodyCall = pullBodyAnswer(fake, args)
  if (bodyCall) return bodyCall
  if (args[0] === `api` && args[1] === `--method` && args[2] === `DELETE`) {
    const del = /^repos\/([^/]+\/[^/]+)\/git\/refs\/heads\/(.+)$/.exec(args[3] ?? ``)
    if (del) {
      const branch = del[2].split(`/`).map(decodeURIComponent).join(`/`)
      const key = `${del[1]}:${branch}`
      if (fake.refused.has(`delete-branch ${key}`) || fake.failing.has(del[1])) {
        return failed(`HTTP 403: forbidden`)
      }
      fake.deletedBranches.push(key)
      return done(``)
    }
  }
  if (args[0] === `api` && args[1] === `--method` && args[2] === `POST`) {
    const link = /^repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/dependencies\/blocked_by$/.exec(args[3])
    const id = Number(args[5]?.slice(`issue_id=`.length))
    const blocker = [...fake.restIssues.values()].find((issue) => issue.id === id)
    if (!link || args[4] !== `-F` || !blocker) return failed(`HTTP 422: Validation Failed`)
    const ref = `${link[1]}#${link[2]}`
    if (fake.refused.has(`link ${ref}`)) return failed(`GitHub refused the link`)
    fake.blockedBy.set(ref, [...fake.blockedBy.get(ref) ?? [], blocker])
    return json(blocker)
  }
  const path = args[1] ?? ``
  const named = /^repos\/([^/]+\/[^/]+)$/.exec(path)
  if (named && args[2] === `--jq` && args[3] === REPO_NAME_JQ) {
    if (fake.failing.has(named[1])) return failed(`HTTP 502: Bad Gateway`)
    return done(`${fake.renames.get(named[1]) ?? named[1]}\n`)
  }
  if (named && args[2] === `--jq` && args[3] === `.default_branch`) {
    if (fake.failing.has(`default-branch ${named[1]}`)) return failed(`HTTP 502: Bad Gateway`)
    return done(`${fake.defaultBranches.get(named[1]) ?? `main`}\n`)
  }
  if (named && args[2] === `--jq` && args[3] === `.allow_merge_commit`) {
    if (fake.failing.has(named[1]) || fake.failing.has(`allow-merge-commit ${named[1]}`)) {
      return failed(`HTTP 502: Bad Gateway`)
    }
    return done(`${fake.allowMergeCommit.get(named[1]) ?? true}\n`)
  }
  if (named && args[2] === `--jq` && args[3] === REPO_IDENTITY_JQ) {
    if (fake.failing.has(named[1])) return failed(`HTTP 502: Bad Gateway`)
    const current = fake.renames.get(named[1]) ?? named[1]
    return done(`${fakeRepoId(current)} ${current}\n`)
  }
  const contents = /^repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(path)
  const listing = args[2] === `--jq` && args[3] === `.[].path`
  if (contents && (listing || (args[2] === `-H` && args[3] === RAW_FILE))) {
    if (fake.failing.has(contents[1])) return failed(`HTTP 502: Bad Gateway`)
    const file = fake.mainFiles.get(`${contents[1]}:${contents[2]}`)
    return file === undefined ? failed(`gh: Not Found (HTTP 404)`) : done(file)
  }
  const gitRef = /^repos\/([^/]+\/[^/]+)\/git\/ref\/heads\/(.+)$/.exec(path)
  if (gitRef && args[2] === `--jq` && args[3] === `.object.sha`) {
    const branch = gitRef[2].split(`/`).map(decodeURIComponent).join(`/`)
    const key = `${gitRef[1]}:${branch}`
    if (fake.failing.has(gitRef[1]) || fake.failing.has(key)) return failed(`HTTP 502: Bad Gateway`)
    const oid = fake.branchRefs.get(key)
    return oid === undefined ? failed(`gh: Not Found (HTTP 404)`) : done(`${oid}\n`)
  }
  const comparePaged = /^repos\/([^/]+\/[^/]+)\/compare\/([^?]+)\?(.+)$/.exec(path)
  if (comparePaged && args.length === 2) {
    const spec = comparePaged[2].split(`/`).map(decodeURIComponent).join(`/`)
    const key = `${comparePaged[1]}:${spec}`
    if (fake.failing.has(comparePaged[1]) || fake.failing.has(key)) {
      return failed(`HTTP 502: Bad Gateway`)
    }
    const entry = fake.compareCommits.get(key)
    if (!entry) return failed(`gh: Not Found (HTTP 404)`)
    const params = new URLSearchParams(comparePaged[3])
    const perPage = Number(params.get(`per_page`) ?? `100`)
    const page = Number(params.get(`page`) ?? `1`)
    const start = (page - 1) * perPage
    const slice = entry.commits.slice(start, start + perPage)
    return json({
      total_commits: entry.totalCommits,
      commits: slice.map((c) => ({ sha: c.sha, commit: { message: c.message } })),
    })
  }
  const compare = /^repos\/([^/]+\/[^/]+)\/compare\/(.+)$/.exec(path)
  const answers = [`.status`, `.ahead_by`, `.base_commit.sha, .merge_base_commit.sha`]
  // Neither side changed a file, unless a test answers this itself.
  if (compare && args[2] === `--jq` && args[3] === `.files`) return json([])
  if (compare && args[2] === `--jq` && answers.includes(args[3])) {
    const key = `${compare[1]}:${compare[2]}`
    if (fake.failing.has(key)) return failed(`HTTP 502: Bad Gateway`)
    const tip = fake.branchHeads.get(compare[1]) ?? fake.mainCommits.get(compare[1])?.[0]?.oid
    const unmoved = args[3].startsWith(`.base_commit`)
      ? `${tip ?? `0`.repeat(40)}\n`.repeat(2)
      : null
    const status = fake.compares.get(key)
    if (status !== undefined) return done(`${status}\n`)
    return unmoved === null ? failed(`gh: Not Found (HTTP 404)`) : done(unmoved)
  }
  const tree = /^repos\/([^/]+\/[^/]+)\/git\/trees\/([0-9a-f]{40})\?recursive=1$/.exec(path)
  if (tree && args[2] === `--jq`) {
    const key = `${tree[1]}:${tree[2]}`
    if (fake.failing.has(tree[1]) || fake.failing.has(key)) return failed(`HTTP 502: Bad Gateway`)
    const listed = fake.trees.get(key)
    return listed === undefined ? failed(`gh: Not Found (HTTP 404)`) : done(listed)
  }
  const rest = /^repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(path)
  if (rest) {
    const ref = `${rest[1]}#${rest[2]}`
    if (fake.failing.has(ref)) return failed(`HTTP 502: Bad Gateway`)
    const issue = fake.restIssues.get(ref)
    if (!issue) return failed(`HTTP 404: Not Found`)
    // `--jq` prints the filter's bare answer, as `gh` does.
    if (args[2] === `--jq` && args[3] === CLOSURE_JQ) {
      const labels = (issue.labels ?? []).map((l) => typeof l === `string` ? l : l.name)
      const closure = { state: issue.state, reason: issue.state_reason ?? null, labels }
      return done(`${JSON.stringify(closure)}\n`)
    }
    return args[2] === `--jq` && args[3] === `.state` ? done(`${issue.state}\n`) : json(issue)
  }
  const milestones = /^repos\/([^/]+\/[^/]+)\/milestones\?/.exec(path)
  if (milestones) {
    if (fake.failing.has(milestones[1])) return failed(`HTTP 502`)
    return json(fake.milestones.get(milestones[1]) ?? [])
  }
  const timeline = /^repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/timeline\?/.exec(path)
  if (timeline) {
    const ref = `${timeline[1]}#${timeline[2]}`
    if (fake.failing.has(ref)) return failed(`HTTP 502`)
    // `--paginate --jq` prints the filter's answer once per page, one line each.
    const pages = fake.labeled.get(ref) ?? [[]]
    return done(pages.map((page) => JSON.stringify(page)).join(`\n`) + `\n`)
  }
  const relation =
    /^repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/(dependencies\/blocked_by|parent|sub_issues)/
      .exec(path)
  if (relation) {
    const ref = `${relation[1]}#${relation[2]}`
    if (fake.failing.has(ref)) return failed(`HTTP 502`)
    const blockers = relation[3] === `dependencies/blocked_by`
    if (blockers && fake.failing.has(`blocked_by ${ref}`)) return failed(`HTTP 502`)
    if (relation[3] === `parent`) {
      const parent = fake.parents.get(ref)
      return parent ? json(parent) : failed(`HTTP 404: Not Found`)
    }
    return json(fake.blockedBy.get(ref) ?? [])
  }
  return failed(`fake gh does not know: ${args.join(` `)}`)
}
