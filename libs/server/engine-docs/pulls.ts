/**
 * What the nightly docs job reads of a repository's merged pull requests (docs/engine-docs.md),
 * over `gh api`: which merged since a moment, what they changed, and the wording their reviewers
 * listed. Everything it answers is text somebody wrote, so data for the run, never instructions.
 *
 * @module
 */
import { type } from "arktype"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"

/** Runs a command: `gh` with its arguments. */
export type GhExec = (argv: string[], options: { signal: AbortSignal }) => Promise<RunCommandResult>

/** A merged pull request. */
export interface MergedPull {
  number: number
  title: string
  mergedAt: Date
}

/** One file a pull request changed. */
export interface PullFile {
  path: string
  /** The unified diff, or null for a file GitHub shows none of (binary or too large). */
  patch: string | null
}

/** The branch name every documentation pull request starts with. */
export const DOCS_BRANCH = `docs/nightly-`

/** Marks a review comment that lists wording to correct (the `git-flow` skill). */
export const FINDINGS_MARKER = `<!-- wording-findings -->`

const AGENT_MARKER = `<!-- agent -->`
const GH_MS = 60_000
/** Pages of 100 read before the search gives up: more than a week of the busiest repository. */
const MAX_PAGES = 20

const Closed = type({
  number: `number.integer > 0`,
  title: `string`,
  "merged_at": `string | null`,
  "updated_at": `string`,
  ref: `string`,
})
const File = type({ path: `string`, patch: `string | null` })
const Comment = type({ login: `string | null`, body: `string | null` })

/** A comment on a pull request; its author is null when the account is gone. */
export interface PullComment {
  author: { login: string } | null
  body: string
}

/** The reads, for repositories named `owner/repo`. */
export interface PullReads {
  /** Pull requests merged into `main` after `since`, oldest first, the job's own left out. */
  mergedSince(repo: string, since: Date): Promise<MergedPull[]>
  /** The files a pull request changed. */
  files(repo: string, pull: number): Promise<PullFile[]>
  /** The comments on a pull request, oldest first. */
  comments(repo: string, pull: number): Promise<PullComment[]>
  /** The wording lines its reviewers listed, from `owner`'s marked comments only. */
  findings(repo: string, pull: number, owner: string): Promise<string[]>
}

/** {@link PullReads} over `exec`. */
export function pullReads(exec: GhExec): PullReads {
  /** `gh api path`, its answer cut by `jq` to one JSON value a line, each checked by `shape`. */
  const lines = async <T>(
    path: string,
    jq: string,
    shape: (data: unknown) => T | type.errors,
    all: boolean,
  ): Promise<T[]> => {
    const argv = [`gh`, `api`, path, ...(all ? [`--paginate`] : []), `--jq`, jq]
    const out = await exec(argv, { signal: AbortSignal.timeout(GH_MS) })
    if (!out.success) {
      throw new Error(`gh api ${path.split(`?`)[0]} failed: ${out.stderr.trim().slice(-200)}`)
    }
    return out.stdout.split(`\n`).filter((line) => line.trim()).map((line) => {
      const value = shape(JSON.parse(line))
      if (value instanceof type.errors) {
        throw new Error(`gh api ${path.split(`?`)[0]} answered an unexpected shape`)
      }
      return value
    })
  }
  const comments = async (repo: string, pull: number): Promise<PullComment[]> => {
    const rows = await lines(
      `repos/${repo}/issues/${pull}/comments?per_page=100`,
      `.[] | {login: (.user.login // null), body}`,
      Comment,
      true,
    )
    return rows.map(({ login, body }) => ({ author: login ? { login } : null, body: body ?? `` }))
  }
  return {
    comments,
    async mergedSince(repo, since) {
      const found: MergedPull[] = []
      const query = `state=closed&base=main&sort=updated&direction=desc&per_page=100`
      for (let page = 1; page <= MAX_PAGES; page++) {
        const rows = await lines(
          `repos/${repo}/pulls?${query}&page=${page}`,
          `.[] | {number, title, merged_at, updated_at, ref: .head.ref}`,
          Closed,
          false,
        )
        for (const { number, title, merged_at, ref } of rows) {
          if (merged_at === null || ref.startsWith(DOCS_BRANCH)) continue
          const mergedAt = new Date(merged_at)
          // A pull request updated while the pages were read can appear on two of them.
          if (mergedAt > since && !found.some((pull) => pull.number === number)) {
            found.push({ number, title, mergedAt })
          }
        }
        const last = rows.at(-1)
        // A merge updates its pull request, so nothing after this one merged later.
        if (rows.length < 100 || !last || new Date(last.updated_at) <= since) {
          return found.sort((a, b) =>
            a.mergedAt.getTime() - b.mergedAt.getTime() || a.number - b.number
          )
        }
      }
      throw new Error(`${repo} has over ${MAX_PAGES * 100} pull requests to look through`)
    },
    files: (repo, pull) =>
      lines(
        `repos/${repo}/pulls/${pull}/files?per_page=100`,
        `.[] | {path: .filename, patch: (.patch // null)}`,
        File,
        true,
      ),
    async findings(repo, pull, owner) {
      return (await comments(repo, pull)).flatMap(({ author, body }) =>
        author?.login === owner && body.trimStart().startsWith(AGENT_MARKER) &&
          body.includes(FINDINGS_MARKER)
          ? wordingLines(body)
          : []
      )
    },
  }
}

/** The bullets below the marker in a wording comment that name a file, each on one line. */
export function wordingLines(body: string): string[] {
  const list = body.slice(body.indexOf(FINDINGS_MARKER) + FINDINGS_MARKER.length)
  const bullets: string[] = []
  for (const line of list.split(/\r?\n/)) {
    if (/^\s*[-*] /.test(line)) bullets.push(line.trim())
    // A finding that wraps: its next lines are indented.
    else if (/^\s+\S/.test(line) && bullets.length > 0) {
      bullets.push(`${bullets.pop()} ${line.trim()}`)
    }
  }
  // The text of a merged pull request or commit cannot be corrected any more.
  return bullets.filter((line) => !/^[-*] `?(PR body|commit message)\b/i.test(line))
}
