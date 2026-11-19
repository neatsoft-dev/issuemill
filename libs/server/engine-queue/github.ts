/**
 * What the queue reads from GitHub, through the `gh` CLI behind an injected {@link Exec} port.
 * Every answer is checked with arktype before it is used: a reply that is no JSON or has the wrong
 * shape throws, naming the command. Nothing here writes to GitHub.
 *
 * @module
 */
import { type } from "arktype"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { ISSUE_REF } from "./refs.ts"

/** Runs one command; the tick's only way to start a process. */
export type Exec = (argv: string[], options: { signal: AbortSignal }) => Promise<RunCommandResult>

/** How long one `gh` call may take before it is killed. */
export const GH_TIMEOUT_MS = 60_000

/** The fields `gh issue list` and `gh issue view` read for an issue. */
const ISSUE_FIELDS = `number,title,labels,author,milestone,createdAt,updatedAt`

/** An open issue as `gh issue list --json <ISSUE_FIELDS>` gives it. */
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
})
export type Milestone = typeof Milestone.infer

const Comment = type({ author: type({ login: `string` }).or(`null`), body: `string` })

/** One issue with its state, body and comments, as `gh issue view` gives it. */
export const IssueView = Issue.and({
  state: `string`,
  body: `string`,
  comments: Comment.array(),
})
export type IssueView = typeof IssueView.infer

/** An issue as GitHub's REST API gives it, with the fields a relation needs. */
const RestIssue = type({ number: `number.integer > 0`, state: `string`, repository_url: `string` })

const NeedView = type({ state: `string`, url: `string` })
const State = type({ state: `string` })

/** An open pull request as `gh pr list` gives it: what it says, closes and commits. */
export const PullRequest = type({
  title: `string`,
  body: `string`,
  "closingIssuesReferences?": type({ number: `number.integer` }).array().or(`null`),
  "commits?": type({ committedDate: `string` }).array().or(`null`),
})
export type PullRequest = typeof PullRequest.infer

/** A login, or `null` for a deleted account. */
const Login = type({ login: `string` }).or(`null`)
/** A time GitHub wrote, which `Date.parse` reads. */
const Time = type(`string`).narrow((at) => !Number.isNaN(Date.parse(at)))

/** The fields the "Waiting on you" read takes of an issue (`WaitingIssue`). */
export const WAITING_ISSUE_FIELDS = `number,title,url,author,labels,body,createdAt,updatedAt`
/** The fields the "Waiting on you" read takes of a pull request (`WaitingPull`). */
export const WAITING_PR_FIELDS =
  `number,title,url,author,createdAt,updatedAt,statusCheckRollup,comments`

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
  /** Check runs carry a `conclusion`, commit statuses a `state`. */
  statusCheckRollup: type({ "conclusion?": `string | null`, "state?": `string | null` }).array()
    .or(`null`),
  comments: type({ author: Login, body: `string`, createdAt: Time }).array().or(`null`),
})
export type WaitingPull = typeof WaitingPull.infer

/** The fields the gate sweep takes of a pull request (`GateView`). */
export const GATE_PR_FIELDS = `author,headRefOid,comments,closingIssuesReferences,title,url`

/** An open pull request as `gh search prs --json number,repository,url` lists it. */
export const SearchedPull = type({
  number: `number.integer > 0`,
  repository: { nameWithOwner: `string` },
  url: `string`,
})
export type SearchedPull = typeof SearchedPull.infer

/** A pull request as the gate sweep reads it: its author, head, comments and what it closes. */
export const GateView = type({
  title: `string`,
  url: `string`,
  author: Login,
  headRefOid: `string`,
  comments: type({ author: Login, body: `string` }).array().or(`null`),
  closingIssuesReferences: type({
    number: `number.integer > 0`,
    repository: { name: `string`, owner: { login: `string` } },
  }).array().or(`null`),
})
export type GateView = typeof GateView.infer

