/**
 * The stretches the daily digest lists (docs/engine-report.md, "What the report says"): each group
 * that stood still for {@link STANDSTILL_PUSH_MS} or longer in the report's window, with its causes.
 *
 * @module
 */
import type postgres from "postgres"
import { STANDSTILL_PUSH_MS } from "@server/engine-queue/standstill.ts"

/** One stretch in which a group started nothing, as the digest names it. */
export interface DigestStretch {
  group: string
  startedAt: Date
  /** `null` while it still goes at the report's end. */
  endedAt: Date | null
  /** Each cause's text, in the order it began. */
  causes: string[]
}

/**
 * The stretches that overlap the window from `since` to `now` and had lasted
 * {@link STANDSTILL_PUSH_MS} by the earlier of their end and `now`, oldest first. A stretch and its
 * causes read as they were at `now`. A deleted group's stretches stay: they are history.
 */
export async function readStretches(
  sql: postgres.Sql,
  since: Date,
  now: Date,
): Promise<DigestStretch[]> {
  const rows = await sql<DigestStretch[]>`
    SELECT g.name AS "group", s.started_at AS "startedAt",
           CASE WHEN s.ended_at < ${now} THEN s.ended_at END AS "endedAt",
           ARRAY(SELECT c.text FROM engine_standstill_causes c
                  WHERE c.standstill_id = s.id AND c.began_at < ${now}
                  ORDER BY c.began_at, c.id) AS causes
      FROM engine_standstills s JOIN groups g ON g.id = s.group_id
     WHERE (s.ended_at IS NULL OR s.ended_at > ${since})
       AND least(s.ended_at, ${now}) - s.started_at
           >= ${STANDSTILL_PUSH_MS} * interval '1 millisecond'
     ORDER BY s.started_at, s.id`
  return rows.map((row) => ({ ...row }))
}
