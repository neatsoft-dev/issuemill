/**
 * Reads the pushes section's inputs (`pushes.ts`) from the mirror's `engine_*` tables, read only,
 * in one snapshot.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { DecisionKind } from "@server/engine-queue/queue.ts"
import { alertedRepo } from "@server/engine-queue/red-main.ts"
import { dayEnd, dayStart } from "@server/engine-queue/shadow-report.ts"
import { checked } from "@server/engine-queue/shadow-report-cli.ts"
import { EDGE_MS, type PushInputs } from "./pushes.ts"

const OldRows = type({
  at: `Date`,
  kind: `string`,
  title: `string`,
  run_id: `string | null`,
  run_name: `string | null`,
}).array()

const RunRows = type({
  id: `string`,
  name: `string`,
  cost_micros: `number | null`,
  result: `unknown`,
  ended_at: `Date`,
}).array()

const OverRows = type({ at: `Date`, run_id: `string`, name: `string` }).array()

const AskRows = type({ at: `Date`, project: `string`, run_id: `string | null` }).array()

const AlertRows = type({ at: `Date`, reason: `string` }).array()

/** A run's `result` as an object, or `null` for none or for any other JSON value. */
const resultOf = (value: unknown): Record<string, unknown> | null =>
  typeof value === `object` && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null

/**
 * `day`'s pushes on the old side and the facts the new engine's pushes come from, each from
 * {@link EDGE_MS} before the UTC day to {@link EDGE_MS} after it; the old pushes and the ended runs
 * from the start of the engine day holding that first instant, for the good-news caps. Throws when
 * a query fails or a row is unreadable.
 */
export async function readPushes(sql: postgres.Sql, day: string): Promise<PushInputs> {
  const from = new Date(dayStart(day).getTime() - EDGE_MS)
  const to = new Date(dayEnd(day).getTime() + EDGE_MS)
  const engineFrom = localDayBounds(from).start
  return await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    const old = checked(
      `engine_pushes`,
      OldRows,
      await tx`
        SELECT p.at, p.kind, p.title, p.run_id::text, r.name AS run_name
          FROM engine_pushes p LEFT JOIN engine_runs r ON r.id = p.run_id
         WHERE p.at >= ${engineFrom} AND p.at < ${to} ORDER BY p.at, p.id`,
    )
    const runs = checked(
      `engine_runs`,
      RunRows,
      await tx`
        SELECT id::text, name, cost_micros::float8 AS cost_micros, result, ended_at FROM engine_runs
         WHERE ended_at >= ${engineFrom} AND ended_at < ${to} ORDER BY ended_at, id`,
    )
    const over = checked(
      `engine_events`,
      OverRows,
      await tx`
        SELECT e.at, e.run_id::text, r.name FROM engine_events e JOIN engine_runs r ON r.id = e.run_id
         WHERE e.kind = 'over100' AND e.at >= ${from} AND e.at < ${to} ORDER BY e.at, e.source_rowid`,
    )
    const asks = checked(
      `engine_asks`,
      AskRows,
      await tx`
        SELECT created_at AS at, project, run_id::text FROM engine_asks
         WHERE kind = 'decision' AND created_at >= ${from} AND created_at < ${to}
         ORDER BY created_at, id`,
    )
    const alerts = checked(
      `tick_decisions`,
      AlertRows,
      await tx`
        SELECT at, reason FROM tick_decisions
         WHERE kind = ${DecisionKind.WouldAlert} AND at >= ${from} AND at < ${to} ORDER BY at, id`,
    )
    return {
      day,
      old: old.map((row) => ({
        at: row.at,
        kind: row.kind,
        title: row.title,
        runId: row.run_id,
        runName: row.run_name,
      })),
      runs: runs.map((row) => ({
        id: row.id,
        name: row.name,
        costMicros: row.cost_micros,
        result: resultOf(row.result),
        endedAt: row.ended_at,
      })),
      over: over.map((row) => ({ at: row.at, runId: row.run_id, runName: row.name })),
      asks: asks.map((row) => ({ at: row.at, project: row.project, runId: row.run_id })),
      alerts: alerts.flatMap((row) => {
        const repo = alertedRepo(row.reason)
        return repo === null ? [] : [{ at: row.at, repo }]
      }),
    }
  })
}
