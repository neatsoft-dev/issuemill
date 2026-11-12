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
}

/** {@link GitHub} over `gh`, run through `exec`. */
export function ghCli(exec: Exec): GitHub {
  const gh = async <T>(args: string[], shape: (data: unknown) => T | type.errors): Promise<T> => {
    const name = `gh ${args.slice(0, 2).join(` `)}`
    const out = await exec([`gh`, ...args], { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
    if (!out.success) throw new Error(`${name} failed: ${out.stderr.trim().slice(0, 300)}`)
    let data: unknown
    try {
      data = JSON.parse(out.stdout)
    } catch {
      throw new Error(`${name} printed no JSON`)
    }
    const checked = shape(data)
    if (checked instanceof type.errors) {
      throw new Error(`${name} answered an unexpected shape: ${checked.summary.slice(0, 300)}`)
    }
    return checked
  }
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
  }
}
