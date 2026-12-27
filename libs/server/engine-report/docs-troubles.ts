/**
 * What went wrong with the nightly docs check, for the daily digest (docs/engine-docs.md,
 * docs/engine-report.md, "What the report says").
 *
 * @module
 */
import type postgres from "postgres"
import { DocsKind, DocsState } from "@server/engine-docs/store.ts"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { engineTimeZone, ownerRepo } from "@server/engine-settings/install.ts"

/** One live project whose nightly docs check failed or is behind. */
export interface DocsTrouble {
  /** `owner/repo`. */
  repo: string
  /** The runs that failed in the window, and what the last of them said. */
  failed: number
  detail: string
  /** Up to when its merged pull requests are checked, when a night is missing; else null. */
  behindSince: Date | null
}

/** The night's passes end before this time of day, so an earlier digest expects the night before. */
const NIGHT_MS = 8 * 3_600_000
/** A project whose last check is older is one whose check was switched off, not one that is late. */
const OFF_MS = 7 * 24 * 3_600_000

/**
 * The live projects that are not stopped and whose docs runs failed after `since`, or whose merged
 * pull requests are not checked up to the last night's midnight, by name.
 */
export async function readDocsTroubles(
  sql: postgres.Sql,
  since: Date,
  now: Date,
): Promise<DocsTrouble[]> {
  const due = localDayBounds(new Date(now.getTime() - NIGHT_MS), engineTimeZone()).start
  const off = new Date(now.getTime() - OFF_MS)
  const rows = await sql<
    { project: string; failed: number; detail: string | null; covered: Date | null }[]
  >`
    SELECT q.project, f.failed, f.detail, c.covered
      FROM queue_projects q
      CROSS JOIN LATERAL (
        SELECT COUNT(*)::INT4 AS failed, (ARRAY_AGG(detail ORDER BY ended_at DESC))[1] AS detail
          FROM docs_runs
         WHERE project = q.project AND state = ${DocsState.Failed}
           AND ended_at > ${since} AND ended_at <= ${now}) f
      CROSS JOIN LATERAL (
        SELECT MAX(merged_until) AS covered FROM docs_runs
         WHERE project = q.project AND state = ${DocsState.Done}
           AND kind = ${DocsKind.Check}) c
     WHERE NOT q.shadow
       AND NOT EXISTS (SELECT 1 FROM project_stops s WHERE s.project = q.project)
       AND (f.failed > 0 OR (c.covered < ${due} AND c.covered > ${off}))
     ORDER BY q.project`
  return rows.map(({ project, failed, detail, covered }) => ({
    repo: ownerRepo(project),
    failed,
    detail: detail ?? ``,
    behindSince: covered && covered < due ? covered : null,
  }))
}
