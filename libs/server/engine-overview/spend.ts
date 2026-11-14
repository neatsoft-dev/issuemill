import type postgres from "postgres"
import { projectOfSlug, type ProjectSpend, SPEND_SHOWN } from "@domain/engine"
import { acrossSince } from "./since.ts"

/** The sessions of one folder slug: their cost in dollars and their count. */
export interface SlugSpend {
  /** The Claude Code project folder slug; `null` reads as no project of `~/sync/code`. */
  project: string | null
  usd: number
  sessions: number
}

/**
 * Spend by short project name, every project: the slugs of one project (a worktree, a subfolder)
 * add up, read with the `known` names ({@link projectOfSlug}).
 */
export function spendByProject(
  rows: readonly SlugSpend[],
  known: readonly string[],
): Map<string, ProjectSpend> {
  const sums = new Map<string, ProjectSpend>()
  for (const row of rows) {
    const project = projectOfSlug(row.project, known)
    const sum = sums.get(project) ?? { project, usd: 0, sessions: 0 }
    sum.usd += row.usd
    sum.sessions += row.sessions
    sums.set(project, sum)
  }
  return sums
}

/** {@link spendByProject}, the {@link SPEND_SHOWN} costliest, then by name. */
export function projectSpend(rows: readonly SlugSpend[], known: readonly string[]): ProjectSpend[] {
  return [...spendByProject(rows, known).values()]
    .sort((a, b) => b.usd - a.usd || a.project.localeCompare(b.project))
    .slice(0, SPEND_SHOWN)
}

/** The sessions that started since {@link acrossSince}, summed by folder slug. */
export async function readSlugSpend(sql: postgres.Sql, now: Date): Promise<SlugSpend[]> {
  return await sql<SlugSpend[]>`
    SELECT project, COALESCE(SUM(cost_usd), 0)::float8 AS usd, COUNT(*)::int4 AS sessions
    FROM v_sessions WHERE started_at >= ${acrossSince(now)} GROUP BY project ORDER BY project`
}

/** "Spend by project, 7 days": the sessions that started since {@link acrossSince}. */
export async function readSpend(
  sql: postgres.Sql,
  now: Date,
  known: readonly string[],
): Promise<ProjectSpend[]> {
  return projectSpend(await readSlugSpend(sql, now), known)
}
