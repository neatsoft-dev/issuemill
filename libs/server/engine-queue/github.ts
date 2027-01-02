/**
 * What the queue reads from GitHub, through the `gh` CLI behind an injected {@link Exec} port.
 * Every answer is checked with arktype before it is used: a reply that is no JSON or has the wrong
 * shape throws, naming the command. These methods write to GitHub, the same list as
 * `GITHUB_WRITES` (`read-only.ts`):
 * - {@link GitHub.closePull}: merge on green for a PR already landed through another PR.
 * - {@link GitHub.dropWip}, {@link GitHub.commentPull}, {@link GitHub.rerunFailed},
 *   {@link GitHub.redeliverPull}, {@link GitHub.triggerPipeline} and {@link GitHub.postStatus}:
 *   merge on green (`merge-green.ts`), and the first two also the nightly docs job on its own pull
 *   request (`engine-docs/nightly.ts`); the last four for a red GitHub Actions run, a
 *   gate-passed head with no checks (the middle two) and a Woodpecker status left pending after
 *   its workflow finished;
 * - {@link GitHub.redeliverTag}: a release tag whose push webhook was lost (`release-publish.ts`);
 * - {@link GitHub.mergePull}: merge on green and the merge of a release's bump PR
 *   (`release-tag.ts`);
 * - {@link GitHub.closeIssue}: a narrowed issue after a separate comment (`narrowed.ts`), or a
 *   close with a comment for work already landed (`merge-green.ts`) or a live red main that
 *   recovered (`live-red-main.ts`);
 * - {@link GitHub.createIssue}: the fix issue of a live red main, an owner's note filed as an
 *   issue (`owner-notes.ts`), an app's Seed sync (`seed-sync.ts`) and library upgrade
 *   (`library-upgrade.ts`), and the faults the nightly docs job noticed;
 * - {@link GitHub.renameIssue}: the commit count in the title of a Seed sync (`seed-sync.ts`) and
 *   the version in a library upgrade's (`library-upgrade.ts`);
 * - {@link GitHub.addLabel}: approving or undoing a weekly idea (`weekly-ideas.ts`);
 * - {@link GitHub.removeLabel}: the close-out after a merge (`close-out.ts`), an answered decision
 *   or Mark done (`answered.ts`), an answer posted on GitHub (`answer-comments.ts`), and approving
 *   or undoing a weekly idea (`weekly-ideas.ts`);
 * - {@link GitHub.commentIssue}: the close-out after a merge, an answer posted on GitHub, the
 *   publish step of a release (`release-publish.ts`), and more faults the nightly docs job noticed;
 * - {@link GitHub.linkBlockedBy}: a run through `engine:agent-run link` (`agent-run.ts`), settling
 *   a waiting run for its `waits_on` (`settle.ts`), and an applied plan (`apply-plan.ts`);
 * - {@link GitHub.createPull}: the bump of a recorded release (`release-bump.ts`), library
 *   upgrades (`library-upgrade.ts`), unlinking (`library-unlink.ts`), and the nightly docs job's
 *   pull request.
 *
 * @module
 */
import { type } from "arktype"
import { delay } from "@std/async"
import { isRepo } from "../../domain/engine/machine-names.ts"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { install, isOwnRef, issuemillRepo } from "@server/engine-settings/install.ts"
import { ORIGIN_LABEL_LOOKS } from "./issue-origin.ts"
import { ISSUE_REF, repoOf, underRepo } from "./refs.ts"
import { safeBranch } from "./scratch-tree.ts"
import { overlappingMigrations } from "./migration-overlap.ts"
import { DiagnosticError, GhError } from "./failure.ts"
import { pausedRest, PRIMARY_LIMIT, restAllowance } from "./github-rest.ts"
// `stale.ts` imports from here too; neither side uses the other's values before a call.
import { byOwner } from "./stale.ts"

/** Runs one command; the tick's only way to start a process. */
export type Exec = (argv: string[], options: { signal: AbortSignal }) => Promise<RunCommandResult>

/** What a failed `gh` call's stderr says of its cause; the first match wins. */
const GH_CAUSES: [RegExp, string][] = [
  [/rate limit|\bHTTP 429\b/i, `GitHub: rate limited`],
  [/\bHTTP 401\b|Bad credentials|gh auth login/i, `GitHub: not signed in`],
  [/\bHTTP 404\b|Could not resolve to a/i, `GitHub: not found or no access`],
  [/\bHTTP 403\b/i, `GitHub: access refused`],
  [/\bHTTP 5\d\d\b/i, `GitHub: server error`],
  [
    /error connecting|\b(dial|lookup|TLS|i\/o timeout|connection (reset|refused))\b/i,
    `GitHub: not reached`,
  ],
]

class GatewayError extends GhError {}

/**
 * The error of the failed call `command`: its message carries the start of what `gh` printed, its
 * category only a fixed cause for the journal, matched on all of it.
 */
function ghFailed(
  command: string,
  { stderr, signal }: Pick<RunCommandResult, `stderr` | `signal`>,
): GhError {
  const cause = signal
    ? `GitHub: timed out`
    : GH_CAUSES.find(([pattern]) => pattern.test(stderr))?.[1] ?? `GitHub: call failed`
  const message = `${command} failed: ${stderr.trim().slice(0, 300)}`
  if (cause === `GitHub: server error` && /\bHTTP 50[234]\b/i.test(stderr)) {
    return new GatewayError(message, cause)
  }
  return new GhError(message, cause)
}

/** How long one `gh` call may take before it is killed. */
export const GH_TIMEOUT_MS = 60_000

/** The `gh label create` flags of the labels the engine files issues with, as this repo has them. */
const LABEL_LOOKS: Record<string, readonly string[]> = {
  bug: [`--color`, `d73a4a`, `--description`, `Something isn't working`],
  "p1-critical": [`--color`, `B60205`, `--description`, `Urgent task or critical bug`],
  "p2-high": [`--color`, `D93F0B`, `--description`, `Needed for a project or consumer app`],
  "p3-medium": [`--color`, `FBCA04`, `--description`, `Default; no priority label means this`],
  enhancement: [`--color`, `a2eeef`, `--description`, `New feature or request`],
  "p1-tooling": [
    `--color`,
    `E99695`,
    `--description`,
    `Obstacle to building: fix or take right after p1-critical`,
  ],
  ...ORIGIN_LABEL_LOOKS,
}

/** The most issues {@link GitHub.allOpenIssueTexts} and {@link GitHub.ownIssueThreads} list. */
export const ALL_OPEN_MAX = 1000

/** The maximum concurrent GitHub reads in the queue. */
export const READ_POOL = 8

/** Read one bounded group at a time and apply results, including errors, in repository order. */
export async function* readRepos<T, R>(repos: readonly T[], read: (repo: T) => Promise<R>) {
  for (let i = 0; i < repos.length; i += READ_POOL) {
    const page = repos.slice(i, i + READ_POOL)
    const results = await Promise.allSettled(page.map(read))
    for (const [j, result] of results.entries()) yield [page[j], result] as const
  }
}

/** The fields `gh issue view` reads for an issue. */
const ISSUE_FIELDS = `number,title,labels,author,milestone,createdAt,updatedAt`

/** An open issue as {@link GitHub.listIssues} gives it. */
export const Issue = type({
  number: `number.integer > 0`,
  title: `string`,
  labels: type({ name: `string` }).array(),
  author: { login: `string` },
  milestone: type({ title: `string` }).or(`null`),
  createdAt: `string`,
  updatedAt: `string`,
})
export type Issue = typeof Issue.infer

/** An open milestone as `gh api repos/<repo>/milestones` gives it. */
export const Milestone = type({
  number: `number.integer`,
  title: `string`,
  due_on: `string | null`,
  open_issues: `number.integer >= 0`,
  closed_issues: `number.integer >= 0`,
})
export type Milestone = typeof Milestone.infer

const Comment = type({ author: type({ login: `string` }).or(`null`), body: `string` })

/** One issue with its state, body and comments, as `gh issue view` gives it. */
export const IssueView = Issue.and({
  url: `string`,
  state: `string`,
  body: `string`,
  comments: Comment.array(),
})
export type IssueView = typeof IssueView.infer

/** The fields {@link GitHub.ownIssueThreads} reads of an open issue. */
const THREAD_FIELDS = `number,title,body,author,labels,milestone,comments`

/** An issue as GitHub's REST API gives it, with the fields a relation needs. */
const RestIssue = type({ number: `number.integer > 0`, state: `string`, repository_url: `string` })

/** An issue another one is linked to: GitHub's links name it by this numeric id. */
const LinkedIssue = type({ id: `number.integer > 0` })
/** The blocker a new link reads first. */
const Blocker = LinkedIssue.and({ state: `string`, "title?": `string | null` })

const NeedView = type({ state: `string`, url: `string` })
const State = type({ state: `string` })

/** A login, or `null` for a deleted account. */
const Login = type({ login: `string` }).or(`null`)
/** A time GitHub wrote, which `Date.parse` reads. */
const Time = type(`string`).narrow((at) => !Number.isNaN(Date.parse(at)))

/** One row of GitHub's REST issue list, which holds pull requests too. */
const ListedIssue = type({
  number: `number.integer > 0`,
  title: `string`,
  html_url: `string`,
  labels: type({ name: `string` }).array(),
  user: type({ login: `string`, type: `string` }).or(`null`),
  milestone: type({ title: `string` }).or(`null`),
  "body?": `string | null`,
  created_at: Time,
  updated_at: Time,
  "pull_request?": `object`,
})

/** The fields the "Waiting on you" read takes of a pull request (`WaitingPull`). */
export const WAITING_PR_FIELDS =
  `number,title,url,author,createdAt,updatedAt,statusCheckRollup,comments,headRefOid,state,` +
  `isDraft,mergeable`

/** An open issue as the "Waiting on you" read takes it, with its URL and body. */
export const WaitingIssue = type({
  number: `number.integer > 0`,
  title: `string`,
  url: `string`,
  author: Login,
  labels: type({ name: `string` }).array(),
  "body?": `string | null`,
  createdAt: Time,
  updatedAt: Time,
})
export type WaitingIssue = typeof WaitingIssue.infer

/** An open pull request as the "Waiting on you" read takes it: its checks and comments. */
export const WaitingPull = type({
  number: `number.integer > 0`,
  title: `string`,
  url: `string`,
  author: Login,
  createdAt: Time,
  updatedAt: Time,
  "headRefOid?": `string`,
  "state?": `"OPEN" | "CLOSED" | "MERGED"`,
  "isDraft?": `boolean`,
  "mergeable?": `string`,
  /** Check runs carry a `conclusion`, commit statuses a `state`. */
  statusCheckRollup: type({
    "conclusion?": `string | null`,
    "state?": `string | null`,
    "status?": `string | null`,
    "name?": `string | null`,
    "context?": `string | null`,
    "detailsUrl?": `string | null`,
    "targetUrl?": `string | null`,
    "workflowName?": `string | null`,
  }).array()
    .or(`null`),
  comments: type({ author: Login, body: `string`, createdAt: Time }).array().or(`null`),
})
export type WaitingPull = typeof WaitingPull.infer

/** The fields the gate sweep takes of a pull request (`GateView`). */
export const GATE_PR_FIELDS =
  `author,headRefOid,headRefName,comments,closingIssuesReferences,title,url,body`

/** GitHub search returns at most this many PRs. */
export const OPEN_PULLS_MAX = 1000

/** An open pull request as `gh search prs --json number,repository,url` lists it. */
export const SearchedPull = type({
  number: `number.integer > 0`,
  repository: { nameWithOwner: `string` },
  url: `string`,
})
export type SearchedPull = typeof SearchedPull.infer

const ClosingIssues = type({
  number: `number.integer > 0`,
  repository: { name: `string > 0`, owner: { login: `string > 0` } },
}).array()

/** A pull request as the gate sweep reads it: its author, head, comments and what it closes. */
export const GateView = type({
  "body?": `string`,
  title: `string`,
  "headRefName?": `string`,
  url: `string`,
  author: Login,
  headRefOid: `string`,
  comments: type({ author: Login, body: `string`, createdAt: Time }).array().or(`null`),
  closingIssuesReferences: ClosingIssues.or(`null`),
})
export type GateView = typeof GateView.infer

/** The sweep needs complete comments and closing issues, never just the first page. */
const GATE_FIELDS = `title url body author { __typename login } headRefOid headRefName
  comments(last: 100) {
    nodes { author { __typename login } body createdAt } pageInfo { hasPreviousPage }
  }
  closingIssuesReferences(first: 100) {
    nodes { number repository { name owner { login } } } pageInfo { hasNextPage }
  }`
export const Actor = type({
  __typename: `'Bot' | 'EnterpriseUserAccount' | 'Mannequin' | 'Organization' | 'User'`,
  login: `string > 0`,
}).or(`null`)
// GraphQL's Bot.login lacks the [bot] suffix gh adds. Never treat it as a user.
export const user = (actor: typeof Actor.infer) =>
  actor?.__typename === `User` ? { login: actor.login } : null
const GateNode = type({
  author: Actor,
  comments: {
    nodes: type({ author: Actor, body: `string`, createdAt: `string` }).array(),
    pageInfo: { hasPreviousPage: `boolean` },
  },
  closingIssuesReferences: { nodes: `unknown[]`, pageInfo: { hasNextPage: `boolean` } },
})
const RepositoryBatch = type({
  data: {
    "[string]": type({
      "pullRequest?": `unknown`,
      "issue?": `unknown`,
      "defaultBranchRef?": `unknown`,
    }).or(`null`),
  },
  "errors?": type({ path: [`string`, `...`, `unknown[]`] }).array(),
})
const Reopen = type({
  state: `"OPEN" | "CLOSED"`,
  timelineItems: { nodes: type([{ createdAt: `string.date.iso` }]).or(type([])) },
})
const BlockerRepo = type({ nameWithOwner: /^[\w.-]+\/[\w.-]+$/ })
const BlockerList = type({
  repository: BlockerRepo,
  blockedBy: {
    totalCount: `number`,
    pageInfo: { hasNextPage: `boolean` },
    nodes: type({
      number: `number.integer > 0`,
      state: `"OPEN" | "CLOSED"`,
      repository: BlockerRepo,
    }).array(),
  },
})

/** What `gh issue view --json url` tells of a number: a pull request's URL has `/pull/`. */
const IssueUrl = type({ url: `string` })
/** What a pull request closes, as `gh pr view --json closingIssuesReferences` gives it. */
const Closing = GateView.pick(`closingIssuesReferences`)
/** `gh pr view --json state`: only the three states GitHub gives a pull request. */
const PrStateView = type({ state: `"OPEN" | "MERGED" | "CLOSED"` })
/** A pull request's state, head and head commit date, as the landing reads them. */
const HEAD_FIELDS =
  `state headRefOid headCommit: commits(last: 1) { nodes { commit { committedDate } } }`
const PrHeadNode = type({
  state: `"OPEN" | "MERGED" | "CLOSED"`,
  headRefOid: `string`,
  headCommit: { nodes: type([{ commit: { committedDate: `string.date.iso` } }]) },
})

/** The fields merge on green reads of a pull request, right before it merges (`MergeView`). */
export const MERGE_PR_FIELDS =
  `author,state,headRefOid,title,isDraft,mergeable,mergeStateStatus,comments,` +
  `statusCheckRollup,body,baseRefName,baseRefOid,headRefName,isCrossRepository,closingIssuesReferences,labels`

/** A pull request as merge on green reads it. A check run has a `name`, a status a `context`. */
export const MergeView = type({
  "labels?": type({ name: `string` }).array(),
  title: `string`,
  author: Login,
  state: `string`,
  headRefOid: `string`,
  isDraft: `boolean`,
  mergeable: `string`,
  mergeStateStatus: `string`,
  "body?": `string | null`,
  /** The branch it merges into, and its own branch, which may live in a fork. */
  baseRefName: `string`,
  "baseRefOid?": `string | null`,
  headRefName: `string`,
  isCrossRepository: `boolean`,
  comments: type({ author: Login, body: `string`, "createdAt?": `string` }).array().or(`null`),
  statusCheckRollup: type({
    "name?": `string | null`,
    "context?": `string | null`,
    /** A check run's progress: only `COMPLETED` makes its `conclusion` final ({@link checkState}). */
    "status?": `string | null`,
    "conclusion?": `string | null`,
    "state?": `string | null`,
    /** Where a check run's details are (a GitHub Actions job), and a status's target. */
    "detailsUrl?": `string | null`,
    "targetUrl?": `string | null`,
    /** A GitHub Actions check run's workflow name, which groups its runs. */
    "workflowName?": `string | null`,
  }).array().or(`null`),
}).and(Closing)
export type MergeView = typeof MergeView.infer

