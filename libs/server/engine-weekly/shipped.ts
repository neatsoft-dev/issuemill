/**
 * Reads issues merged during a weekly window from Postgres and groups them by project into
 * conventional-commit features (`feat:` PRs) and a count of other merged work.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import type { WeeklyShippedProject } from "@domain/engine"

/** Pattern matching a conventional-commit `feat` PR title. */
const FEAT_TITLE = /^feat(?:\([^)]*\))?!?:/i

const ShippedRows = type({
  issue: `string`,
  title: `string`,
  project: `string`,
  pr_titles: `string[]`,
}).array()

/** Raw row representing one merged issue with its merged PR titles. */
export interface ShippedIssueRow {
  issue: string
  title: string
  project: string
  prTitles: readonly string[]
}

/** True when `title` is a conventional-commit feature title (`feat:`, `feat(scope):`, `feat!:`). */
export function isFeatTitle(title: string | null): boolean {
  return title !== null && FEAT_TITLE.test(title.trim())
}

function parseIssueRef(issue: string): { repo: string; number: number } {
  const hash = issue.lastIndexOf(`#`)
  if (hash <= 0) return { repo: issue, number: 0 }
  return {
    repo: issue.slice(0, hash),
    number: Number.parseInt(issue.slice(hash + 1), 10) || 0,
  }
}

/**
 * Groups merged issues by project. An issue counts as a feature when any merged PR title matches
 * {@link isFeatTitle}; otherwise it increments `otherCount`. Projects are sorted by total shipped
 * count descending, then project name ascending. Features within a project are sorted by issue
 * number ascending.
 */
export function groupShippedIssues(rows: readonly ShippedIssueRow[]): WeeklyShippedProject[] {
  const byProject = new Map<
    string,
    {
      project: string
      features: { issue: string; title: string; url: string; number: number }[]
      otherCount: number
    }
  >()

  for (const row of rows) {
    let group = byProject.get(row.project)
    if (!group) {
      group = { project: row.project, features: [], otherCount: 0 }
      byProject.set(row.project, group)
    }
    if (row.prTitles.some((title) => isFeatTitle(title))) {
      const { repo, number } = parseIssueRef(row.issue)
      group.features.push({
        issue: row.issue,
        title: row.title,
        url: `https://github.com/${repo}/issues/${number}`,
        number,
      })
    } else {
      group.otherCount += 1
    }
  }

  return [...byProject.values()]
    .map((group) => ({
      project: group.project,
      features: group.features
        .sort((a, b) => a.number - b.number || a.issue.localeCompare(b.issue))
        .map(({ issue, title, url }) => ({ issue, title, url })),
      otherCount: group.otherCount,
    }))
    .sort((a, b) => {
      const totalA = a.features.length + a.otherCount
      const totalB = b.features.length + b.otherCount
      if (totalA !== totalB) return totalB - totalA
      return a.project.localeCompare(b.project)
    })
}

/** Queries `v_goal_merged_issues` for `since <= m.at < until` and groups shipped work by project. */
export async function readWeeklyShipped(
  sql: postgres.Sql,
  since: Date,
  until: Date,
): Promise<WeeklyShippedProject[]> {
  const raw = await sql`
    WITH pr_titles AS (
      SELECT x.issue,
             ARRAY_AGG(p.title) AS titles
      FROM v_own_prs x
      JOIN v_pr_stats p ON lower(p.url) = x.url
      WHERE p.state = 'MERGED'
        AND p.title IS NOT NULL
      GROUP BY x.issue
    )
    SELECT m.issue,
           COALESCE(q.title, e.title, m.issue) AS title,
           COALESCE(q.project, split_part(split_part(m.issue, '#', 1), '/', 2)) AS project,
           COALESCE(pt.titles, ARRAY[]::text[]) AS pr_titles
    FROM v_goal_merged_issues m
    LEFT JOIN pr_titles pt ON pt.issue = lower(m.issue)
    LEFT JOIN LATERAL (
      SELECT title, project FROM queue_items
      WHERE lower(issue) = lower(m.issue)
      ORDER BY issue = m.issue DESC LIMIT 1
    ) q ON TRUE
    LEFT JOIN LATERAL (
      SELECT title FROM engine_queue
      WHERE lower(issue) = lower(m.issue)
      ORDER BY issue = m.issue DESC LIMIT 1
    ) e ON TRUE
    WHERE m.at >= ${since} AND m.at < ${until}
    ORDER BY m.at, m.issue COLLATE "C"
  `
  const checked = ShippedRows(raw)
  if (checked instanceof type.errors) {
    throw new Error(`v_goal_merged_issues rows are unreadable: ${checked.summary}`)
  }
  return groupShippedIssues(
    checked.map((row) => ({
      issue: row.issue,
      title: row.title,
      project: row.project,
      prTitles: row.pr_titles,
    })),
  )
}
