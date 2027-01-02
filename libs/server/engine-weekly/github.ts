/**
 * Reads open low-priority enhancement candidate issues from GitHub via `gh issue list`.
 *
 * @module
 */
import { type } from "arktype"
import type { Exec } from "@server/engine-queue/+lib.ts"
import type { WeeklyIdeaCandidate } from "./ideas.ts"

const GhIssueList = type({
  number: `number.integer > 0`,
  title: `string`,
  body: `string | null`,
  author: type({ login: `string` }).or(`null`),
  labels: type({ name: `string` }).array(),
  milestone: type({ title: `string`, "state?": `string | null` }).or(`null`),
  createdAt: `string`,
  url: /^https:\/\/github\.com\//,
}).array()

const GhMilestoneList = type({
  title: `string`,
}).array()

/** One live project repository to scan for candidate ideas. */
export interface WeeklyRepoTarget {
  project: string
  repo: string
}

async function readOpenMilestoneTitles(
  exec: Exec,
  repo: string,
  signal: AbortSignal,
): Promise<Set<string>> {
  const result = await exec(
    [`gh`, `api`, `repos/${repo}/milestones?state=open&per_page=100`],
    { signal },
  )
  if (!result.success) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`
    throw new Error(`gh api milestones failed for ${repo}: ${detail}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch (error) {
    throw new Error(
      `gh api milestones returned invalid JSON for ${repo}: ${(error as Error).message}`,
    )
  }
  const validated = GhMilestoneList(parsed)
  if (validated instanceof type.errors) {
    throw new Error(
      `gh api milestones returned unexpected schema for ${repo}: ${validated.summary}`,
    )
  }
  return new Set(validated.map((milestone) => milestone.title))
}

/**
 * Fetches open `enhancement` issues authored by `ownerLogin` from each repository in `repos`.
 * Resolves omitted `milestone.state` values against open repository milestones via the GitHub API.
 * Throws a descriptive error if `gh` exits non-zero or returns malformed JSON.
 */
export async function readCandidateIdeas(
  exec: Exec,
  repos: readonly WeeklyRepoTarget[],
  ownerLogin: string,
  signal: AbortSignal = AbortSignal.timeout(60_000),
): Promise<WeeklyIdeaCandidate[]> {
  const candidates: WeeklyIdeaCandidate[] = []
  const ownerLower = ownerLogin.toLowerCase()

  for (const { project, repo } of repos) {
    const argv = [
      `gh`,
      `issue`,
      `list`,
      `-R`,
      repo,
      `--state`,
      `open`,
      `--author`,
      ownerLogin,
      `--label`,
      `enhancement`,
      `--limit`,
      `200`,
      `--json`,
      `number,title,body,author,labels,milestone,createdAt,url`,
    ]
    const result = await exec(argv, { signal })
    if (!result.success) {
      const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`
      throw new Error(`gh issue list failed for ${repo}: ${detail}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(result.stdout)
    } catch (error) {
      throw new Error(
        `gh issue list returned invalid JSON for ${repo}: ${(error as Error).message}`,
      )
    }
    const validated = GhIssueList(parsed)
    if (validated instanceof type.errors) {
      throw new Error(`gh issue list returned unexpected schema for ${repo}: ${validated.summary}`)
    }
    const filtered = validated.filter(
      (item) => !item.author || item.author.login.toLowerCase() === ownerLower,
    )
    const needsMilestoneState = filtered.some(
      (item) => item.milestone !== null && !item.milestone.state,
    )
    const openMilestones = needsMilestoneState
      ? await readOpenMilestoneTitles(exec, repo, signal)
      : null

    for (const item of filtered) {
      candidates.push({
        issue: `${repo}#${item.number}`,
        project,
        number: item.number,
        title: item.title,
        body: item.body ?? ``,
        author: item.author?.login ?? ``,
        labels: item.labels.map((label) => label.name),
        milestone: item.milestone
          ? {
            title: item.milestone.title,
            state: item.milestone.state ||
              (openMilestones?.has(item.milestone.title) ? `OPEN` : `CLOSED`),
          }
          : null,
        createdAt: item.createdAt,
        url: item.url,
      })
    }
  }

  return candidates
}
