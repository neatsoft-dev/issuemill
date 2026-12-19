/**
 * The `pushes` table (`2026_12_16_0009_engine_pushes.sql`): one row per push ntfy took.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { PushKind } from "./push.ts"

/** One sent push, as it is recorded. */
export interface SentPush {
  at: Date
  kind: PushKind
  /** The title sent: {@link HELD_BACK}'s when the scan held the text back. */
  title: string
  /** The run it is about; an id that is no run of this engine is kept as null. */
  runId: string | null
  live: boolean
  noticeTitleHash: string | null
}

/** The longest title kept. */
const TITLE_MAX = 300

/** Records one sent push. */
export async function recordPush(
  sql: postgres.Sql | postgres.TransactionSql,
  push: SentPush,
): Promise<void> {
  await sql`INSERT INTO pushes (id, at, kind, title, run_id, live, notice_title_hash)
    VALUES (${uuidV7()}, ${push.at}, ${push.kind}, ${push.title.slice(0, TITLE_MAX)},
      (SELECT id FROM runs WHERE id = ${push.runId}::uuid), ${push.live}, ${push.noticeTitleHash})`
}

/** Serialize attempts for this title through delivery and recording, then release on commit. */
export async function noticeSent(
  tx: postgres.TransactionSql,
  hash: string,
  now: () => Date,
): Promise<boolean> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${hash}, 0))`
  const { start, end } = localDayBounds(now())
  const rows = await tx`SELECT 1 FROM pushes WHERE kind = ${PushKind.Notice}
    AND at >= ${start} AND at < ${end} AND notice_title_hash = ${hash} LIMIT 1`
  return rows.length > 0
}

/** How many good-news pushes were sent from `start` until before `end`. */
export async function goodSent(sql: postgres.Sql, start: Date, end: Date): Promise<number> {
  const [row] = await sql`SELECT COUNT(*)::int4 AS n FROM pushes
    WHERE kind = ${PushKind.Good} AND at >= ${start} AND at < ${end}`
  return row.n
}