/** GraphQL's `mergeable` for REST's answer; REST's `null`, still unknown, has none. */
const REST_MERGEABLE = new Map([[`true`, `MERGEABLE`], [`false`, `CONFLICTING`]])

/** One check as GitHub reports it: a check run (`status`, `conclusion`) or a commit status (`state`). */
export interface CheckReport {
  status?: string | null
  conclusion?: string | null
  state?: string | null
}

/**
 * The state of one check, whichever kind GitHub reports: a check run's conclusion once its status
 * is `COMPLETED`, `PENDING` before that, and a commit status's state. A check run still running can
 * carry the conclusion of an earlier attempt (recorded in `testing/ci/actions-pending.json`), so its
 * conclusion counts only when it completed. An empty answer is `""`, which is neither green nor red.
 * Pure.
 */
export function checkState(check: CheckReport): string {
  if (check.status && check.status !== `COMPLETED`) return `PENDING`
  return check.conclusion || check.state || ``
}

/** The conclusions of a check that passed. */
export const GREEN: readonly string[] = [`SUCCESS`, `NEUTRAL`, `SKIPPED`]

/** The combined states of a commit whose checks failed. */
export const RED: readonly string[] = [`FAILURE`, `ERROR`]

/** The conclusions of a check run, and the states of a status, that failed. */
export const RED_CHECK: readonly string[] = [
  ...RED,
  `TIMED_OUT`,
  `CANCELLED`,
  `STARTUP_FAILURE`,
  `ACTION_REQUIRED`,
]

/** The workflow events of a pull request's checks, which say nothing of the default branch. */
const PR_EVENTS = [`pull_request`, `pull_request_target`, `pull_request_review`]

/**
 * The combined state of the checks left on a main commit after its pull request checks, in the
 * words of GitHub's rollup: `null` for none, and `PENDING` for one that is neither green nor red.
 * Pure.
 */
function combinedState(states: readonly string[]): string | null {
  if (!states.length) return null
  if (states.some((state) => RED_CHECK.includes(state))) return `FAILURE`
  return states.every((state) => GREEN.includes(state)) ? `SUCCESS` : `PENDING`
}

/**
 * The first-parent chain of `commits`, from the newest: the commits the branch itself pointed at,
 * without those a merge commit brought in. It ends where a first parent is not in the list. Pure.
 */
function firstParentChain<T extends { oid: string; parents: { nodes: { oid: string }[] } }>(
  commits: readonly T[],
): T[] {
  const unread = new Map(commits.map((commit) => [commit.oid, commit]))
  const chain: T[] = []
  let commit: T | undefined = commits[0]
  while (commit) {
    unread.delete(commit.oid)
    chain.push(commit)
    commit = unread.get(commit.parents.nodes[0]?.oid ?? ``)
  }
  return chain
}

/** The fields the merge of a release's bump PR reads of it (`BumpView`). */
export const BUMP_PR_FIELDS =
  `state,headRefOid,headRefName,baseRefName,author,title,isDraft,mergeable,statusCheckRollup,mergeCommit,comments`

/** A release's bump PR as its merge reads it; `mergeCommit` is `null` until it merges. */
export const BumpView = MergeView.pick(
  `state`,
  `headRefOid`,
  `author`,
  `title`,
  `isDraft`,
  `mergeable`,
  `statusCheckRollup`,
  `comments`,
).and({
  headRefName: `string`,
  baseRefName: `string`,
  mergeCommit: type({ oid: `string` }).or(`null`),
})
export type BumpView = typeof BumpView.infer

/** A pull request's changed files as {@link GitHub.pullFiles} reads them. */
const PullFiles = type({ files: type({ path: `string` }).array() })

/** The duplicate check needs all open PRs, and complete issue lists of the owner's own. */
const CLOSING_QUERY = `query ClosingPulls($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 100, states: OPEN, after: $after) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes {
        number author { __typename login }
        closingIssuesReferences(first: 100) {
          totalCount pageInfo { hasNextPage }
          nodes { number repository { name owner { login } } }
        }
      }
    }
  }
}`

const ClosingPage = type({
  data: {
    repository: {
      pullRequests: {
        totalCount: `number.integer >= 0`,
        pageInfo: { hasNextPage: `boolean`, endCursor: `string | null` },
        nodes: type({
          number: `number.integer > 0`,
          author: Actor,
          closingIssuesReferences: {
            totalCount: `number.integer >= 0`,
            pageInfo: { hasNextPage: `boolean` },
            nodes: ClosingIssues,
          },
        }).array(),
      },
    },
  },
  "errors?": `never`,
})

export interface ClosingPull {
  number: number
  author: GateView[`author`]
  closingIssuesReferences: typeof ClosingIssues.infer
}

/** The fields {@link GitHub.pullsOnBranch} reads of the pull requests on one branch. */
export const BRANCH_PR_FIELDS = `number,headRefOid,isCrossRepository,state`

/** A pull request as `gh pr list --json <BRANCH_PR_FIELDS>` gives it. */
const BranchPullRow = type({
  number: `number.integer > 0`,
  headRefOid: `string`,
  isCrossRepository: `boolean`,
  state: `"OPEN" | "MERGED" | "CLOSED"`,
})

/** A pull request from the repository's own branch, as {@link GitHub.pullsOnBranch} gives it. */
export interface BranchPull {
  number: number
  headRefOid: string
  state: PrState
}

/** The fields {@link GitHub.openPullsTitled} reads of the open pull requests into main. */
export const TITLED_PR_FIELDS = `number,title,author,headRefName,headRefOid,isCrossRepository`

/** The fields {@link GitHub.openTrainPulls} reads of open pull requests. */
export const TRAIN_PR_FIELDS = `${TITLED_PR_FIELDS},body`

/** An open pull request as `gh pr list --json <TRAIN_PR_FIELDS>` gives it. */
const TrainPullRow = type({
  number: `number.integer > 0`,
  title: `string`,
  author: Login,
  headRefName: `string`,
  headRefOid: `string`,
  isCrossRepository: `boolean`,
  "body?": `string | null`,
})

/** An open pull request as `gh pr list --json <TITLED_PR_FIELDS>` gives it. */
const TitledPullRow = type({
  number: `number.integer > 0`,
  title: `string`,
  author: Login,
  headRefName: `string`,
  headRefOid: `string`,
  isCrossRepository: `boolean`,
})

/** A pull request as {@link GitHub.openPullsTitled} gives it. */
export interface TitledPull {
  number: number
  title: string
  headRefName: string
  headRefOid: string
}

/** Whether a pull request's `title` is `wanted`, with or without `[WIP] ` before it. */
export const isTitled = (title: string, wanted: string): boolean =>
  title === wanted || title === `[WIP] ${wanted}`

/** The fields the close-out of a narrowed issue reads of the issues that name it (`StepHit`). */
export const STEP_HIT_FIELDS = `number,body,author`

/** An issue, open or closed, whose body names another, as `gh issue list --search` gives it. */
export const StepHit = type({
  number: `number.integer > 0`,
  "body?": `string | null`,
  author: Login,
})
export type StepHit = typeof StepHit.infer

/** The fields {@link GitHub.openIssueByTitle} reads of the issues its search finds. */
export const TITLED_FIELDS = `number,title,author`

/** An open issue as {@link GitHub.openIssueByTitle}'s search gives it. */
const Titled = type({ number: `number.integer > 0`, title: `string`, author: Login })

/** An open issue or a merged PR as {@link GitHub.openIssueTexts} and the PR list give it. */
const Texted = type({
  number: `number.integer > 0`,
  title: `string`,
  "body?": `string | null`,
  author: Login,
  "labels?": type({ name: `string` }).array(),
  "mergedAt?": Time.or(`null`),
  "closedAt?": Time.or(`null`),
  "mergeCommit?": type({ oid: `string` }).or(`null`),
})

/** An issue or a PR with its text, as untrusted input, for the red-main filer to compare. */
export interface Texted {
  number: number
  title: string
  body: string
  /** The author's login, `null` for a deleted account. */
  author: string | null
  /** When a PR merged; `null` for an issue. */
  mergedAt: string | null
  /** When an issue was closed; `null` for an open issue or a PR. */
  closedAt: string | null
  /** The commit a PR merged as on its base branch; `null` for an issue or when GitHub names none. */
  mergeCommit: string | null
  /** An issue's labels, where the list asked for them. */
  labels?: string[]
}

/** An open issue as {@link THREAD_FIELDS} gives it. */
const Thread = IssueView.pick(`number`, `title`, `body`, `labels`, `milestone`, `comments`)
  .and({ author: Login })

/** One of the owner's open issues, with no text of anyone else's. */
export interface IssueThread {
  /** `owner/repo#n`. */
  issue: string
  title: string
  body: string
  labels: string[]
  milestone: string | null
  /** The owner's comments, in GitHub's order: oldest first. */
  comments: string[]
}

const texted = (item: typeof Texted.infer): Texted => ({
  number: item.number,
  title: item.title,
  body: item.body ?? ``,
  author: item.author?.login ?? null,
  mergedAt: item.mergedAt ?? null,
  closedAt: item.closedAt ?? null,
  mergeCommit: item.mergeCommit?.oid ?? null,
})

/**
 * What a page of a commit's checks reads: each check of either kind, commit statuses (Woodpecker,
 * CircleCI's statuses) and check runs (GitHub Actions, CircleCI's GitHub App), and whether more
 * follow.
 */
const CONTEXT_FIELDS = `nodes {
          __typename
          ... on StatusContext { context state targetUrl }
          ... on CheckRun {
            name status conclusion detailsUrl checkSuite { workflowRun { event } }
          }
        }
        pageInfo { hasNextPage endCursor }`

/**
 * The newest commits of a repository's default branch, side commits of merges included, their
 * parents, combined check states and first 100 checks; {@link CONTEXTS_QUERY} reads the rest of a
 * commit with more.
 */
export const MAIN_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { target { ... on Commit {
      history(first: 20) { nodes { oid committedDate parents(first: 2) { nodes { oid } }
        statusCheckRollup {
          state
          contexts(first: 100) { ${CONTEXT_FIELDS} }
        }
      } }
    } } }
  }
}`

/**
 * A repository's default branch, and one PR's last base change: a person or an agent editing it,
 * or GitHub retargeting it when the parent branch is deleted.
 */
const PULL_BASE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequest(number: $number) {
      timelineItems(
        last: 1, itemTypes: [BASE_REF_CHANGED_EVENT, AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT]
      ) {
        nodes {
          __typename
          ... on BaseRefChangedEvent { createdAt }
          ... on AutomaticBaseChangeSucceededEvent { createdAt }
        }
      }
    }
  }
}`

const TIP_FIELDS = `name target { oid }`

/** A repository's default branch and the commit at its tip. */
const DEFAULT_TIP_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { defaultBranchRef { ${TIP_FIELDS} } }
}`

/** The next 100 checks of one commit, after the cursor `after`. */
const CONTEXTS_QUERY =
  `query($owner: String!, $name: String!, $oid: GitObjectID!, $after: String!) {
  repository(owner: $owner, name: $name) {
    object(oid: $oid) { ... on Commit { statusCheckRollup {
      contexts(first: 100, after: $after) { ${CONTEXT_FIELDS} }
    } } }
  }
}`

/**
 * The most pages of 100 checks read of one main commit: 10, so 1,000 checks. A commit with more,
 * or a GitHub answer that claims endless pages, throws instead of reading on, so merge on green
 * holds every PR on a main it cannot read.
 */
export const MAX_CONTEXT_PAGES = 10

/**
 * The newest 100 cross-references of an issue: each pull request that mentions it, with whether
 * it merged. An issue that mentions it answers an empty `source`.
 */
const REFERENCES_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      timelineItems(itemTypes: [CROSS_REFERENCED_EVENT], last: 100) {
        nodes { ... on CrossReferencedEvent { source {
          ... on PullRequest { merged number author { login } repository { nameWithOwner } }
        } } }
      }
    }
  }
}`

/** What {@link REFERENCES_QUERY} answers. */
const References = type({
  data: {
    repository: {
      issue: {
        timelineItems: {
          nodes: type({
            "source?": type({
              "merged?": `boolean`,
              "number?": `number.integer > 0`,
              "author?": Login,
              "repository?": { nameWithOwner: `string` },
            }).or(`null`),
          }).array(),
        },
      },
    },
  },
})

/**
 * Who last edited an issue's body, and two lists of its timeline, each the newest 100 of its own:
 * the comments, and apart from them the label, title and removed "blocked by" events, so no number
 * of comments pushes those out.
 */
const OWNER_CHANGES_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      lastEditedAt editor { login }
      comments: timelineItems(itemTypes: [ISSUE_COMMENT], last: 100) {
        nodes { ... on IssueComment {
          createdAt author { login } lastEditedAt editor { login }
        } }
      }
      events: timelineItems(itemTypes: [
        LABELED_EVENT, UNLABELED_EVENT, RENAMED_TITLE_EVENT, BLOCKED_BY_REMOVED_EVENT
      ], last: 100) {
        nodes {
          ... on LabeledEvent { createdAt actor { login } }
          ... on UnlabeledEvent { createdAt actor { login } }
          ... on RenamedTitleEvent { createdAt actor { login } }
          ... on BlockedByRemovedEvent {
            createdAt actor { login } blockingIssue { number repository { nameWithOwner } }
          }
        }
      }
    }
  }
}`

/** What {@link OWNER_CHANGES_QUERY} answers. */
const OwnerChangesView = type({
  data: {
    repository: {
      issue: {
        lastEditedAt: Time.or(`null`),
        editor: Login,
        comments: {
          nodes: type({
            createdAt: Time,
            author: Login,
            lastEditedAt: Time.or(`null`),
            editor: Login,
          }).array(),
        },
        events: {
          nodes: type({
            createdAt: Time,
            actor: Login,
            "blockingIssue?": type({
              number: `number.integer > 0`,
              repository: { nameWithOwner: `string` },
            }).or(`null`),
          }).array(),
        },
      },
    },
  },
})

/** When the owner last changed an issue, and last commented on it; `null` when he never did. */
export interface OwnerChangeTimes {
  edited: string | null
  commented: string | null
  removed: { ref: string; at: string; owner: boolean }[]
}

/**
 * The newest 100 label removals and comments of an issue, oldest first, as the check for a hold
 * an agent dropped reads them (`owner-held.ts`).
 */
const LABEL_HISTORY_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      timelineItems(itemTypes: [UNLABELED_EVENT, ISSUE_COMMENT], last: 100) {
        nodes {
          __typename
          ... on UnlabeledEvent { createdAt label { name } }
          ... on IssueComment { createdAt body author { login } }
        }
      }
    }
  }
}`

/** What {@link LABEL_HISTORY_QUERY} answers. */
const LabelHistory = type({
  data: {
    repository: {
      issue: {
        timelineItems: {
          nodes: type({
            __typename: `string`,
            "createdAt?": `string`,
            "label?": type({ name: `string` }).or(`null`),
            "body?": `string`,
            "author?": type({ login: `string` }).or(`null`),
          }).array(),
        },
      },
    },
  },
})

/** One entry of an issue's label history: a label removed, or a comment. */
export type HistoryEntry =
  | { kind: `unlabeled`; at: string; label: string }
  | { kind: `comment`; at: string; author: string | null; body: string }

/**
 * The newest 100 comments and cross-references of an issue, as the stale claim check reads them
 * (`stale.ts`): each pull request that mentions it, in any repository, with its state and newest
 * commit. An issue that mentions it answers an empty `source`. Also the open pull requests GitHub
 * links as closing it, which the covered check reads (`covered.ts`).
 */