/** The `--jq` filter that prints, per timeline page, when `in-progress` was added, as a list. */
const LABELED_JQ =
  `[.[] | select(.event == "labeled" and .label.name == "in-progress") | .created_at]`
const Times = type(`string[]`)

/** What `gh pr checks --json bucket` prints: anything else counts as no check running. */
const Checks = type(`string.json.parse`).to(type({ "bucket?": `unknown` }).array())

/** A pull request named in free text, as `owner/repo#n` or its GitHub URL: the old parser's. */
const PULL_REF = /(?:github\.com\/)?\b([\w.-]+\/[\w.-]+)(?:\/pull\/|#)(\d+)\b/g

/** The most pull requests one text costs a `gh` call each: a run's handoff is model-written. */
export const PENDING_PULLS_MAX = 20

/** `owner/repo#n` split, refusing a `.` or `..` name, which would walk another API path. */
function parts(ref: string): [repo: string, n: string] {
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

/** The issue reads the queue and the tick need. */
export interface GitHub {
  /** A repository's open issues, at most 1000. */
  listIssues(repo: string): Promise<Issue[]>
  /** A repository's open milestones, at most 100. */
  listMilestones(repo: string): Promise<Milestone[]>
  /** One issue with its state, body and comments. */
  viewIssue(ref: string): Promise<IssueView>
  /** The open issues GitHub lists as blocking `ref`, at most 100. */
  openBlockedBy(ref: string): Promise<string[]>
  /** `ref`'s parent issue, or `null` when it has none or GitHub could not say. */
  parent(ref: string): Promise<string | null>
  /** Whether `ref` is an open issue (not a pull request); `false` when GitHub could not say. */
  isOpenIssue(ref: string): Promise<boolean>
  /** Whether `gh issue view` shows `ref` as open; `true` when GitHub could not say. */
  isOpen(ref: string): Promise<boolean>
  /** A repository's open pull requests, at most 100. */
  openPullRequests(repo: string): Promise<PullRequest[]>
  /** When `ref` last got its `in-progress` label, in milliseconds; 0 when its timeline shows none. */
  inProgressSince(ref: string): Promise<number>
  /** A repository's open issues with their bodies, at most 200, for "Waiting on you". */
  waitingIssues(repo: string): Promise<WaitingIssue[]>
  /** A repository's open pull requests with checks and comments, at most 100. */
  waitingPulls(repo: string): Promise<WaitingPull[]>
  /** The open pull requests `owner` opened in its own repositories, at most 100. */
  ownOpenPulls(owner: string): Promise<SearchedPull[]>
  /** One pull request, `owner/repo#n`, as the gate sweep reads it. */
  gateView(ref: string): Promise<GateView>
  /**
   * The URLs of the pull requests named in `text` whose checks still run, one `gh` call per
   * distinct pull request, one after another. A `gh` error or unreadable output counts as not
   * pending, so a hiccup never holds an item forever.
   */
  pendingChecks(text: string): Promise<string[]>
}

/** {@link GitHub} over `gh`, run through `exec`. */
export function ghCli(exec: Exec): GitHub {
  /** Runs `gh args`, checks each JSON document it prints (`lines`: one per line) against `shape`. */
  const run = async <T>(
    args: string[],
    shape: (data: unknown) => T | type.errors,
    lines = false,
  ): Promise<T[]> => {
    const name = `gh ${args.slice(0, 2).join(` `)}`
    const out = await exec([`gh`, ...args], { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
    if (!out.success) throw new Error(`${name} failed: ${out.stderr.trim().slice(0, 300)}`)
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
  const view = (ref: string, fields: string) => {
    const [repo, n] = parts(ref)
    return [`issue`, `view`, n, `-R`, repo, `--json`, fields]
  }
  return {
    listIssues: (repo) =>
      gh(
        [`issue`, `list`, `-R`, repo, `--state`, `open`, `--limit`, `1000`, `--json`, ISSUE_FIELDS],
        Issue.array(),
      ),
    listMilestones: (repo) =>
      gh([`api`, `repos/${repo}/milestones?state=open&per_page=100`], Milestone.array()),
    viewIssue: async (ref) => await gh(view(ref, `${ISSUE_FIELDS},state,body,comments`), IssueView),
    async openBlockedBy(ref) {
      const [repo, n] = parts(ref)
      const issues = await gh(
        [`api`, `repos/${repo}/issues/${n}/dependencies/blocked_by?per_page=100`],
        RestIssue.array(),
      )
      return issues.filter((issue) => issue.state === `open`).flatMap((i) => refOf(i) ?? [])
    },
    async parent(ref) {
      const [repo, n] = parts(ref)
      return await gh([`api`, `repos/${repo}/issues/${n}/parent`], RestIssue).then(
        refOf,
        () => null,
      )
    },
    async isOpenIssue(ref) {
      try {
        const found = await gh(view(ref, `state,url`), NeedView)
        // `gh issue view` answers for a pull request too; only its URL tells them apart.
        return found.state === `OPEN` && found.url.includes(`/issues/`)
      } catch {
        return false
      }
    },
    async isOpen(ref) {
      try {
        return (await gh(view(ref, `state`), State)).state === `OPEN`
      } catch {
        return true
      }
    },
    openPullRequests: (repo) =>
      gh(
        [
          `pr`,
          `list`,
          `-R`,
          repo,
          `--state`,
          `open`,
          `--limit`,
          `100`,
          `--json`,
          `title,body,closingIssuesReferences,commits`,
        ],
        PullRequest.array(),
      ),
    async inProgressSince(ref) {
      const [repo, n] = parts(ref)
      const pages = await run(
        [
          `api`,
          `repos/${repo}/issues/${n}/timeline?per_page=100`,
          `--paginate`,
          `--jq`,
          LABELED_JQ,
        ],
        Times,
        true,
      )
      // An unreadable time is passed over, as the old engine does; a fold takes any number of pages.
      return pages.flat().map((at) => Date.parse(at)).filter((at) => at > 0)
        .reduce((last, at) => Math.max(last, at), 0)
    },
    waitingIssues: (repo) =>
      gh(
        [
          `issue`,
          `list`,
          `-R`,
          repo,
          `--state`,
          `open`,
          `--limit`,
          `200`,
          `--json`,
          WAITING_ISSUE_FIELDS,
        ],
        WaitingIssue.array(),
      ),
    waitingPulls: (repo) =>
      gh(
        [
          `pr`,
          `list`,
          `-R`,
          repo,
          `--state`,
          `open`,
          `--limit`,
          `100`,
          `--json`,
          WAITING_PR_FIELDS,
        ],
        WaitingPull.array(),
      ),
    ownOpenPulls: (owner) =>
      gh(
        [
          `search`,
          `prs`,
          `--owner`,
          owner,
          `--author`,
          owner,
          `--state`,
          `open`,
          `--limit`,
          `100`,
          `--json`,
          `number,repository,url`,
        ],
        SearchedPull.array(),
      ),
    gateView(ref) {
      const [repo, n] = parts(ref)
      return gh([`pr`, `view`, n, `-R`, repo, `--json`, GATE_PR_FIELDS], GateView)
    },
    async pendingChecks(text) {
      const pulls = new Map(
        [...text.matchAll(PULL_REF)].map(([, repo, n]) =>
          [`https://github.com/${repo}/pull/${n}`, { repo, n }] as const
        ),
      )
      const pending: string[] = []
      for (const [url, { repo, n }] of [...pulls].slice(0, PENDING_PULLS_MAX)) {
        // `gh pr checks` exits non-zero while checks are pending, so its exit code says nothing.
        const out = await exec([`gh`, `pr`, `checks`, n, `--repo`, repo, `--json`, `bucket`], {
          signal: AbortSignal.timeout(GH_TIMEOUT_MS),
        }).catch(() => null)
        const checks = Checks(out?.stdout ?? ``)
        if (checks instanceof type.errors) continue
        if (checks.some((check) => check.bucket === `pending`)) pending.push(url)
      }
      return pending
    },
  }
}
