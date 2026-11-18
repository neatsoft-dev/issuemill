/**
 * `engine:shadow-report --day <yyyy-mm-dd> [--markdown]`: reads one UTC day's tick decisions and
 * the old engine's mirrored lead runs and queue, read only, and answers the shadow report
 * (`shadow-report.ts`) as the exit code and one JSON body, or as Markdown.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { Day } from "@domain/engine"
import type { Outcome } from "./cli.ts"
import { runProject } from "./mirror.ts"
import { RED_MAIN_KINDS } from "./queue.ts"
import {
  compareDay,
  dayEnd,
  dayStart,
  MATCH_SLACK_MS,
  type ReportInputs,
  reportMarkdown,
} from "./shadow-report.ts"

/** `--day <yyyy-mm-dd>` with an optional `--markdown`, before or after it, and nothing else. */
export const DayArgs = type([`"--day"`, Day]).or([`"--day"`, Day, `"--markdown"`])
  .or([`"--markdown"`, `"--day"`, Day])

const DecisionRows = type({
  tick_id: `string`,
  at: `Date`,
  project: `string | null`,
  issue: `string | null`,
  kind: `1 <= number.integer <= 7`,
  reason: `string`,
  rank: `number.integer | null`,
  waits_on: `string[]`,
}).array()

const RunRows = type({
  issue: `string`,
  project: `string | null`,
  cwd: `string`,
  started_at: `Date`,
  ended_at: `Date | null`,
  status: `string`,
}).array()

const QueueRows = type({
  issue: `string`,
  source: `string`,
  rank: `number.integer`,
  status: `string`,
  merging: `boolean`,
})
  .array()

/** The rows `table` gave, checked against `schema`; throws naming the table when they differ. */
export function checked<T>(
  table: string,
  schema: (rows: unknown) => T | type.errors,
  rows: unknown,
): T {
  const out = schema(rows)
  if (out instanceof type.errors) throw new Error(`${table} rows are unreadable: ${out.summary}`)
  return out
}

/** Reads `day`'s inputs from one read-only snapshot. */
export async function readReportInputs(sql: postgres.Sql, day: string): Promise<ReportInputs> {
  const from = dayStart(day)
  const to = dayEnd(day)
  const early = new Date(from.getTime() - MATCH_SLACK_MS)
  return await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    // The queue comparison reads whether an item would start; a red-main row says nothing of that.
    const compared = tx`kind NOT IN ${tx(RED_MAIN_KINDS)}`
    const issues = tx`
      SELECT issue FROM tick_decisions
       WHERE at >= ${from} AND at < ${to} AND issue IS NOT NULL AND ${compared}
      UNION SELECT issue FROM engine_runs
       WHERE name = 'tick' AND started_at >= ${early} AND started_at < ${to}`
    const decisions = checked(
      `tick_decisions`,
      DecisionRows,
      await tx`
        SELECT tick_id, at, project, issue, kind, reason, rank, waits_on FROM tick_decisions
         WHERE at >= ${from} AND at < ${to} AND ${compared} ORDER BY at, id`,
    )
    const runs = checked(
      `engine_runs`,
      RunRows,
      await tx`
        SELECT issue, project, cwd, started_at, ended_at, status FROM engine_runs
         WHERE name = 'tick' AND started_at < ${to} AND issue IN (${issues})
         ORDER BY started_at, id`,
    )
    const queue = checked(
      `engine_queue`,
      QueueRows,
      await tx`
        SELECT issue, source, rank, status, merges IS NOT NULL AS merging FROM engine_queue
         WHERE issue IN (${issues})`,
    )
    return {
      day,
      decisions: decisions.map((row) => ({
        tickId: row.tick_id,
        at: row.at,
        project: row.project,
        issue: row.issue,
        kind: row.kind,
        reason: row.reason,
        rank: row.rank,
        waitsOn: row.waits_on,
      })),
      runs: runs.map((row) => ({
        issue: row.issue,
        project: runProject(row.project, row.issue, row.cwd),
        startedAt: row.started_at,
        endedAt: row.ended_at,
        status: row.status,
      })),
      queue: [...queue],
    }
  })
}

/** What the command reads with. */
export interface ShadowReportDeps {
  read: (day: string) => Promise<ReportInputs>
}

/** The outcome, with the Markdown to print instead of the body when `--markdown` was given. */
export interface ReportOutcome extends Outcome {
  markdown?: string
}

const USAGE = `usage: engine:shadow-report --day <yyyy-mm-dd> [--markdown]`

/**
 * Answers the report for `--day`. A missing, malformed or extra argument answers exit 2 and reads
 * nothing; a failed read (Postgres away, an unreadable row) answers 1.
 */
export async function main(
  args: readonly string[],
  deps: ShadowReportDeps,
): Promise<ReportOutcome> {
  const parsed = DayArgs([...args])
  if (parsed instanceof type.errors) {
    return { code: 2, body: { success: false, error: USAGE } }
  }
  const day = parsed[parsed.indexOf(`--day`) + 1]
  try {
    const report = compareDay(await deps.read(day))
    return {
      code: 0,
      body: { success: true, output: report },
      ...(parsed.includes(`--markdown`) ? { markdown: reportMarkdown(report) } : {}),
    }
  } catch (error) {
    return { code: 1, body: { success: false, error: (error as Error).message } }
  }
}