const CLAIM_ACTIVITY_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      timelineItems(itemTypes: [CROSS_REFERENCED_EVENT, ISSUE_COMMENT], last: 100) {
        nodes {
          __typename
          ... on IssueComment { createdAt body author { login } }
          ... on CrossReferencedEvent { source {
            ... on PullRequest { state author { login }
              commits(last: 1) { nodes { commit { committedDate } } } }
          } }
        }
      }
      closedByPullRequestsReferences(first: 10, includeClosedPrs: false) {
        nodes { number state createdAt updatedAt author { login }
          repository { nameWithOwner } headRefName isCrossRepository }
      }
    }
  }
}`

/** What {@link CLAIM_ACTIVITY_QUERY} answers. */
const ClaimActivityAnswer = type({
  data: {
    repository: {
      issue: {
        timelineItems: {
          nodes: type({
            __typename: `string`,
            "createdAt?": `string`,
            "body?": `string`,
            "author?": type({ login: `string` }).or(`null`),
            "source?": type({
              "state?": `string`,
              "author?": type({ login: `string` }).or(`null`),
              "commits?": { nodes: type({ commit: { committedDate: `string` } }).array() },
            }).or(`null`),
          }).array(),
        },
        // GitHub's schema allows `null` here; it names no closing pull request, as a missing field.
        "closedByPullRequestsReferences?": type({
          nodes: type({
            number: `number`,
            state: `string`,
            createdAt: `string`,
            updatedAt: `string`,
            "headRefName?": `string`,
            "isCrossRepository?": `boolean`,
            author: type({ login: `string` }).or(`null`),
            repository: { nameWithOwner: `string` },
          }).array(),
        }).or(`null`),
      },
    },
  },
})

/** What keeps a claim on an issue live besides its label: its comments and the pull requests on it. */
export interface ClaimActivity {
  /** Its comments; `author` is `null` for a deleted account. */
  comments: { at: string; author: string | null; body: string }[]
  /**
   * Each pull request that references it, in any repository, with its author's login (`null` for a
   * deleted account) and its newest commit's time.
   */
  pulls: { open: boolean; author: string | null; committedAt: string | null }[]
  /**
   * The pull requests GitHub links as closing it (the first 10, merged and closed ones left out),
   * as `owner/repo#n`, with their author's login (`null` for a deleted account), last update and
   * creation time, and `head`, the branch of one from its own repository (no fork).
   */
  closing: {
    ref: string
    head?: string
    open: boolean
    author: string | null
    updatedAt: string
    createdAt: string
  }[]
}

/**
 * One page of a commit's checks ({@link CONTEXT_FIELDS}); an answer without `pageInfo`, as older
 * recorded ones, has no more.
 */
const Contexts = type({
  nodes: type({
    "context?": `string`,
    "state?": `string`,
    "targetUrl?": `string | null`,
    "name?": `string`,
    "status?": `string`,
    "conclusion?": `string | null`,
    "detailsUrl?": `string | null`,
    /** A check run of GitHub Actions names the event its workflow ran on. */
    "checkSuite?": type({ "workflowRun?": type({ event: `string` }).or(`null`) }).or(`null`),
  }).array(),
  "pageInfo?": { hasNextPage: `boolean`, endCursor: `string | null` },
})

// A hundred heads with comments and statuses can exceed GitHub's GraphQL timeout.
const SNAPSHOT_PAGE = 20
const SNAPSHOT_FIELDS = `
  number state title author { login } isDraft headRefOid mergeable mergeStateStatus
  comments(first: 20) { nodes { author { login } body createdAt } pageInfo { hasNextPage } }
  closingIssuesReferences(first: 10) { nodes { number repository { name owner { login } } } }
  labels(first: 20) { nodes { name } }
  commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup {
    state contexts(first: 100) { ${CONTEXT_FIELDS} }
  } } } }`

const SnapshotContexts = Contexts.and({
  nodes: type({ context: `string`, state: `string` }).or({
    name: `string`,
    status: `'COMPLETED' | 'IN_PROGRESS' | 'PENDING' | 'QUEUED' | 'REQUESTED' | 'WAITING'`,
    conclusion: `string | null`,
  }).array(),
})

const MergeSnapshot = type({
  state: `'OPEN'`,
  number: `number.integer > 0`,
  title: `string`,
  author: Login,
  isDraft: `boolean`,
  headRefOid: `string`,
  mergeable: `string`,
  mergeStateStatus: `string`,
  comments: {
    nodes: type({ author: Login, body: `string`, "createdAt?": `string` }).array(),
    pageInfo: { hasNextPage: `boolean` },
  },
  "closingIssuesReferences?": { nodes: ClosingIssues },
  "labels?": { nodes: type({ name: `string` }).array() },
  commits: {
    nodes: type({
      commit: {
        oid: `string`,
        "committedDate?": `string`,
        statusCheckRollup: type({ state: `string`, contexts: SnapshotContexts }).or(`null`),
      },
    }).array(),
  },
})

/** What {@link MAIN_QUERY} answers. */
const MainHistory = type({
  data: {
    repository: {
      defaultBranchRef: {
        target: {
          history: {
            nodes: type({
              oid: `string`,
              "committedDate?": `string`,
              parents: { nodes: type({ oid: `string` }).array() },
              statusCheckRollup: type({ state: `string`, "contexts?": Contexts }).or(`null`),
            }).array(),
          },
        },
      },
    },
  },
})

/** A default branch and its tip, as {@link TIP_FIELDS} asks for them. */
const DefaultBranchRef = type({ name: `string > 0`, target: { oid: /^[0-9a-f]{40}$/ } })

/** What {@link DEFAULT_TIP_QUERY} answers. */
const DefaultTip = type({ data: { repository: { defaultBranchRef: DefaultBranchRef } } })

/** What {@link PULL_BASE_QUERY} answers. */
const PullBase = type({
  data: {
    repository: {
      defaultBranchRef: { name: `string > 0` },
      pullRequest: {
        timelineItems: {
          nodes: type({
            __typename: `"BaseRefChangedEvent" | "AutomaticBaseChangeSucceededEvent"`,
            createdAt: Time,
          }).array(),
        },
      },
    },
  },
})

/** What {@link CONTEXTS_QUERY} answers. */
const MoreContexts = type({
  data: { repository: { object: { statusCheckRollup: { contexts: Contexts } } } },
})

/**
 * One check on a default branch's commit, of either kind: a commit status such as
 * `ci/woodpecker/push/ci`, or a check run such as a GitHub Actions job. A check run's name is its
 * `context`, its details URL its `targetUrl`, and its state {@link checkState}'s.
 */
export interface StatusContext {
  context: string
  state: string
  targetUrl: string | null
}

/**
 * One commit of a default branch. `contexts` are its checks, up to {@link MAX_CONTEXT_PAGES} pages
 * of 100, commit statuses and check runs alike, without the check runs of pull request events.
 * `state` is GitHub's rollup state, or that of the checks left when any was dropped; `null` when
 * there are none.
 */
export interface MainCommit {
  oid: string
  /** When it was committed, an ISO time: for a merge on GitHub, the merge. */
  committedAt?: string
  state: string | null
  contexts: StatusContext[]
}

/** Whether `context` is a check of pushed code: any but Woodpecker's other events. */
export const ofPush = ({ context }: { context: string }) =>
  !context.startsWith(`ci/woodpecker/`) || context.startsWith(`ci/woodpecker/push/`)

/**
 * `commits` as the hold on main reads them: a scheduled, tag or manual run says nothing of the
 * pushed code, so its check is dropped and the state is that of the checks left, `null` for none.
 * A history with no check of pushed code comes back unchanged: there is nothing else to read. Pure.
 */
export function pushedCommits(commits: readonly MainCommit[]): readonly MainCommit[] {
  if (!commits.some((commit) => commit.contexts.some(ofPush))) return commits
  return commits.map((commit) => {
    const contexts = commit.contexts.filter(ofPush)
    if (contexts.length === commit.contexts.length) return commit
    return { ...commit, contexts, state: combinedState(contexts.map(({ state }) => state)) }
  })
}

/**
 * The `--jq` filter that prints the id of each webhook of a repository that posts to the Woodpecker
 * at `origin` (`ENGINE_WOODPECKER_URL`). Only ids leave `gh`: a hook's URL holds the Woodpecker
 * token. `origin` goes into a jq string unescaped: `readWoodpeckerUrl` admits only a bare https
 * origin as `URL` serialises it, which holds no quote, backslash or `\(`, so it never ends the
 * string or interpolates.
 */
export const woodpeckerHooksJq = (origin: string): string =>
  `.[] | select((.config.url // "") | startswith("${origin}/")) | .id`

/** The `--jq` filter that prints the pull request a delivery's payload names: number and head. */
export const DELIVERY_PULL_JQ = `.request.payload.pull_request | "\\(.number) \\(.head.sha)"`

/** The same for a push: whether it went to the default branch, and the commit it left there. */
export const DELIVERY_MAIN_JQ = `.request.payload | .repository.default_branch as $main | ` +
  `"\\(if .ref and $main then .ref == "refs/heads/\\($main)" else null end) \\(.after)"`

/** The same for a tag's push: the ref it pushed and the commit the ref was left at. */
export const DELIVERY_TAG_JQ = `.request.payload | "\\(.ref) \\(.after)"`

/** The `--jq` filter that prints a pull request's body, or nothing when it has none. */
export const PULL_BODY_JQ = `.body // ""`

/** The hidden line {@link GitHub.triggerPipeline} keeps in a PR's body, at any head. */
const CI_TRIGGER = /\n*<!-- ci-trigger [0-9a-f]{40} -->/g

/** The `pull_request` actions that start a Woodpecker pipeline. */
const PIPELINE_ACTIONS = [`opened`, `synchronize`, `reopened`]

/** Failed deliveries whose payload one redelivery reads, at most. */
export const MAX_DELIVERY_READS = 10

/** A hook's deliveries, newest first; ids pass 2^53, so they are quoted before parsing. */
const Delivery = type({
  id: /^\d+$/,
  event: `string`,
  "action?": `string | null`,
  status_code: `number`,
})
const Deliveries = Delivery.array()

/** What {@link GitHub.redeliverPull}, `redeliverMain` or `redeliverTag` did. */
export enum Redelivered {
  /** GitHub accepted the redelivery of the delivery `delivery`. */
  Sent = 1,
  /** No failed delivery of a Woodpecker webhook names the pull request or push. */
  Nothing,
  /** GitHub refused the redelivery: nothing reached Woodpecker. */
  Refused,
}

/** The outcome of one redelivery. */
export type Redelivery =
  | { kind: Redelivered.Sent; delivery: string }
  | { kind: Redelivered.Nothing | Redelivered.Refused; why: string }

/**
 * The `--jq` filter that prints, per timeline page, when `label` was added, as a list. A JSON string
 * is a jq string literal that holds no interpolation, so no label can change the filter.
 */
export const labeledJq = (label: string) =>
  `[.[] | select(.event == "labeled" and .label.name == ${JSON.stringify(label)}) | .created_at]`
const Times = type(`string[]`)

/** What {@link CLOSURE_JQ} prints. */
const Closure = type(`string.json.parse`).to({
  state: `'open' | 'closed'`,
  reason: `string | null`,
  labels: `string[]`,
})

/** What `gh pr checks --json bucket` prints: anything else counts as no check running. */
const Checks = type(`string.json.parse`).to(type({ "bucket?": `unknown` }).array())

