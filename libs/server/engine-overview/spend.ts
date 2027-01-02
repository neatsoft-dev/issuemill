import type postgres from "postgres"
import { type ProjectSpend, SPEND_SHOWN } from "@domain/engine"
import { slugProject } from "@server/engine-settings/install.ts"
import { acrossSpan, before, type Span } from "./since.ts"

/** The sessions of one folder slug: their cost and their count. */
export interface SlugSpend {
  /** The Claude Code project folder slug; `null` reads as no project of `<code root>`. */
  project: string | null
  /** Micros, millionths of a dollar. */
  micros: number
  sessions: number
}

/**
 * Spend by short project name, every project: the slugs of one project (a worktree, a subfolder)
 * add up, read with the `known` names ({@link projectOfSlug}).
 */
export function spendByProject(
  rows: readonly SlugSpend[],
  known: readonly string[],
  ownerOf: (name: string) => string = (name) => name,
): Map<string, ProjectSpend> {
  const sums = new Map<string, ProjectSpend>()
  for (const row of rows) {
    const project = ownerOf(slugProject(row.project, known))
    const sum = sums.get(project) ?? { project, micros: 0, sessions: 0 }
    sum.micros += row.micros
    sum.sessions += row.sessions
    sums.set(project, sum)
  }
  return sums
}

/** {@link spendByProject}, the {@link SPEND_SHOWN} costliest, then by name. */
export function projectSpend(
  rows: readonly SlugSpend[],
  known: readonly string[],
  ownerOf: (name: string) => string = (name) => name,
): ProjectSpend[] {
  return [...spendByProject(rows, known, ownerOf).values()]
    .sort((a, b) => b.micros - a.micros || a.project.localeCompare(b.project))
    .slice(0, SPEND_SHOWN)
}

/** The sessions that started since {@link acrossSince}, summed by folder slug. */
export async function readSlugSpend(sql: postgres.Sql, now: Date): Promise<SlugSpend[]> {
  return await readSlugSpendIn(sql, acrossSpan(now))
}

/**
 * The sessions that started in `span`, summed by folder slug: the figures `v_sessions` gives, from
 * the tables. The view sums every API call ever stored; this read sums the bins
 * (`engine_api_call_bins`) of the span's sessions.
 */
export async function readSlugSpendIn(sql: postgres.Sql, span: Span): Promise<SlugSpend[]> {
  const rows = await sql<{ project: string; micros: string; sessions: number }[]>`
    SELECT s.project, COALESCE(SUM(c.micros), 0)::int8 AS micros, COUNT(*)::int4 AS sessions
    FROM engine_sessions s LEFT JOIN LATERAL (
      SELECT SUM(micros) AS micros FROM engine_api_call_bins WHERE session_id = s.id) c ON TRUE
    WHERE s.started_at >= ${span.since} AND ${before(sql, `s.started_at`, span.until)}
    GROUP BY s.project ORDER BY s.project`
  return rows.map((row) => ({ ...row, micros: Number(row.micros) }))
}

/** "Spend by project, 7 days": the sessions that started since {@link acrossSince}. */
export async function readSpend(
  sql: postgres.Sql,
  now: Date,
  known: readonly string[],
  ownerOf: (name: string) => string = (name) => name,
): Promise<ProjectSpend[]> {
  return await readSpendIn(sql, acrossSpan(now), known, ownerOf)
}

/** Spend by project of the sessions that started in `span` ({@link projectSpend}). */
export async function readSpendIn(
  sql: postgres.Sql,
  span: Span,
  known: readonly string[],
  ownerOf: (name: string) => string = (name) => name,
): Promise<ProjectSpend[]> {
  return projectSpend(await readSlugSpendIn(sql, span), known, ownerOf)
}