/** A pull request named in free text, as `owner/repo#n` or its GitHub URL: the old parser's. */
const PULL_REF = /(?:github\.com\/)?\b([\w.-]+\/[\w.-]+)(?:\/pull\/|#)(\d+)\b/g

/** The most pull requests one text costs a `gh` call each: a run's handoff is model-written. */
export const PENDING_PULLS_MAX = 20

/** `owner/repo#n` split, refusing a `.` or `..` name, which would walk another API path. */
export function parts(ref: string): [repo: string, n: string] {
  const match = ISSUE_REF.exec(ref)
  if (!match || match[1].split(`/`).some((name) => /^\.+$/.test(name))) {
    throw new Error(`${ref.slice(0, 120)} is no owner/repo#n`)
  }
  return [match[1], match[2]]
}

/** `owner/repo#n` of a REST issue, or `null` when its `repository_url` names no repository. */
function refOf(issue: typeof RestIssue.infer): string | null {
  const repo = /\/repos\/([\w.-]+\/[\w.-]+)$/.exec(issue.repository_url)?.[1]
  return repo ? `${repo}#${issue.number}` : null
}

/** A blocker's state as {@link GitHub.blockerStates} answers it. */
export interface BlockerState {
  open: boolean
  title: string | null
  /** A pull request's last update; an issue has none. */
  updatedAt?: string
  /** The sole issue closed by a same-repository pull request from the installation owner. */
  closes?: string
  /** An issue's label names, at most 20; a pull request has none. */
  labels?: string[]
  /** When it closed; an open one has none. */
  closedAt?: string
}

/** What one alias of {@link blockerQuery} answers: `null` for a repository GitHub cannot find. */
const BlockerNodes = type({
  data: {
    "[string]": type({
      issueOrPullRequest: type({
        "state?": `string`,
        "title?": `string`,
        "updatedAt?": `string`,
        "author?": Actor,
        "isCrossRepository?": `boolean`,
        "closingIssuesReferences?": {
          nodes: type({ number: `number.integer > 0`, repository: BlockerRepo }).array(),
        },
        "closedAt?": `string | null`,
        "labels?": { nodes: type({ name: `string` }).array() },
      }).or(`null`),
    }).or(`null`),
  },
})

/** The largest number GraphQL's `Int` holds. */
const GRAPHQL_INT_MAX = 2147483647

/**
 * One GraphQL query for the state and title of every `[repo, n]` pair, an issue's first 20 labels
 * and a pull request's update and ownership. Two closing refs rule out a unique issue.
 * The pair at index `i` is under
 * the alias `b<i>`. The names are safe to inline: {@link parts} lets through only letters, digits,
 * `_`, `.` and `-`, and the number only digits, with leading zeros dropped because GraphQL refuses
 * an integer like `007`, which would fail the whole query.
 */
function blockerQuery(pairs: readonly [repo: string, n: string][]): string {
  const fields = pairs.map(([repo, n], index) => {
    const [owner, name] = repo.split(`/`)
    return `b${index}: repository(owner: "${owner}", name: "${name}") { issueOrPullRequest(number: ${
      n.replace(/^0+(?=\d)/, ``)
    }) { ... on Issue { state title closedAt labels(first: 20) { nodes { name } } } ... on PullRequest { state title closedAt updatedAt author { __typename login } isCrossRepository
      closingIssuesReferences(first: 2) { nodes { number repository { nameWithOwner } } } } } }`
  })
  return `query { ${fields.join(` `)} }`
}

/** What {@link GitHub.issueState} answers. */
export type IssueState = `open` | `closed` | `gone`

/** What {@link GitHub.prState} answers: `closed` is closed unmerged. */
export type PrState = `open` | `merged` | `closed`

/** What {@link GitHub.prHeads} answers for one pull request. */
export interface PrHead {
  state: PrState
  /** The head commit. */
  head: string
  /** When the head commit was made, ISO 8601. */
  committedAt: string
}

/** What {@link GitHub.issueClosure} answers. */
export interface IssueClosure {
  state: IssueState
  /** Why a closed issue closed, as GitHub's `state_reason` says: `completed`, `not_planned`. */
  reason: string | null
  /** The names of its labels, none when it is gone. */
  labels: string[]
}

/** The `--jq` filter that prints an issue's state, the reason it closed and its label names. */
export const CLOSURE_JQ = `{state,reason:.state_reason,labels:[.labels[].name]}|tojson`

/** The filter {@link GitHub.repoName} reads a repository's current `owner/name` with. */
export const REPO_NAME_JQ = `.full_name`

/** The filter {@link GitHub.repoIdentity} reads a repository's id and current `owner/name` with. */
export const REPO_IDENTITY_JQ = `"\\(.id) \\(.full_name)"`

/** A repository's GitHub id, which a rename keeps, and its current `owner/name`. */
export interface RepoIdentity {
  id: number
  name: string
}

/**
 * Wraps a per-repository read so callers asking while it runs share it. A failed read is dropped so
 * the next call reads again; so is a successful one unless `keep`.
 */
function oncePerRepo<T>(
  read: (repo: string) => Promise<T>,
  keep = true,
): (repo: string) => Promise<T> {
  const reads = new Map<string, Promise<T>>()
  return (repo) => {
    const known = reads.get(repo)
    if (known) return known
    const value = read(repo)
    reads.set(repo, value)
    const drop = () => {
      if (reads.get(repo) === value) reads.delete(repo)
    }
    value.then(keep ? undefined : drop, drop)
    return value
  }
}

/** The most of the owner's open issues {@link GitHub.listIssues} reads; a full list may be cut. */
export const ISSUES_MAX = 1000

/** The waiting read requests one more of each to detect a cut list. */
export const WAITING_ISSUES_LIMIT = 1000
export const WAITING_PULLS_LIMIT = 100

/** The issue reads the queue and the tick need. */
/** One commit returned by {@link GitHub.compareCommits}. */
export interface CompareCommit {
  sha: string
  message: string
}

const COMPARE_PER_PAGE = 100
const COMPARE_PAGES_MAX = 10

const ComparePage = type({
  total_commits: `number.integer >= 0`,
  commits: type({
    sha: /^[0-9a-f]{40}$/,
    commit: { message: `string` },
  }).array(),
})

export interface GitHub {
  /** The open issues the owner (`ENGINE_OWNER`) opened in a repository, at most {@link ISSUES_MAX}. */
  listIssues(repo: string): Promise<Issue[]>
  /** Latest reopen in milliseconds for each still-open issue, null without one. */
  latestReopens(refs: readonly string[]): Promise<Map<string, number | null | Error>>
  /** A repository's open milestones, at most 100. */
  listMilestones(repo: string): Promise<Milestone[]>
  /** One issue with its state, body and comments. */
  viewIssue(ref: string): Promise<IssueView>
  /**
   * The open issues GitHub lists as blocking `ref`, at most 100. One GitHub lists under the new
   * name of `ref`'s renamed repository comes under `ref`'s repository. Throws when that name, read
   * once per instance, cannot be read.
   */
  openBlockedBy(ref: string): Promise<string[]>
  /** One replan batch. An incomplete list needs an individual {@link openBlockedBy} read. */
  blockerLists(refs: readonly string[]): Promise<Map<string, string[] | Error | null>>
  /** `ref`'s parent issue, or `null` when it has none (404 or 410). Throws on any other failure. */
  parent(ref: string): Promise<string | null>
  /**
   * Whether `ref` is an open issue (not a pull request). Throws when GitHub could not say, so a
   * caller fails closed.
   */
  isOpenIssue(ref: string): Promise<boolean>
  /** Whether `gh issue view` shows `ref` as open; `true` when GitHub could not say. */
  isOpen(ref: string): Promise<boolean>
  /** When `ref` last got the label `label`, in milliseconds; 0 when its timeline shows none. */
  labelledSince(ref: string, label: string): Promise<number>
  /** Open issues with bodies, up to WAITING_ISSUES_LIMIT plus one. */
  waitingIssues(repo: string): Promise<WaitingIssue[]>
  /** Open pull requests with checks and comments, up to WAITING_PULLS_LIMIT plus one. */
  waitingPulls(repo: string): Promise<WaitingPull[]>
  /** Recheck a previously seen pull outside the open list. */
  waitingPull(ref: string): Promise<WaitingPull>
  /** The open pull requests `owner` opened, at most 1,000. */
  ownOpenPulls(owner: string): Promise<SearchedPull[]>
  /**
   * The repository's current `owner/name`, which differs from `repo` once GitHub renamed it. Throws
   * when the read fails or the answer is no `owner/name`.
   */
  repoName(repo: string): Promise<string>
  /**
   * The repository's default branch: callers asking while a read runs share it, and a call after it
   * settles reads again. Throws when the read fails or the answer is empty.
   */
  defaultBranch(repo: string): Promise<string>
  /**
   * `repo`'s default branch and the commit it points at now, read together on every call. Throws
   * when the read fails or the answer is no branch name and commit id.
   */
  defaultTip(repo: string): Promise<{ branch: string; oid: string }>
  /**
   * {@link defaultTip} of every repository in one query. One that cannot be read has its own error
   * in the answer; throws only when the whole query fails.
   */
  defaultTips(
    repos: readonly string[],
  ): Promise<Map<string, { branch: string; oid: string } | Error>>
  /**
   * The repository's id and current `owner/name`, read once per instance. Throws when the read
   * fails or the answer is no id and `owner/name`; the next call reads again.
   */
  repoIdentity(repo: string): Promise<RepoIdentity>
  /** One pull request, `owner/repo#n`, as the gate sweep reads it. */
  gateView(ref: string): Promise<GateView>
  /** Gate views keyed by PR. A truncated connection needs the ordinary single-PR read. */
  gateViews(refs: readonly string[]): Promise<Map<string, GateView | Error | null>>
  /**
   * The issues `ref` closes, as `owner/repo#n`, when it is a pull request; none when it is an
   * issue. Throws when either read fails, so a caller never takes a failure for "closes nothing".
   */
  closes(ref: string): Promise<string[]>
  /**
   * Whether `ref` is `open` or `closed`, or `gone` when GitHub answers 404 or 410 (deleted, moved
   * away, or never there). Throws on any other failure, so a caller never takes it for an answer.
   */
  issueState(ref: string): Promise<IssueState>
  /** The state of the pull request `ref`; throws when `gh` fails or answers another shape. */
  prState(ref: string): Promise<PrState>
  /** States for one page of stored merges, with failures isolated to their own PR. */
  prStates(refs: readonly string[]): Promise<Map<string, PrState | Error>>
  /** As {@link prStates}, with each PR's head commit and its date. */
  prHeads(refs: readonly string[]): Promise<Map<string, PrHead | Error>>
  /**
   * The state and title of each issue or pull request in `refs`, an issue's labels and a pull
   * request's `updatedAt`, in one GraphQL call, keyed by the
   * lower-cased ref; none and no call for an empty list. A ref that is no `owner/repo#n`, or that
   * GitHub cannot find, is left out, so a deleted blocker never reads as closed. Throws when `gh`
   * prints no answer at all, so a caller never takes a failure for "all closed".
   */
  blockerStates(refs: readonly string[]): Promise<Map<string, BlockerState>>
  /**
   * The merged pull requests that reference the issue `ref` (GitHub's cross-reference events, the
   * newest 100), as `owner/repo#n`, sorted and once each. Throws when `gh` fails or answers another
   * shape, so a caller never takes a failure for "none".
   */
  mergedReferences(ref: string): Promise<string[]>
  /**
   * The label removals and comments of the issue `ref` (the newest 100 of both together), oldest
   * first. Throws when `gh` fails or answers another shape, so a caller never takes a failure for
   * "none".
   */
  labelHistory(ref: string): Promise<HistoryEntry[]>
  /**
   * When the owner last edited the body, title or labels of `ref` (`edited`), last wrote or edited
   * a comment (`commented`), and each "blocked by" removal with its ownership (`removed`). It
   * sees the newest 100 comments and, apart from them, the newest 100 of the other events. Throws
   * when `gh` fails or answers another shape.
   */
  ownerChanges(ref: string): Promise<OwnerChangeTimes>
  /**
   * The comments of the issue `ref` and the pull requests that reference it (the newest 100 of
   * both together), and the first 10 open pull requests that close it. Throws when `gh` fails or
   * answers another shape.
   */
  claimActivity(ref: string): Promise<ClaimActivity>
  /**
   * One pull request, `owner/repo#n`, as merge on green reads it. When GraphQL calls it `UNKNOWN`,
   * its `mergeable` comes from the REST read instead, which knows sooner; a REST read that fails
   * or still does not know leaves it `UNKNOWN`.
   */
  mergeView(ref: string): Promise<MergeView>
  /**
   * The default branch of the repository of one pull request, `owner/repo#n`, and when that PR's
   * base last changed, `null` when never. Throws when the read fails or the answer is incomplete.
   */
  pullBase(ref: string): Promise<{ main: string; changedAt: string | null }>
  /** Open PRs for holds and deferrals only. Actions still require a fresh mergeView. */
  mergeSnapshots(refs: readonly string[]): Promise<Map<string, typeof MergeSnapshot.infer>>
  /**
   * One release's bump PR, `owner/repo#n`, as its merge reads it (`release-tag.ts`). An open one
   * GraphQL calls `UNKNOWN` takes REST's `mergeable`, as {@link GitHub.mergeView} does.
   */
  bumpView(ref: string): Promise<BumpView>
  /**
   * The paths the pull request `ref` changes, at most 100 (`gh pr view --json files` lists no
   * more), or `null` when they cannot be read; never throws.
   */
  pullFiles(ref: string): Promise<string[] | null>
  /**
   * The first-parent commits among the newest 20 commits of `repo`'s default branch, newest first,
   * each with its checks but those of pull request events ({@link MainCommit}). Side commits of a
   * merge count towards the 20, so a long branch leaves fewer. Throws past
   * {@link MAX_CONTEXT_PAGES} pages of one commit's checks.
   */
  mainCommits(repo: string): Promise<MainCommit[]>
  /**
   * The raw text of the file at `path` on `repo`'s default branch, or at the commit `ref` (a full
   * id), or `null` when GitHub answers 404 or 410 (no such file or repository). Throws on a
   * malformed `repo`, `path` or `ref` before any `gh` call, and on any other failure, so a caller
   * never takes a failure for a missing file.
   */
  mainFile(repo: string, path: string, ref?: string): Promise<string | null>
  /** Sets the title of the pull request `ref`, which drops its `[WIP]`. */
  dropWip(ref: string, title: string): Promise<void>
  /**
   * Merges the pull request `ref` (`--squash` by default, or `--merge` for merge trains), deleting
   * its branch; GitHub refuses when its head is no longer `head`.
   */
  mergePull(ref: string, head: string, method?: `squash` | `merge`): Promise<void>
  /** Whether `repo` allows merge commits (`allow_merge_commit`). */
  allowsMergeCommit(repo: string): Promise<boolean>
  /**
   * Deletes the remote branch `branch` of `repo`, ignoring one already absent. Refuses default or
   * malformed branch names before calling `gh`.
   */
  deleteBranch(repo: string, branch: string): Promise<void>
  /**
   * The owner's open merge-train pull requests of `repo`, from the repository's own branches,
   * oldest (lowest number) first.
   */
  openTrainPulls(repo: string): Promise<TitledPull[]>
  /** Comments `body` on the pull request `ref`; throws when `gh` fails. */
  commentPull(ref: string, body: string): Promise<void>
  /** Closes an already landed PR with a comment, keeping its branch. */
  closePull(ref: string, body: string): Promise<void>
  /**
   * Re-runs the failed jobs of the GitHub Actions run `run` (its numeric id) in `repo`:
   * `gh run rerun <run> --failed`. Throws on a malformed `repo` or `run` before any `gh` call, and
   * when `gh` fails.
   */
  rerunFailed(repo: string, run: string): Promise<void>
  /**
   * The issues of `ref`'s repository, open or closed, whose body GitHub's search finds `ref` in,
   * at most 100. Only a filter: the caller reads each body itself. Searches under the repository's
   * current name, and in a renamed repository for `ref` under either name. Throws when `gh` fails.
   */
  stepIssues(ref: string): Promise<StepHit[]>
  /** Closes `ref` as completed, commenting only when given a body. Throws when `gh` fails. */
  closeIssue(ref: string, body?: string): Promise<void>
  /**
   * The newest open issue of `repo` that `author` opened and whose title starts with `prefix`, as
   * `owner/repo#n`, or `null`; GitHub's title search is only a filter. Searches under the
   * repository's current name and answers under `repo`. Throws when `gh` fails.
   */
  openIssueByTitle(repo: string, prefix: string, author: string): Promise<string | null>
  /**
   * The owner's newest 100 open issues plus one to detect truncation, optionally filtered by the
   * longest part of a test name free of quotes, backslashes and control characters, searched under
   * the repository's current name. Throws when no part can be searched or when `gh` fails. The
   * caller checks the returned text.
   */
  openIssueTexts(repo: string, test?: string): Promise<Texted[]>
  /**
   * The 30 newest issues of `repo` that `author` opened, that were closed and whose title may start
   * with `prefix`, with their text and close time; GitHub's title search is only a filter, so the
   * caller filters. Searches under the repository's current name, since GitHub's search answers an
   * empty list for an old one. Throws when `gh` fails.
   */
  closedIssueTexts(repo: string, prefix: string, author: string): Promise<Texted[]>
  /** The issue `ref` (`owner/repo#n`) with its text and close time. Throws when `gh` fails. */
  issueText(ref: string): Promise<Texted>
  /**
   * The newest 50 merged PRs of `repo` with their text and merge time, any author, without the
   * search API; the caller filters. Throws when `gh` fails.
   */
  mergedPullTexts(repo: string): Promise<Texted[]>
  /**
   * Opens an issue in `repo` and answers it as `owner/repo#n`. When GitHub refuses a label, each
   * label is created (an existing one stays as it is) and the issue is opened again with them; if
   * GitHub still refuses one, origin labels are dropped first so priority and type labels stay,
   * and only if a label is still refused is it opened without labels. Throws when `gh` fails
   * otherwise or prints no issue address.
   */
  createIssue(repo: string, title: string, body: string, labels: readonly string[]): Promise<string>
  /** Best-effort: ensures each label exists in `repo` using known colour and description flags. */
  ensureLabels(repo: string, labels: readonly string[]): Promise<void>
  /** Adds `label` to the issue `ref`; throws when `gh` fails. */
  addLabel(ref: string, label: string): Promise<void>
  /** Removes `label` from the issue `ref`; throws when `gh` fails. */
  removeLabel(ref: string, label: string): Promise<void>
  /**
   * Makes `blocker` block `ref` on GitHub, unless it already does, and answers the blocker's state
   * and title. Throws on a malformed reference before any `gh` call, and when `gh` fails.
   */
  linkBlockedBy(ref: string, blocker: string): Promise<{ open: boolean; title: string | null }>
  /**
   * The URLs of the pull requests named in `text` whose checks still run, in mention order.
   * One pass shares successful reads across handoffs. Unreadable checks fail open for this item
   * unless GitHub confirmed GraphQL exhaustion, which holds this handoff without caching a result.
   */
  pendingChecks(text: string, known?: Map<string, boolean>, stop?: AbortSignal): Promise<string[]>
  /**
   * {@link GitHub.issueState} with the reason a closed issue closed, `null` when GitHub gives none,
   * and the issue's label names.
   * Throws on any failure but a 404 or 410, and on an answer it cannot read.
   */
  issueClosure(ref: string): Promise<IssueClosure>
  /**
   * Every open PR with its author and, for the owner's (`ENGINE_OWNER`) only, the issues it closes;
   * any other author's has none. Throws unless all open PRs and the owner's closing issues could be
   * read.
   */
  closingPulls(repo: string): Promise<ClosingPull[]>
  /** Comments `body` on the issue `ref`; throws when `gh` fails. */
  commentIssue(ref: string, body: string): Promise<void>
  /**
   * An issue of `repo`, open or closed, that the owner (the owner (`ENGINE_OWNER`)) opened and whose body holds
   * `marker`, as `owner/repo#n`, or `null`; an outsider's issue never counts. It reads the newest
   * 100 issues first, since GitHub's search index lags behind a create, and searches when none of
   * them holds it. Only the UUID in `marker` goes into the search, which is only a filter. Reads
   * under the repository's current name and answers under `repo`. Throws when `marker` holds no
   * UUID and when `gh` fails.
   */
  issueWithMarker(repo: string, marker: string): Promise<string | null>
  /**
   * The pull requests of `repo` whose head is its own branch `branch`, in every state, with their
   * head commits and states, at most 100; one from a fork never counts. Throws on a malformed
   * `repo` or `branch` before any `gh` call, and when `gh` fails or answers another shape.
   */
  pullsOnBranch(repo: string, branch: string): Promise<BranchPull[]>
  /**
   * The owner's open pull requests into main of `repo` whose title is `title` or `[WIP] <title>`,
   * or matches the pattern `title`, from the repository's own branches, oldest (lowest number)
   * first. It lists up to 1000 open ones and filters them here, with no `--author` or `--search`:
   * either goes through GitHub's search index, which lags behind a pull request just opened. Throws
   * on a malformed `repo` before any `gh` call, and when `gh` fails or answers another shape.
   */
  openPullsTitled(repo: string, title: string | RegExp): Promise<TitledPull[]>
  /**
   * Whether the tag `tag` of `repo` contains the commit `commit`, by GitHub's compare of the two:
   * `true` when the tag is at the commit or past it, `false` when the commit is newer or on
   * another line, `null` when GitHub has no such tag (404 or 410). Throws on a malformed `repo`,
   * `tag` or `commit` before any `gh` call, on any other failure and on any other status.
   */
  tagContains(repo: string, tag: string, commit: string): Promise<boolean | null>
  /**
   * The `.yml` and `.yaml` paths in `.github/workflows` that `base`'s tip has and the merge base of
   * `base` and the commit `head` lacks: the workflow files `base` gained since `head` left it. A
   * missing folder (404) holds no file. Throws on a malformed `repo`, `base` or `head` before any
   * `gh` call, on any other failure, and on an answer that is no commit id.
   */
  workflowsGained(repo: string, base: string, head: string): Promise<string[]>
  /**
   * The migration files (`.sql` files directly in a `migrations` folder) that `base`'s tip has and
   * the merge base of `base` and the commit `head` lacks, and that overlap with one `head` added
   * since then ({@link overlappingMigrations}); none when `head` added none. Throws on a malformed
   * `repo`, `base` or `head` before any `gh` call, on any other failure (a migration that cannot be
   * read included), on an answer that is no commit id and on a truncated file tree.
   */
  migrationsGained(
    repo: string,
    base: string,
    head: string,
    expectedTip?: string,
  ): Promise<string[]>
  /**
   * Whether `head` and main's `tip` both changed a non-Markdown path since their merge base. CI
   * tests the head alone, so what main gained since the branch last took it is untested with it.
   */
  overlaps(repo: string, tip: string, head: string): Promise<boolean>
  /**
   * How many commits `repo`'s default branch has past `commit`, or `null` when GitHub knows no
   * such commit (404 or 410). Throws on a malformed `repo` or `commit` before any `gh` call, on any
   * other failure and on an answer that is no count.
   */
  commitsBehind(repo: string, commit: string): Promise<number | null>
  /**
   * The tip commit SHA of `branch` in `repo`, or `null` when the branch does not exist (404 or
   * 410). Throws on a malformed `repo` or `branch` before any `gh` call, on any other failure and
   * on an answer that is no 40-hex commit SHA.
   */
  branchTip(repo: string, branch: string): Promise<string | null>
  /**
   * The commits `head` has and `base` lacks in `repo` (oldest-first), paginated across all pages
   * of GitHub's compare endpoint, or `null` when either ref is missing (404 or 410). Throws on a
   * malformed `repo`, `base` or `head` before any `gh` call, on any other failure, or when
   * pagination stops before reaching `total_commits` (fail-closed against truncation).
   */
  compareCommits(repo: string, base: string, head: string): Promise<CompareCommit[] | null>
  /**
   * The owner's open issues with their text, at most {@link ALL_OPEN_MAX}, listed without the
   * search API, whose index lags. That many may be a cut list. Throws when `gh` fails.
   */
  allOpenIssueTexts(repo: string): Promise<Texted[]>
  /**
   * The owner's open issues for a planning run's brief, at most {@link ALL_OPEN_MAX}, in GitHub's
   * order. An issue or a comment by anyone else, a deleted account included, is left out: a stranger
   * may write it. `gh` gives the first 100 comments of an issue. Throws when `gh` fails.
   */
  ownIssueThreads(repo: string): Promise<IssueThread[]>
  /** Sets the title of the issue `ref` and nothing else; throws when `gh` fails. */
  renameIssue(ref: string, title: string): Promise<void>
  /**
   * Opens a pull request of `repo`'s branch `head` into `base` and answers it as `owner/repo#n`.
   * Throws on a malformed `repo` or branch before any `gh` call, and when `gh` fails or prints no
   * pull request address.
   */
  createPull(repo: string, base: string, head: string, title: string, body: string): Promise<string>
  /**
   * Asks GitHub to send Woodpecker again the newest failed `pull_request` delivery that names the
   * pull request `ref` at `head`, from a webhook of `ref`'s own repository that posts to the
   * installation's Woodpecker (`ENGINE_WOODPECKER_URL`); without one, none is read. Reads at most {@link MAX_DELIVERY_READS} payloads and sends at most
   * one redelivery. A hook's URL, which holds the Woodpecker token, never leaves `gh`: the hook
   * list prints only ids and a payload read only the PR number and head. Throws, without `gh`'s
   * error text, when a read fails.
   */
  redeliverPull(ref: string, head: string): Promise<Redelivery>
  /**
   * The same for the newest failed `push` delivery that left `head` on `repo`'s default branch, with
   * the same limits. The payload read prints only whether the branch matches and the commit.
   */
  redeliverMain(repo: string, head: string): Promise<Redelivery>
  /**
   * The same for the newest failed `push` delivery that left the tag `tag` of `repo` at `commit`.
   * The payload read prints only the ref and the commit.
   */
  redeliverTag(repo: string, tag: string, commit: string): Promise<Redelivery>
  /**
   * Edits the body of the pull request `ref` so GitHub sends an `edited` webhook, on which
   * Woodpecker runs a pipeline at the PR's head. The body keeps one hidden line,
   * `<!-- ci-trigger <head> -->`, which replaces any earlier head's; when the body already holds
   * `head`'s, the line is removed instead, so the body always changes (GitHub sends `edited` only
   * on a change). Throws on a malformed `ref` or `head` before any `gh` call, and when `gh` fails,
   * naming only the path and HTTP code: `gh`'s error text could quote the body.
   */
  triggerPipeline(ref: string, head: string): Promise<void>
  /**
   * Sets the commit status `status.context` on the commit `sha` of `repo`. GitHub keeps the newest
   * status of each context, so the same post twice changes nothing. Throws on a malformed `repo`
   * or `sha` before any `gh` call, and when `gh` fails.
   */
  postStatus(repo: string, sha: string, status: CommitStatus): Promise<void>
}

/** A commit status state {@link GitHub.postStatus} sets, as GitHub's REST API names it. */
export type StatusState = `success` | `failure` | `error`

/** One commit status {@link GitHub.postStatus} sets. */
export interface CommitStatus {
  state: StatusState
  context: string
  targetUrl: string
  description: string
}

/** A file path {@link GitHub.mainFile} reads: names of word characters, dots and dashes. */
const FILE_PATH = /^[\w.-]+(?:\/[\w.-]+)*$/

/** The header that makes `gh api repos/<repo>/contents/<path>` print the file itself. */
export const RAW_FILE = `Accept: application/vnd.github.raw+json`

/** A UUID, the only part of a marker that goes into a search. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

class GraphQLLimit extends DiagnosticError {}

/** The {@link GitHub.overlaps} answers one client keeps before it starts over. */
export const MAX_OVERLAPS = 500

/** The refs one client remembers as issues before it starts over. */
const MAX_KNOWN_ISSUES = 500

/**
 * {@link GitHub} over `gh`, with a shared pause for calls using the same account. `rest` and
 * `graphql` are the account's allowances, which `githubHttp` keeps from the answers' headers.
 */
export function ghCli(
  execute: Exec,
  wait: (ms: number) => Promise<void> = delay,
  onGraphqlReset?: (reset: number) => void,
  rest = restAllowance(),
  graphql = restAllowance(`graphql`),
): GitHub {
  const overlapping = new Map<string, Promise<boolean>>()
  // A number never turns from an issue into a pull request.
  const issues = new Set<string>()
  const restCall = pausedRest(execute, rest)

  /** Only a GraphQL call GitHub refuses, or its headers, can start a GraphQL hold. */
  const exec: Exec = async (argv, options) => {
    const [, command, action] = argv
    const direct = command === `api` && action === `graphql`
    const search = command === `search` && action === `prs`
    if (!direct && !search && command !== `issue` && command !== `pr`) {
      return restCall(argv, options)
    }
    const limited = () => {
      onGraphqlReset?.(graphql.retryAt())
      return new GraphQLLimit(
        `gh ${command} ${action}: GitHub GraphQL rate limited, retry at ${
          new Date(graphql.retryAt()).toISOString()
        }`,
      )
    }
    if (Date.now() < graphql.retryAt()) throw limited()
    const answered = graphql.sending()
    const out = await execute(argv, options)
    if (out.success) answered(false)
    if (out.success || out.signal) return out
    const primary = direct ? PRIMARY_LIMIT : /GraphQL: API rate limit (?:already )?exceeded/i
    if (!primary.test(out.stderr)) return out
    answered(true)
    throw limited()
  }

  /** Runs `gh args`, checks each JSON document it prints (`lines`: one per line) against `shape`. */
  const run = async <T>(
    args: string[],
    shape: (data: unknown) => T | type.errors,
    lines = false,
  ): Promise<T[]> => {
    const name = `gh ${args.slice(0, 2).join(` `)}`
    const out = await exec([`gh`, ...args], { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
    if (!out.success) throw ghFailed(name, out)
    const texts = lines ? out.stdout.split(`\n`).filter((line) => line.trim()) : [out.stdout]
    return texts.map((text) => {
      let data: unknown
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error(`${name} printed no JSON`)
      }
      const checked = shape(data)
      if (checked instanceof type.errors) {
        throw new Error(`${name} answered an unexpected shape: ${checked.summary.slice(0, 300)}`)
      }
      return checked
    })
  }
  const gh = async <T>(args: string[], shape: (data: unknown) => T | type.errors): Promise<T> =>
    (await run(args, shape))[0]
  /** Repository GraphQL variables precede each query's number, oid or cursor. */
  const graphqlArgs = (query: string, repo: string, ...fields: string[]) => {
    const [owner, name] = parts(`${repo}#1`)[0].split(`/`)
    return [
      `api`,
      `graphql`,
      `-f`,
      `query=${query}`,
      `-f`,
      `owner=${owner}`,
      `-f`,
      `name=${name}`,
      ...fields,
    ]
  }
  const missing = (message: string) => /\bHTTP (404|410)\b/.test(message)
  const apiText = (path: string, ...args: string[]) =>
    exec([`gh`, `api`, path, ...args], { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
  const optionalText = async (name: string, path: string, ...args: string[]) => {
    const out = await apiText(path, ...args)
    if (out.success) return out.stdout
    if (missing(out.stderr)) return null
    throw ghFailed(name, out)
  }
  const repoField = async (repo: string, filter: string) => {
    const [checked] = parts(`${repo}#1`)
    const out = await apiText(`repos/${checked}`, `--jq`, filter)
    if (!out.success) throw ghFailed(`gh api`, out)
    return out.stdout.trim()
  }
  const view = (ref: string, fields: string) => {
    const [repo, n] = parts(ref)
    return [`issue`, `view`, n, `-R`, repo, `--json`, fields]
  }
  /**
   * Resends the newest failed delivery of a Woodpecker webhook of `repo` that `which.listed` keeps
   * and whose payload `which.jq` prints as `which.wanted` ({@link GitHub.redeliverPull}).
   */
  const redeliver = async (
    repo: string,
    which: { listed(delivery: typeof Delivery.infer): boolean; jq: string; wanted: string },
  ): Promise<Redelivery> => {
    const nothing = {
      kind: Redelivered.Nothing,
      why: `no failed delivery of a Woodpecker webhook names it`,
    } as const
    // Without a Woodpecker no webhook can post to it: GitHub's hooks are not read.
    const origin = install().woodpeckerUrl
    if (!origin) return nothing
    // Paths only: `gh`'s error text could quote a delivery, so none of it is kept.
    const text = async (args: string[]) => {
      const out = await exec([`gh`, `api`, ...args], {
        signal: AbortSignal.timeout(GH_TIMEOUT_MS),
      })
      if (!out.success) throw new Error(`gh api ${args[0]} failed`)
      return out.stdout
    }
    const hooks = (await text([`repos/${repo}/hooks`, `--jq`, woodpeckerHooksJq(origin)]))
      .split(`\n`).filter((id) => /^\d+$/.test(id))
    let reads = MAX_DELIVERY_READS
    for (const hook of hooks) {
      const path = `repos/${repo}/hooks/${hook}/deliveries`
      const raw = (await text([`${path}?per_page=100&status=failure`])).replace(
        /"id":\s*(\d+)/g,
        `"id":"$1"`,
      )
      let listed: unknown
      try {
        listed = JSON.parse(raw)
      } catch {
        throw new Error(`gh api ${path} printed no JSON`)
      }
      const deliveries = Deliveries(listed)
      if (deliveries instanceof type.errors) throw new Error(`gh api ${path} answered no list`)
      const failed = deliveries.filter((d) =>
        which.listed(d) && (d.status_code < 200 || d.status_code > 299)
      )
      for (const { id } of failed) {
        if (reads-- <= 0) {
          const why = `none of the ${MAX_DELIVERY_READS} newest failed deliveries names it`
          return { kind: Redelivered.Nothing, why }
        }
        // One that is not read, or only in part, may be the one asked for: a later pass looks again.
        const names = (await text([`${path}/${id}`, `--jq`, which.jq])).trim()
        if (names.split(` `).includes(`null`)) throw new Error(`gh api ${path} answered in part`)
        if (names !== which.wanted) continue
        const sent = await exec(
          [`gh`, `api`, `--method`, `POST`, `${path}/${id}/attempts`],
          { signal: AbortSignal.timeout(GH_TIMEOUT_MS) },
        )
        return sent.success
          ? { kind: Redelivered.Sent, delivery: id }
          : { kind: Redelivered.Refused, why: `GitHub refused to redeliver ${id}` }
      }
    }
    return nothing
  }
  /** Runs `gh args`, which prints nothing to check; throws when it fails. */
  const write = async (args: string[]): Promise<void> => {
    const out = await exec([`gh`, ...args], { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
    if (out.success) return
    throw ghFailed(`gh ${args.slice(0, 2).join(` `)}`, out)
  }
  /**
   * The shas of `base`'s tip and of the merge base of `base` and the commit `head`, and `read`,
   * which asks `repo`'s API. Throws on a malformed `repo`, `base` or `head` before any `gh` call,
   * when the compare fails and on an answer that is no commit id.
   */
  const sinceFork = async (repo: string, base: string, head: string) => {
    const [checked] = parts(`${repo}#1`)
    // `#` or `?` would end the API path, so the compare would read the base alone.
    if (!safeBranch(base) || /[#?]/.test(base)) {
      throw new Error(`${base.slice(0, 120)} is no branch name`)
    }
    const sha = (value: string) => {
      if (/^[0-9a-f]{40}$/.test(value)) return value
      throw new Error(`${value.slice(0, 40)} is no commit sha`)
    }
    const read = async (path: string, jq: string) => {
      const argv = [`gh`, `api`, `repos/${checked}/${path}`, `--jq`, jq]
      return await exec(argv, { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
    }
    const compared = await read(
      `compare/${base}...${sha(head)}`,
      `.base_commit.sha, .merge_base_commit.sha`,
    )
    if (!compared.success) throw ghFailed(`gh api compare`, compared)
    const [tip = ``, fork = ``] = compared.stdout.trim().split(`\n`)
    return { tip: sha(tip), fork: sha(fork), read }
  }
  /**
   * A pull request's `mergeable`: GraphQL's `graphql` unless it is `UNKNOWN`, which can last hours
   * while REST already knows (issue #1319). Then REST's `true` is `MERGEABLE`, `false`
   * `CONFLICTING`, and a failed read or any other answer keeps `UNKNOWN`.
   */
  const restMergeable = async (repo: string, n: string, graphql: string): Promise<string> => {
    if (graphql !== `UNKNOWN`) return graphql
    const argv = [`gh`, `api`, `repos/${repo}/pulls/${n}`, `--jq`, `.mergeable`]
    const out = await exec(argv, { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
    return (out.success && REST_MERGEABLE.get(out.stdout.trim())) || graphql
  }
  const repoName = async (repo: string): Promise<string> => {
    const name = await repoField(repo, REPO_NAME_JQ)
    if (!ISSUE_REF.test(`${name}#1`)) {
      throw new Error(`gh api answered the repository "${name.slice(0, 40)}"`)
    }
    return name
  }
  const readIdentity = async (repo: string): Promise<RepoIdentity> => {
    const answer = await repoField(repo, REPO_IDENTITY_JQ)
    const [, id, name] = answer.match(/^(\d+) ([\w.-]+\/[\w.-]+)$/) ?? []
    if (!id) throw new Error(`gh api answered the repository "${answer.slice(0, 40)}"`)
    return { id: Number(id), name }
  }
  const readDefaultBranch = async (repo: string): Promise<string> => {
    const branch = await repoField(repo, `.default_branch`)
    if (!branch) throw new Error(`gh api answered no default branch`)
    return branch
  }
  /**
   * Each repository's current name and identity are read once per instance; its default branch can
   * change, so only callers asking while its read runs share the answer.
   */
  const defaultBranch = oncePerRepo(readDefaultBranch, false)
  const currentName = oncePerRepo(repoName)
  const repoIdentity = oncePerRepo(readIdentity)
  /**
   * Query one bounded page. GitHub can return usable siblings beside a field error. A
   * `defaultBranchRef` belongs to the repository, so its refs' numbers say nothing.
   */
  const repositoryBatch = async <T>(
    refs: readonly string[],
    field: `pullRequest` | `issue` | `defaultBranchRef`,
    fields: string,
    decode: (raw: unknown, ref: string) => T | type.errors,
  ): Promise<Map<string, T | Error>> => {
    const results = new Map<string, T | Error>()
    const aliases = new Map<string, string>()
    const selections: string[] = []
    for (const ref of refs) {
      try {
        const [repo, number] = parts(ref)
        const [owner, name] = repo.split(`/`)
        const n = Number(number)
        if (n < 1 || n > GRAPHQL_INT_MAX) {
          throw new Error(field === `issue` ? `invalid issue number` : `invalid PR number`)
        }
        const alias = `r${aliases.size}`
        aliases.set(alias, ref)
        const target = field === `defaultBranchRef` ? field : `${field}(number: ${n})`
        selections.push(
          `${alias}: repository(owner: "${owner}", name: "${name}") { ${target} { ${fields} } }`,
        )
      } catch (error) {
        results.set(ref, error as Error)
      }
    }
    if (!selections.length) return results
    const argv = [`gh`, `api`, `graphql`, `-f`, `query=query { ${selections.join(` `)} }`]
    const out = await exec(argv, { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
    let answer
    try {
      answer = RepositoryBatch(JSON.parse(out.stdout))
    } catch {
      throw new Error(`gh api graphql printed no JSON`)
    }
    if (answer instanceof type.errors) {
      throw new Error(`gh api graphql answered an unexpected shape`)
    }
    const failed = new Set(answer.errors?.map(({ path }) => path[0]))
    if ((!out.success && !failed.size) || [...failed].some((key) => !aliases.has(key))) {
      throw new Error(`gh api graphql failed`)
    }
    for (const [alias, ref] of aliases) {
      const raw = answer.data[alias]?.[field]
      if (failed.has(alias) || !raw) {
        results.set(ref, new Error(`gh api graphql could not read ${ref}`))
        continue
      }
      const value = decode(raw, ref)
      results.set(
        ref,
        value instanceof type.errors
          ? new Error(`gh api graphql answered an unexpected shape`)
          : value,
      )
    }
    return results
  }
  const pullBatch = <T>(
    refs: readonly string[],
    fields: string,
    decode: (raw: unknown) => T | type.errors,
  ) => repositoryBatch(refs, `pullRequest`, fields, decode)
  /**
   * The open issues of `repo`, newest first, read over REST so that an unchanged list costs no
   * quota. Both issue lists ask the same URL, so they share one cached answer.
   */
  const openIssues = async (repo: string) => {
    const path = `repos/${repo}/issues?state=open&per_page=100`
    const rows = await gh([`api`, path, `--paginate`], ListedIssue.array())
    // By number: an issue opened between two pages pushes a row onto the next one.
    return [
      ...new Map(
        rows.filter((row) => !row.pull_request).map((row) => {
          const { number, title, body, labels, milestone, user } = row
          // `gh` prints an app's login as `app/<name>`, REST as `<name>[bot]`.
          const login = user && user.type !== `User`
            ? `app/${user.login.replace(/\[bot\]$/, ``)}`
            : user?.login
          return [number, {
            number,
            title,
            url: row.html_url,
            body,
            labels: labels.map(({ name }) => ({ name })),
            author: login === undefined ? null : { login },
            milestone: milestone && { title: milestone.title },
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          }]
        }),
      ).values(),
    ]
  }
  return {
    async listIssues(repo) {
      const owner = install().owner.toLowerCase()
      return (await openIssues(repo))
        .flatMap(({ url: _, body: __, author, ...issue }) =>
          author?.login.toLowerCase() === owner ? [{ ...issue, author }] : []
        )
        .slice(0, ISSUES_MAX)
    },
    latestReopens: (refs) =>
      repositoryBatch<number | null>(
        refs,
        `issue`,
        `state timelineItems(itemTypes: [REOPENED_EVENT], last: 1) {
          nodes { ... on ReopenedEvent { createdAt } }
        }`,
        (raw) => {
          const issue = Reopen(raw)
          if (issue instanceof type.errors) return issue
          const event = issue.timelineItems.nodes[0]
          return issue.state === `OPEN` && event ? Date.parse(event.createdAt) : null
        },
      ),
    listMilestones: (repo) =>
      gh([`api`, `repos/${repo}/milestones?state=open&per_page=100`], Milestone.array()),
    viewIssue: async (ref) =>
      await gh(view(ref, `${ISSUE_FIELDS},state,body,comments,url`), IssueView),
    async openBlockedBy(ref) {
      const [repo, n] = parts(ref)
      const issues = await gh(
        [`api`, `repos/${repo}/issues/${n}/dependencies/blocked_by?per_page=100`],
        RestIssue.array(),
      )
      const refs = issues.filter((issue) => issue.state === `open`).flatMap((i) => refOf(i) ?? [])
      if (refs.every((blocker) => repoOf(blocker) === repo)) return refs
      // GitHub lists a renamed repository's issues under its new name: name them as queried, so a
      // blocker in the same repository never looks like one in another.
      const listedAs = await currentName(repo)
      return refs.map((blocker) => underRepo(blocker, repo, listedAs))
    },
    blockerLists: (refs) =>
      repositoryBatch<string[] | null>(
        refs,
        `issue`,
        `repository { nameWithOwner } blockedBy(first: 100) {
          totalCount pageInfo { hasNextPage } nodes { number state repository { nameWithOwner } }
        }`,
        (raw, ref) => {
          const issue = BlockerList(raw)
          if (issue instanceof type.errors) return issue
          const { nodes, pageInfo, totalCount } = issue.blockedBy
          if (pageInfo.hasNextPage || nodes.length !== totalCount) return null
          return nodes.filter((node) => node.state === `OPEN`).map((node) =>
            underRepo(
              `${node.repository.nameWithOwner}#${node.number}`,
              repoOf(ref),
              issue.repository.nameWithOwner,
            )
          )
        },
      ),
    async parent(ref) {
      const [repo, n] = parts(ref)
      return await gh([`api`, `repos/${repo}/issues/${n}/parent`], RestIssue).then(
        refOf,
        (error: Error) => {
          if (missing(error.message)) return null
          throw error
        },
      )
    },
    async isOpenIssue(ref) {
      const found = await gh(view(ref, `state,url`), NeedView)
      // `gh issue view` answers for a pull request too; only its URL tells them apart.
      return found.state === `OPEN` && found.url.includes(`/issues/`)
    },
    async isOpen(ref) {
      try {
        return (await gh(view(ref, `state`), State)).state === `OPEN`
      } catch {
        return true
      }
    },
    async labelledSince(ref, label) {
      const [repo, n] = parts(ref)
      const pages = await run(
        [
          `api`,
          `repos/${repo}/issues/${n}/timeline?per_page=100`,
          `--paginate`,
          `--jq`,
          labeledJq(label),
        ],
        Times,
        true,
      )
      // An unreadable time is passed over, as the old engine does; a fold takes any number of pages.
      return pages.flat().map((at) => Date.parse(at)).filter((at) => at > 0)
        .reduce((last, at) => Math.max(last, at), 0)
    },
    async waitingIssues(repo) {
      const issues = await openIssues(repo)
      return issues.slice(0, WAITING_ISSUES_LIMIT + 1)
        .map(({ milestone: _, ...issue }) => issue)
    },
    waitingPull(ref) {
      const [repo, n] = parts(ref)
      return gh([`pr`, `view`, n, `-R`, repo, `--json`, WAITING_PR_FIELDS], WaitingPull)
    },
    async waitingPulls(repo) {
      const args = [
        `pr`,
        `list`,
        `-R`,
        repo,
        `--state`,
        `open`,
        `--limit`,
        String(WAITING_PULLS_LIMIT + 1),
        `--json`,
        WAITING_PR_FIELDS,
      ]
      const shape = WaitingPull.array()
      try {
        return await gh(args, shape)
      } catch (error) {
        if (!(error instanceof GatewayError)) throw error
        await wait(5000)
        return gh(args, shape)
      }
    },
    ownOpenPulls: (owner) =>
      gh(
        [
          `search`,
          `prs`,
          ...install().checkouts.size ? [] : [`--owner`, owner],
          `--author`,
          owner,
          `--state`,
          `open`,
          // GitHub search lists at most 1,000; the owner has had more than 100 open at once.
          `--limit`,
          String(OPEN_PULLS_MAX),
          `--json`,
          `number,repository,url`,
        ],
        SearchedPull.array(),
      ),
    repoName,
    defaultBranch,
    async defaultTip(repo) {
      const { data } = await gh(graphqlArgs(DEFAULT_TIP_QUERY, repo), DefaultTip)
      const { name: branch, target } = data.repository.defaultBranchRef
      return { branch, oid: target.oid }
    },
    async defaultTips(repos) {
      const refs = new Map(repos.map((repo) => [`${repo}#1`, repo]))
      const tips = await repositoryBatch(
        [...refs.keys()],
        `defaultBranchRef`,
        TIP_FIELDS,
        (raw) => {
          const ref = DefaultBranchRef(raw)
          return ref instanceof type.errors ? ref : { branch: ref.name, oid: ref.target.oid }
        },
      )
      return new Map([...tips].map(([ref, tip]) => [refs.get(ref)!, tip]))
    },
    repoIdentity,
    gateView(ref) {
      const [repo, n] = parts(ref)
      return gh([`pr`, `view`, n, `-R`, repo, `--json`, GATE_PR_FIELDS], GateView)
    },
    gateViews: (refs) =>
      pullBatch<GateView | null>(refs, GATE_FIELDS, (raw) => {
        const node = GateNode(raw)
        if (node instanceof type.errors) return node
        const { comments, closingIssuesReferences } = node
        if (
          comments.pageInfo.hasPreviousPage || closingIssuesReferences.pageInfo.hasNextPage
        ) return null
        return GateView({
          ...node,
          author: user(node.author),
          comments: comments.nodes.map(({ author, ...comment }) => ({
            ...comment,
            author: user(author),
          })),
          closingIssuesReferences: closingIssuesReferences.nodes,
        })
      }),
    prStates: (refs) =>
      pullBatch<PrState>(refs, `state`, (raw) => {
        const node = PrStateView(raw)
        return node instanceof type.errors ? node : node.state.toLowerCase() as PrState
      }),
    prHeads: (refs) =>
      pullBatch<PrHead>(refs, HEAD_FIELDS, (raw) => {
        const node = PrHeadNode(raw)
        if (node instanceof type.errors) return node
        const { committedDate } = node.headCommit.nodes[0].commit
        const state = node.state.toLowerCase() as PrState
        return { state, head: node.headRefOid, committedAt: committedDate }
      }),
    async closes(ref) {
      const [repo, n] = parts(ref)
      const key = ref.toLowerCase()
      if (issues.has(key)) return []
      // `gh pr view` fails on an issue's number, so the URL tells the kind first: `gh issue view`
      // answers for both.
      const { url } = await gh(view(ref, `url`), IssueUrl)
      if (!url.includes(`/pull/`)) {
        if (issues.size >= MAX_KNOWN_ISSUES) issues.clear()
        issues.add(key)
        return []
      }
      const pr = await gh(
        [`pr`, `view`, n, `-R`, repo, `--json`, `closingIssuesReferences`],
        Closing,
      )
      return (pr.closingIssuesReferences ?? []).map((closed) =>
        `${closed.repository.owner.login}/${closed.repository.name}#${closed.number}`
      )
    },
    async blockerStates(refs) {
      const asked = refs.flatMap((ref) => {
        try {
          const pair = parts(ref)
          // GraphQL's `Int` is 32-bit: a larger number would fail the whole query.
          if (Number(pair[1]) > GRAPHQL_INT_MAX) return []
          return [{ key: ref.toLowerCase(), pair }]
        } catch {
          return []
        }
      })
      const states = new Map<string, BlockerState>()
      if (asked.length === 0) return states
      const query = blockerQuery(asked.map(({ pair }) => pair))
      const argv = [`gh`, `api`, `graphql`, `-f`, `query=${query}`]
      const out = await exec(argv, { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
      // A blocker GitHub cannot find makes `gh` exit non-zero, with the others still in `data`.
      let answer: typeof BlockerNodes.infer | type.errors
      try {
        answer = BlockerNodes(JSON.parse(out.stdout))
      } catch {
        throw ghFailed(`gh api graphql`, out)
      }
      if (answer instanceof type.errors) {
        throw new Error(
          `gh api graphql answered an unexpected shape: ${answer.summary.slice(0, 300)}`,
        )
      }
      for (const [index, { key }] of asked.entries()) {
        const node = answer.data[`b${index}`]?.issueOrPullRequest
        if (!node?.state) continue
        const state: BlockerState = { open: node.state === `OPEN`, title: node.title ?? null }
        if (node.closedAt) state.closedAt = node.closedAt
        if (node.updatedAt) state.updatedAt = node.updatedAt
        const issues = node.closingIssuesReferences?.nodes
        if (
          issues?.length === 1 && node.isCrossRepository === false &&
          byOwner(user(node.author ?? null)?.login ?? null)
        ) {
          state.closes = `${issues[0].repository.nameWithOwner}#${issues[0].number}`
        }
        if (node.labels) state.labels = node.labels.nodes.map(({ name }) => name)
        states.set(key, state)
      }
      return states
    },
    async issueState(ref) {
      const [repo, n] = parts(ref)
      const text = await optionalText(`gh api`, `repos/${repo}/issues/${n}`, `--jq`, `.state`)
      if (text === null) return `gone`
      const state = text.trim()
      if (state === `open` || state === `closed`) return state
      throw new Error(`gh api answered the state "${state.slice(0, 40)}"`)
    },
    async prState(ref) {
      const [repo, n] = parts(ref)
      const { state } = await gh([`pr`, `view`, n, `-R`, repo, `--json`, `state`], PrStateView)
      return state.toLowerCase() as PrState
    },
    async mergedReferences(ref) {
      const [repo, n] = parts(ref)
      const args = graphqlArgs(REFERENCES_QUERY, repo, `-F`, `number=${n}`)
      const { data } = await gh(args, References)
      // Only the owner's own work in his own repository: anyone can reference an issue.
      const merged = data.repository.issue.timelineItems.nodes.flatMap(({ source }) =>
        source?.merged && source.number && source.repository &&
          byOwner(source.author?.login ?? null)
          ? [`${source.repository.nameWithOwner}#${source.number}`]
          : []
      )
      return [...new Set(merged)].filter(isOwnRef).sort()
    },
    async ownerChanges(ref) {
      const [repo, n] = parts(ref)
      const args = graphqlArgs(OWNER_CHANGES_QUERY, repo, `-F`, `number=${n}`)
      const { data } = await gh(args, OwnerChangesView)
      const { lastEditedAt, editor, comments, events } = data.repository.issue
      const his = (actor: typeof Login.infer, at: string | null) =>
        byOwner(actor?.login ?? null) && at !== null ? [at] : []
      // GitHub writes every time in one form, so they sort as text.
      const newest = (times: string[]) => times.sort().at(-1) ?? null
      return {
        edited: newest([
          ...his(editor, lastEditedAt),
          ...events.nodes.flatMap((event) =>
            event.blockingIssue === undefined ? his(event.actor, event.createdAt) : []
          ),
        ]),
        removed: events.nodes.flatMap(({ actor, createdAt, blockingIssue }) =>
          blockingIssue
            ? [{
              ref: `${blockingIssue.repository.nameWithOwner}#${blockingIssue.number}`,
              at: createdAt,
              owner: byOwner(actor?.login ?? null),
            }]
            : []
        ),
        commented: newest(comments.nodes.flatMap((comment) => [
          ...his(comment.author, comment.createdAt),
          ...his(comment.editor, comment.lastEditedAt),
        ])),
      }
    },
    async labelHistory(ref) {
      const [repo, n] = parts(ref)
      const args = graphqlArgs(LABEL_HISTORY_QUERY, repo, `-F`, `number=${n}`)
      const { data } = await gh(args, LabelHistory)
      return data.repository.issue.timelineItems.nodes.flatMap((node): HistoryEntry[] => {
        if (!node.createdAt) return []
        if (node.__typename === `UnlabeledEvent` && node.label) {
          return [{ kind: `unlabeled`, at: node.createdAt, label: node.label.name }]
        }
        if (node.__typename === `IssueComment` && node.body !== undefined) {
          const author = node.author?.login ?? null
          return [{ kind: `comment`, at: node.createdAt, author, body: node.body }]
        }
        return []
      })
    },
    async claimActivity(ref) {
      const [repo, n] = parts(ref)
      const args = graphqlArgs(CLAIM_ACTIVITY_QUERY, repo, `-F`, `number=${n}`)
      const { data } = await gh(args, ClaimActivityAnswer)
      const { issue } = data.repository
      const closing = (issue.closedByPullRequestsReferences?.nodes ?? []).map((pr) => ({
        ref: `${pr.repository.nameWithOwner}#${pr.number}`,
        ...(pr.isCrossRepository === false && pr.headRefName && { head: pr.headRefName }),
        open: pr.state === `OPEN`,
        author: pr.author?.login ?? null,
        updatedAt: pr.updatedAt,
        createdAt: pr.createdAt,
      }))
      const activity: ClaimActivity = { comments: [], pulls: [], closing }
      for (const { createdAt, body, author, source } of issue.timelineItems.nodes) {
        if (createdAt !== undefined && body !== undefined) {
          activity.comments.push({ at: createdAt, author: author?.login ?? null, body })
        }
        // An issue source has no state.
        if (source?.state) {
          const committedAt = source.commits?.nodes[0]?.commit.committedDate ?? null
          activity.pulls.push({
            open: source.state === `OPEN`,
            author: source.author?.login ?? null,
            committedAt,
          })
        }
      }
      return activity
    },
    async mergeSnapshots(refs) {
      const snapshots = new Map<string, typeof MergeSnapshot.infer>()
      const pages = []
      for (let i = 0; i < refs.length; i += SNAPSHOT_PAGE) {
        pages.push(refs.slice(i, i + SNAPSHOT_PAGE))
      }
      const read = (page: readonly string[]) =>
        pullBatch(page, SNAPSHOT_FIELDS, (raw) => MergeSnapshot(raw))
      for await (const [, result] of readRepos(pages, read)) {
        if (result.status === `rejected`) continue
        for (const [ref, pull] of result.value) {
          if (pull instanceof Error || pull.number !== Number(parts(ref)[1])) continue
          snapshots.set(ref, pull)
        }
      }
      return snapshots
    },
    async pullBase(ref) {
      const [repo, n] = parts(ref)
      const args = graphqlArgs(PULL_BASE_QUERY, repo, `-F`, `number=${n}`)
      const { repository } = (await gh(args, PullBase)).data
      return {
        main: repository.defaultBranchRef.name,
        changedAt: repository.pullRequest.timelineItems.nodes[0]?.createdAt ?? null,
      }
    },
    async mergeView(ref) {
      const [repo, n] = parts(ref)
      const view = await gh([`pr`, `view`, n, `-R`, repo, `--json`, MERGE_PR_FIELDS], MergeView)
      return { ...view, mergeable: await restMergeable(repo, n, view.mergeable) }
    },
    async bumpView(ref) {
      const [repo, n] = parts(ref)
      const view = await gh([`pr`, `view`, n, `-R`, repo, `--json`, BUMP_PR_FIELDS], BumpView)
      // A merged or closed bump PR never merges again, so its UNKNOWN costs no REST read.
      if (view.state !== `OPEN`) return view
      return { ...view, mergeable: await restMergeable(repo, n, view.mergeable) }
    },
    async pullFiles(ref) {
      try {
        const [repo, n] = parts(ref)
        const { files } = await gh([`pr`, `view`, n, `-R`, repo, `--json`, `files`], PullFiles)
        return files.map((file) => file.path)
      } catch {
        return null
      }
    },
    async mainCommits(repo) {
      const { data } = await gh(graphqlArgs(MAIN_QUERY, repo), MainHistory)
      const commits: MainCommit[] = []
      for (
        const commit of firstParentChain(data.repository.defaultBranchRef.target.history.nodes)
      ) {
        const first = commit.statusCheckRollup?.contexts
        const nodes = first ? [...first.nodes] : []
        let page = first?.pageInfo
        for (let read = 1; page?.hasNextPage; read++) {
          const at = `main commit ${commit.oid.slice(0, 7)}`
          if (read >= MAX_CONTEXT_PAGES) {
            throw new Error(`${at} has more than ${MAX_CONTEXT_PAGES * 100} checks`)
          }
          if (!page.endCursor) throw new Error(`${at} claims more checks but gives no cursor`)
          const { data: more } = await gh(
            graphqlArgs(
              CONTEXTS_QUERY,
              repo,
              `-f`,
              `oid=${commit.oid}`,
              `-f`,
              `after=${page.endCursor}`,
            ),
            MoreContexts,
          )
          const { contexts } = more.repository.object.statusCheckRollup
          nodes.push(...contexts.nodes)
          page = contexts.pageInfo
        }
        // The hourly updater owns these failures and files its own repair. A red
        // release candidate must never hold PRs, including under the old repo name.
        const kept = nodes.filter((node) =>
          !(isRepo(repo, issuemillRepo()) &&
            /^ci\/woodpecker\/manual\/(?:ci(?:-browser)?|e2e-nightly(?:\/\d+)?)$/.test(
              node.context ?? ``,
            )) &&
          !PR_EVENTS.includes(node.checkSuite?.workflowRun?.event ?? ``)
        )
        commits.push({
          oid: commit.oid,
          ...(commit.committedDate ? { committedAt: commit.committedDate } : {}),
          state: kept.length === nodes.length
            ? commit.statusCheckRollup?.state ?? null
            : combinedState(kept.map(checkState)),
          contexts: kept.flatMap((node) => {
            const context = node.context ?? node.name
            const state = checkState(node)
            const targetUrl = node.targetUrl ?? node.detailsUrl ?? null
            return context && state ? [{ context, state, targetUrl }] : []
          }),
        })
      }
      return commits
    },
    async mainFile(repo, path, ref) {
      const [checked] = parts(`${repo}#1`)
      if (!FILE_PATH.test(path) || path.split(`/`).some((name) => /^\.+$/.test(name))) {
        throw new Error(`${path.slice(0, 120)} is no file path`)
      }
      if (ref !== undefined && !/^[0-9a-f]{40}$/.test(ref)) {
        throw new Error(`${ref.slice(0, 120)} is no commit id`)
      }
      const at = ref === undefined ? `` : `?ref=${ref}`
      return optionalText(`gh api`, `repos/${checked}/contents/${path}${at}`, `-H`, RAW_FILE)
    },
    dropWip(ref, title) {
      const [repo, n] = parts(ref)
      return write([`pr`, `edit`, n, `--repo`, repo, `--title`, title])
    },
    async rerunFailed(repo, run) {
      const [checked] = parts(`${repo}#1`)
      if (!/^\d{1,20}$/.test(run)) throw new Error(`${run.slice(0, 40)} is no run id`)
      await write([`run`, `rerun`, run, `--repo`, checked, `--failed`])
    },
    async stepIssues(ref) {
      const [repo, n] = parts(ref)
      const listedAs = await currentName(repo)
      // A renamed repository's bodies hold either name.
      const names = listedAs === repo ? `"${ref}"` : `"${listedAs}#${n}" OR "${ref}"`
      return await gh(
        [
          `issue`,
          `list`,
          `-R`,
          listedAs,
          `--state`,
          `all`,
          `--search`,
          `${names} in:body`,
          `--limit`,
          `100`,
          `--json`,
          STEP_HIT_FIELDS,
        ],
        StepHit.array(),
      )
    },
    closeIssue(ref, body) {
      const [repo, n] = parts(ref)
      const args = [`issue`, `close`, n, `-R`, repo, `--reason`, `completed`]
      if (body !== undefined) args.push(`--comment`, body)
      return write(args)
    },
    async openIssueByTitle(repo, prefix, author) {
      const [checked] = parts(`${repo}#1`)
      const found = await gh(
        [
          `issue`,
          `list`,
          `-R`,
          await currentName(checked),
          `--state`,
          `open`,
          `--author`,
          author,
          `--search`,
          `"${prefix}" in:title`,
          `--limit`,
          `100`,
          `--json`,
          TITLED_FIELDS,
        ],
        Titled.array(),
      )
      const hit = found
        .filter((issue) => issue.title.startsWith(prefix) && issue.author?.login === author)
        .sort((a, b) => b.number - a.number)[0]
      return hit ? `${checked}#${hit.number}` : null
    },
    async openIssueTexts(repo, test) {
      const [checked] = parts(`${repo}#1`)
      const list = [`issue`, `list`, `-R`, checked, `--state`, `open`, `--author`, install().owner]
      list.push(`--limit`, `101`)
      if (test !== undefined) {
        // A CI log must not end the quoted phrase or add search qualifiers, so the name is cut at
        // each character that could and only its longest usable part is searched.
        const phrase = test.split(/["\\\p{Cc}]+/u).map((part) => part.trim())
          .filter((part) => part.length <= 200 && /[\p{L}\p{N}]/u.test(part))
          .sort((a, b) => b.length - a.length)[0]
        if (!phrase) throw new Error(`cannot safely search older issues by failing test name`)
        list[3] = await currentName(checked) // The value of `-R`.
        list.push(`--search`, `"${phrase}" in:title,body`)
      }
      return (await gh([...list, `--json`, `number,title,body,author`], Texted.array()))
        .map(texted)
    },
    async closedIssueTexts(repo, prefix, author) {
      const [checked] = parts(`${repo}#1`)
      return (await gh(
        [
          `issue`,
          `list`,
          `-R`,
          await currentName(checked),
          `--state`,
          `closed`,
          `--author`,
          author,
          `--search`,
          `"${prefix}" in:title sort:created-desc`,
          `--limit`,
          `30`,
          `--json`,
          `number,title,body,author,closedAt`,
        ],
        Texted.array(),
      )).map(texted)
    },
    async issueText(ref) {
      return texted(await gh(view(ref, `number,title,body,author,closedAt`), Texted))
    },
    async mergedPullTexts(repo) {
      const [checked] = parts(`${repo}#1`)
      const list = [`pr`, `list`, `-R`, checked, `--state`, `merged`, `--limit`, `50`]
      return (await gh(
        [...list, `--json`, `number,title,body,author,mergedAt,mergeCommit`],
        Texted.array(),
      ))
        .map(texted)
    },
    async createIssue(repo, title, body, labels) {
      const [checked] = parts(`${repo}#1`)
      const create = [`issue`, `create`, `-R`, checked, `--title`, title, `--body`, body]
      const run = (args: string[]) =>
        exec([`gh`, ...args], { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
      const withLabels = [...create, ...labels.flatMap((label) => [`--label`, label])]
      let out = await run(withLabels)
      if (!out.success && labels.length > 0 && /label/i.test(out.stderr)) {
        // An existing label makes its `label create` fail, which is fine; none is overwritten.
        for (const label of labels) {
          await run([`label`, `create`, label, `-R`, checked, ...LABEL_LOOKS[label] ?? []])
        }
        out = await run(withLabels)
        if (!out.success && /label/i.test(out.stderr)) {
          const withoutOrigin = labels.filter((label) => !label.startsWith(`origin-`))
          if (withoutOrigin.length !== labels.length && withoutOrigin.length > 0) {
            out = await run([...create, ...withoutOrigin.flatMap((label) => [`--label`, label])])
          }
          if (!out.success && /label/i.test(out.stderr)) out = await run(create)
        }
      }
      if (!out.success) {
        throw ghFailed(`gh issue create`, out)
      }
      const number = /\/issues\/(\d+)\s*$/.exec(out.stdout)?.[1]
      if (!number) throw new Error(`gh issue create printed no issue address`)
      return `${checked}#${number}`
    },
    async ensureLabels(repo, labels) {
      const [checked] = parts(`${repo}#1`)
      for (const label of labels) {
        try {
          await exec(
            [`gh`, `label`, `create`, label, `-R`, checked, ...LABEL_LOOKS[label] ?? []],
            { signal: AbortSignal.timeout(GH_TIMEOUT_MS) },
          )
        } catch {
          // Best-effort: existing labels or refused label creation never blocks a caller.
        }
      }
    },
    async addLabel(ref, label) {
      const [repo, n] = parts(ref)
      await write([`issue`, `edit`, n, `-R`, repo, `--add-label`, label])
    },
    async removeLabel(ref, label) {
      const [repo, n] = parts(ref)
      await write([`issue`, `edit`, n, `-R`, repo, `--remove-label`, label])
    },
    mergePull(ref, head, method = `squash`) {
      const [repo, n] = parts(ref)
      return write([
        `pr`,
        `merge`,
        n,
        `--repo`,
        repo,
        method === `merge` ? `--merge` : `--squash`,
        `--delete-branch`,
        `--match-head-commit`,
        head,
      ])
    },
    async allowsMergeCommit(repo) {
      const [checked] = parts(`${repo}#1`)
      const out = await exec(
        [`gh`, `api`, `repos/${checked}`, `--jq`, `.allow_merge_commit`],
        { signal: AbortSignal.timeout(GH_TIMEOUT_MS) },
      )
      if (!out.success) throw ghFailed(`gh api`, out)
      const value = out.stdout.trim()
      if (value === `true`) return true
      if (value === `false`) return false
      throw new Error(`gh api answered ${value.slice(0, 40)}`)
    },
    async deleteBranch(repo, branch) {
      const [checked] = parts(`${repo}#1`)
      if (!safeBranch(branch)) throw new Error(`${branch.slice(0, 120)} is no branch name`)
      if ([`main`, `master`].includes(branch)) {
        throw new Error(`deleteBranch refuses to delete ${branch}`)
      }
      const refPath = branch.split(`/`).map(encodeURIComponent).join(`/`)
      const out = await exec(
        [`gh`, `api`, `--method`, `DELETE`, `repos/${checked}/git/refs/heads/${refPath}`],
        { signal: AbortSignal.timeout(GH_TIMEOUT_MS) },
      )
      if (out.success || /\bHTTP (404|422)\b|Reference does not exist/i.test(out.stderr)) return
      throw ghFailed(`gh api delete branch`, out)
    },
    async openTrainPulls(repo) {
      const [checked] = parts(`${repo}#1`)
      const list = [`pr`, `list`, `-R`, checked, `--state`, `open`, `--limit`, `1000`]
      const found = await gh([...list, `--json`, TRAIN_PR_FIELDS], TrainPullRow.array())
      return found.filter((pull) =>
        pull.author?.login === install().owner && !pull.isCrossRepository &&
        pull.body?.includes(`<!-- issuemill-merge-train -->`) === true
      )
        .sort((a, b) => a.number - b.number)
        .map(({ number, title, headRefName, headRefOid }) => ({
          number,
          title,
          headRefName,
          headRefOid,
        }))
    },
    closePull(ref, body) {
      const [repo, n] = parts(ref)
      return write([`pr`, `close`, n, `--repo`, repo, `--comment`, body])
    },
    commentPull(ref, body) {
      const [repo, n] = parts(ref)
      return write([`pr`, `comment`, n, `--repo`, repo, `--body`, body])
    },
    async linkBlockedBy(ref, blocker) {
      const [repo, n] = parts(ref)
      const [blockerRepo, blockerN] = parts(blocker)
      const found = await gh([`api`, `repos/${blockerRepo}/issues/${blockerN}`], Blocker)
      const path = `repos/${repo}/issues/${n}/dependencies/blocked_by`
      const listed = await gh([`api`, `${path}?per_page=100`], LinkedIssue.array())
      if (!listed.some((issue) => issue.id === found.id)) {
        await write([`api`, `--method`, `POST`, path, `-F`, `issue_id=${found.id}`])
      }
      return { open: found.state === `open`, title: found.title ?? null }
    },
    async pendingChecks(text, known = new Map<string, boolean>(), stop) {
      const pulls = new Map(
        [...text.matchAll(PULL_REF)].map(([, repo, n]) =>
          [`https://github.com/${repo}/pull/${n}`, { repo, n }] as const
        ),
      )
      const refs = [...pulls].slice(0, PENDING_PULLS_MAX)
      const missing = refs.filter(([url]) => !known.has(url))
      const reads = readRepos(missing, async ([, { repo, n }]) => {
        if (stop?.aborted) return
        const deadline = AbortSignal.timeout(GH_TIMEOUT_MS)
        // `gh pr checks` exits non-zero while checks are pending, so its exit code says nothing.
        const out = await exec([`gh`, `pr`, `checks`, n, `--repo`, repo, `--json`, `bucket`], {
          signal: stop ? AbortSignal.any([stop, deadline]) : deadline,
        })
        const checks = Checks(out.stdout)
        if (checks instanceof type.errors) return
        return checks.some((check) => check.bucket === `pending`)
      })
      const held = new Set<string>()
      for await (const [[url], result] of reads) {
        if (stop?.aborted) {
          throw new DiagnosticError(`the dispatcher is stopping: pendingChecks interrupted`)
        }
        if (result.status === `rejected` && result.reason instanceof GraphQLLimit) held.add(url)
        if (result.status === `fulfilled` && result.value !== undefined) {
          known.set(url, result.value)
        }
      }
      return refs.flatMap(([url]) => known.get(url) || held.has(url) ? [url] : [])
    },
    async issueClosure(ref) {
      const [repo, n] = parts(ref)
      const text = await optionalText(`gh api`, `repos/${repo}/issues/${n}`, `--jq`, CLOSURE_JQ)
      if (text === null) return { state: `gone`, reason: null, labels: [] }
      const answer = Closure(text)
      if (answer instanceof type.errors) {
        throw new Error(`gh api answered the state "${text.trim().slice(0, 40)}"`)
      }
      return answer
    },
    async closingPulls(repo) {
      const pulls = new Map<number, ClosingPull>()
      const cursors = new Set<string>()
      let after: string | null = null
      let expected: number | undefined
      while (true) {
        const args = graphqlArgs(CLOSING_QUERY, repo)
        if (after) args.push(`-f`, `after=${after}`)
        const { data } = await gh(args, ClosingPage)
        const { nodes, pageInfo, totalCount } = data.repository.pullRequests
        expected ??= totalCount
        if (expected !== totalCount || nodes.length !== Math.min(100, expected - pulls.size)) {
          throw new Error(`inconsistent open PR count in ${repo}`)
        }
        for (const { number, author, closingIssuesReferences: issues } of nodes) {
          if (pulls.has(number)) throw new Error(`duplicate open PR ${repo}#${number}`)
          // Another author's PR never holds a merge, so its issue list cannot fail the read.
          if (user(author)?.login !== install().owner) {
            pulls.set(number, { number, author: user(author), closingIssuesReferences: [] })
            continue
          }
          const refs = new Set(
            issues.nodes.map(({ repository, number }) =>
              `${repository.owner.login}/${repository.name}#${number}`.toLowerCase()
            ),
          )
          if (
            issues.pageInfo.hasNextPage || issues.nodes.length !== issues.totalCount ||
            refs.size !== issues.totalCount
          ) {
            throw new Error(`incomplete closing issues for ${repo}#${number}`)
          }
          pulls.set(number, { number, author: user(author), closingIssuesReferences: issues.nodes })
        }
        if (pageInfo.hasNextPage !== (pulls.size < expected)) {
          throw new Error(`inconsistent open PR count in ${repo}`)
        }
        if (!pageInfo.hasNextPage) return [...pulls.values()]
        after = pageInfo.endCursor
        if (!after || cursors.has(after)) throw new Error(`invalid open PR cursor`)
        cursors.add(after)
      }
    },
    commentIssue(ref, body) {
      const [repo, n] = parts(ref)
      return write([`issue`, `comment`, n, `--repo`, repo, `--body`, body])
    },
    async issueWithMarker(repo, marker) {
      const [checked] = parts(`${repo}#1`)
      const id = UUID.exec(marker)?.[0]
      if (!id) throw new Error(`the marker holds no UUID`)
      const list = [`issue`, `list`, `-R`, await currentName(checked), `--state`, `all`]
      const marked = async (which: string[]) =>
        (await gh([...list, ...which, `--json`, STEP_HIT_FIELDS], StepHit.array())).find((issue) =>
          issue.author?.login === install().owner && issue.body?.includes(marker)
        )
      // The search index lags behind a create, so the newest issues are listed first.
      const hit = await marked([`--limit`, `100`]) ??
        await marked([`--search`, `"${id}" in:body`])
      return hit ? `${checked}#${hit.number}` : null
    },
    async pullsOnBranch(repo, branch) {
      const [checked] = parts(`${repo}#1`)
      if (!safeBranch(branch)) throw new Error(`${branch.slice(0, 120)} is no branch name`)
      const found = await gh(
        [
          `pr`,
          `list`,
          `-R`,
          checked,
          `--head`,
          branch,
          `--state`,
          `all`,
          `--limit`,
          `100`,
          `--json`,
          BRANCH_PR_FIELDS,
        ],
        BranchPullRow.array(),
      )
      return found.filter((pull) => !pull.isCrossRepository)
        .map(({ number, headRefOid, state }) => ({
          number,
          headRefOid,
          state: state.toLowerCase() as PrState,
        }))
    },
    async openPullsTitled(repo, title) {
      const [checked] = parts(`${repo}#1`)
      const list = [`pr`, `list`, `-R`, checked, `--base`, `main`, `--state`, `open`]
      const found = await gh(
        [...list, `--limit`, `1000`, `--json`, TITLED_PR_FIELDS],
        TitledPullRow.array(),
      )
      return found.filter((pull) =>
        (typeof title === `string` ? isTitled(pull.title, title) : title.test(pull.title)) &&
        pull.author?.login === install().owner &&
        !pull.isCrossRepository
      )
        .sort((a, b) => a.number - b.number)
        .map(({ number, title, headRefName, headRefOid }) => ({
          number,
          title,
          headRefName,
          headRefOid,
        }))
    },
    async overlaps(repo, tip, head) {
      const [checked] = parts(`${repo}#1`)
      const sha = /^[0-9a-f]{40}$/
      if (!sha.test(tip) || !sha.test(head)) throw new Error(`expected commit shas`)
      // GitHub lists what the second commit changed since the merge base of the two.
      const paths = async (from: string, to: string) => {
        const files = await gh(
          [`api`, `repos/${checked}/compare/${from}...${to}`, `--jq`, `.files`],
          type({ filename: `string`, "previous_filename?": `string` }).array(),
        )
        // GitHub may truncate either side at 300. Refresh the branch to get a new baseline.
        if (files.length >= 300) return null
        return files.flatMap((file) =>
          file.previous_filename ? [file.filename, file.previous_filename] : [file.filename]
        )
      }
      const compare = async () => {
        const [landed, changed] = await Promise.all([paths(head, tip), paths(tip, head)])
        if (landed?.length === 0) return false
        if (!landed || !changed) return true
        const onMain = new Set(landed)
        return changed.some((path) => !path.endsWith(`.md`) && onMain.has(path))
      }
      // Two commits compare the same for ever, and a pull request that waits asks in every pass.
      const key = `${checked} ${tip} ${head}`
      const known = overlapping.get(key)
      if (known) return known
      if (overlapping.size >= MAX_OVERLAPS) overlapping.clear()
      const answer = compare()
      overlapping.set(key, answer)
      answer.catch(() => overlapping.delete(key))
      return answer
    },
    async migrationsGained(repo, base, head, expectedTip) {
      const { tip, fork, read } = await sinceFork(repo, base, head)
      if (expectedTip && tip !== expectedTip) {
        throw new Error(`main moved during the file comparison`)
      }
      if (tip === fork) return []
      const migrations = async (at: string) => {
        // `jq` only shortens the answer: the folder rule is applied here.
        const out = await read(
          `git/trees/${at}?recursive=1`,
          `.truncated, (.tree[].path | select(endswith(".sql")))`,
        )
        if (!out.success) throw ghFailed(`gh api git/trees`, out)
        const [truncated, ...paths] = out.stdout.split(`\n`)
        // A cut list could miss a migration, and a miss would let the merge through.
        if (truncated !== `false`) throw new Error(`gh api git/trees answered a truncated list`)
        return paths.filter((path) => /(^|\/)migrations\/[^/]+\.sql$/.test(path))
      }
      const old = new Set(await migrations(fork))
      const added = async (at: string) => (await migrations(at)).filter((path) => !old.has(path))
      const mine = await added(head)
      if (mine.length === 0) return []
      return await overlappingMigrations(
        { commit: head, paths: mine },
        { commit: tip, paths: await added(tip) },
        async (commit, path) => {
          const file = path.split(`/`).map(encodeURIComponent).join(`/`)
          const url = `repos/${repo}/contents/${file}?ref=${commit}`
          const out = await apiText(url, `-H`, RAW_FILE)
          if (!out.success) throw ghFailed(`gh api contents`, out)
          return out.stdout
        },
      )
    },
    async workflowsGained(repo, base, head) {
      const { tip, fork, read } = await sinceFork(repo, base, head)
      if (tip === fork) return []
      const workflows = async (at: string) => {
        const out = await read(`contents/.github/workflows?ref=${at}`, `.[].path`)
        if (out.success) return out.stdout.split(`\n`).filter((path) => /\.ya?ml$/.test(path))
        if (/\bHTTP 404\b/.test(out.stderr)) return []
        throw ghFailed(`gh api contents`, out)
      }
      const old = new Set(await workflows(fork))
      return (await workflows(tip)).filter((path) => !old.has(path))
    },
    async tagContains(repo, tag, commit) {
      const [checked] = parts(`${repo}#1`)
      // `#` would end the API path, so the compare would read the tag alone.
      if (!safeBranch(tag) || tag.includes(`#`)) {
        throw new Error(`${tag.slice(0, 120)} is no tag name`)
      }
      if (!/^[0-9a-f]{40}$/.test(commit)) {
        throw new Error(`${commit.slice(0, 40)} is no commit sha`)
      }
      const text = await optionalText(
        `gh api compare`,
        `repos/${checked}/compare/${tag}...${commit}`,
        `--jq`,
        `.status`,
      )
      if (text === null) return null
      const status = text.trim()
      if (status === `identical` || status === `behind`) return true
      if (status === `ahead` || status === `diverged`) return false
      throw new Error(`gh api compare answered ${status.slice(0, 40)}`)
    },
    async commitsBehind(repo, commit) {
      const [checked] = parts(`${repo}#1`)
      if (!/^[0-9a-f]{40}$/.test(commit)) {
        throw new Error(`${commit.slice(0, 40)} is no commit sha`)
      }
      const text = await optionalText(
        `gh api compare`,
        `repos/${checked}/compare/${commit}...HEAD`,
        `--jq`,
        `.ahead_by`,
      )
      if (text === null) return null
      const count = text.trim()
      if (!/^\d{1,9}$/.test(count)) {
        throw new Error(`gh api compare answered ${count.slice(0, 40)}`)
      }
      return Number(count)
    },
    async branchTip(repo, branch) {
      const [checked] = parts(`${repo}#1`)
      if (!safeBranch(branch) || branch.includes(`#`) || branch.includes(`?`)) {
        throw new Error(`${branch.slice(0, 120)} is no branch name`)
      }
      const refPath = branch.split(`/`).map(encodeURIComponent).join(`/`)
      const text = await optionalText(
        `gh api git/ref`,
        `repos/${checked}/git/ref/heads/${refPath}`,
        `--jq`,
        `.object.sha`,
      )
      if (text === null) return null
      const oid = text.trim()
      if (!/^[0-9a-f]{40}$/.test(oid)) {
        throw new Error(`gh api git/ref answered ${oid.slice(0, 40)}`)
      }
      return oid
    },
    async compareCommits(repo, base, head) {
      const [checked] = parts(`${repo}#1`)
      const validRef = (ref: string) =>
        /^[0-9a-f]{40}$/.test(ref) || (safeBranch(ref) && !ref.includes(`#`) && !ref.includes(`?`))
      for (const ref of [base, head]) {
        if (!validRef(ref)) throw new Error(`${ref.slice(0, 120)} is no branch name or commit sha`)
      }
      const enc = (ref: string) => ref.split(`/`).map(encodeURIComponent).join(`/`)
      const commits: CompareCommit[] = []
      let total = 0
      for (let page = 1; page <= COMPARE_PAGES_MAX; page++) {
        const path = `repos/${checked}/compare/${enc(base)}...${
          enc(head)
        }?per_page=${COMPARE_PER_PAGE}&page=${page}`
        const out = await apiText(path)
        if (!out.success) {
          if (page === 1 && missing(out.stderr)) return null
          throw ghFailed(`gh api compare`, out)
        }
        let data: unknown
        try {
          data = JSON.parse(out.stdout)
        } catch {
          throw new Error(`gh api compare printed no JSON`)
        }
        const checkedPage = ComparePage(data)
        if (checkedPage instanceof type.errors) {
          throw new Error(
            `gh api compare answered an unexpected shape: ${checkedPage.summary.slice(0, 300)}`,
          )
        }
        if (page === 1) total = checkedPage.total_commits
        for (const item of checkedPage.commits) {
          commits.push({ sha: item.sha, message: item.commit.message })
        }
        if (commits.length >= total || checkedPage.commits.length === 0) break
      }
      if (commits.length < total) {
        throw new Error(
          `gh api compare truncated ${checked} ${base}...${head}: got ${commits.length} of ${total} commits`,
        )
      }
      return commits
    },
    async allOpenIssueTexts(repo) {
      const [checked] = parts(`${repo}#1`)
      const list = [`issue`, `list`, `-R`, checked, `--state`, `open`, `--author`, install().owner]
      list.push(`--limit`, `${ALL_OPEN_MAX}`, `--json`, `number,title,body,author,labels`)
      return (await gh(list, Texted.array())).map((item) => ({
        ...texted(item),
        ...(item.labels && { labels: item.labels.map((label) => label.name) }),
      }))
    },
    async ownIssueThreads(repo) {
      const [checked] = parts(`${repo}#1`)
      const { owner } = install()
      const list = [`issue`, `list`, `-R`, checked, `--state`, `open`, `--author`, owner]
      list.push(`--limit`, `${ALL_OPEN_MAX}`, `--json`, THREAD_FIELDS)
      const byOwner = (item: { author: typeof Login.infer }) => item.author?.login === owner
      return (await gh(list, Thread.array())).filter(byOwner).map((item) => ({
        issue: `${checked}#${item.number}`,
        title: item.title,
        body: item.body,
        labels: item.labels.map((label) => label.name),
        milestone: item.milestone?.title ?? null,
        comments: item.comments.filter(byOwner).map((comment) => comment.body),
      }))
    },
    renameIssue(ref, title) {
      const [repo, n] = parts(ref)
      return write([`issue`, `edit`, n, `-R`, repo, `--title`, title])
    },
    async createPull(repo, base, head, title, body) {
      const [checked] = parts(`${repo}#1`)
      const bad = [base, head].find((branch) => !safeBranch(branch))
      if (bad !== undefined) throw new Error(`${bad.slice(0, 120)} is no branch name`)
      const argv = [`gh`, `pr`, `create`, `-R`, checked, `--base`, base, `--head`, head]
      const out = await exec([...argv, `--title`, title, `--body`, body], {
        signal: AbortSignal.timeout(GH_TIMEOUT_MS),
      })
      if (!out.success) throw ghFailed(`gh pr create`, out)
      const number = /\/pull\/(\d+)\s*$/.exec(out.stdout)?.[1]
      if (!number) throw new Error(`gh pr create printed no pull request address`)
      return `${checked}#${number}`
    },
    redeliverPull(ref, head) {
      const [repo, n] = parts(ref)
      return redeliver(repo, {
        listed: (d) => d.event === `pull_request` && PIPELINE_ACTIONS.includes(d.action ?? ``),
        jq: DELIVERY_PULL_JQ,
        wanted: `${n} ${head}`,
      })
    },
    redeliverMain(repo, head) {
      const [checked] = parts(`${repo}#1`)
      const listed = (d: typeof Delivery.infer) => d.event === `push`
      return redeliver(checked, { listed, jq: DELIVERY_MAIN_JQ, wanted: `true ${head}` })
    },
    redeliverTag(repo, tag, commit) {
      const [checked] = parts(`${repo}#1`)
      const listed = (d: typeof Delivery.infer) => d.event === `push`
      const wanted = `refs/tags/${tag} ${commit}`
      return redeliver(checked, { listed, jq: DELIVERY_TAG_JQ, wanted })
    },
    async triggerPipeline(ref, head) {
      const [repo, n] = parts(ref)
      if (!/^[0-9a-f]{40}$/.test(head)) throw new Error(`${head.slice(0, 40)} is no commit sha`)
      const path = `repos/${repo}/pulls/${n}`
      const api = async (args: string[]) => {
        const out = await exec([`gh`, `api`, ...args], {
          signal: AbortSignal.timeout(GH_TIMEOUT_MS),
        })
        if (out.success) return out.stdout
        const code = /HTTP \d{3}/.exec(out.stderr)?.[0]
        throw new Error(`gh api ${path} failed${code ? ` (${code})` : ``}`)
      }
      const body = (await api([path, `--jq`, PULL_BODY_JQ])).replace(/\n$/, ``)
      const marker = `<!-- ci-trigger ${head} -->`
      const rest = body.replace(CI_TRIGGER, ``)
      const next = body.includes(marker) ? rest : rest ? `${rest}\n\n${marker}` : marker
      await api([`--method`, `PATCH`, path, `-f`, `body=${next}`])
    },
    async postStatus(repo, sha, { state, context, targetUrl, description }) {
      const [checked] = parts(`${repo}#1`)
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${sha.slice(0, 40)} is no commit sha`)
      await write([
        `api`,
        `repos/${checked}/statuses/${sha}`,
        `--method`,
        `POST`,
        `-f`,
        `state=${state}`,
        `-f`,
        `context=${context}`,
        `-f`,
        `target_url=${targetUrl}`,
        `-f`,
        `description=${description}`,
      ])
    },
  }
}
