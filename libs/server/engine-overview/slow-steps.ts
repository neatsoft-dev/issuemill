import type postgres from "postgres"
import { MAX_TOOL, RANKED_SHOWN, type SlowStep, stepRun } from "@domain/engine"
import { slugProject } from "@server/engine-settings/install.ts"
import { acrossSpan, before, type Span } from "./since.ts"

/** A `v_slow_steps` row without its `summary`, which holds the call's input. */
export interface StepRecord {
  tool: string
  /** The session's folder slug. */
  project: string | null
  runId: string | null
  runIssue: string | null
  sec: number
  isError: number
}

/** A step as the card shows it: its project read from the slug with the `known` names. */
export function toSlowStep(row: StepRecord, known: readonly string[]): SlowStep {
  return {
    tool: row.tool,
    project: slugProject(row.project, known),
    run: stepRun(row.runId, row.runIssue),
    sec: row.sec,
    failed: row.isError !== 0,
  }
}

/**
 * "Slowest steps, 7 days": the {@link RANKED_SHOWN} longest tool calls since {@link acrossSince}.
 * Only the tool's name (clipped), its project and run and its time are read: a step's input can
 * hold prompts or secrets.
 */
export async function readSlowSteps(
  sql: postgres.Sql,
  now: Date,
  known: readonly string[],
): Promise<SlowStep[]> {
  return await readSlowStepsIn(sql, acrossSpan(now), known)
}

/** The {@link RANKED_SHOWN} longest tool calls that started in `span`, read as {@link readSlowSteps}. */
export async function readSlowStepsIn(
  sql: postgres.Sql,
  span: Span,
  known: readonly string[],
): Promise<SlowStep[]> {
  const rows = await sql<StepRecord[]>`
    SELECT left(tool, ${MAX_TOOL}) AS tool, project, run_id::text AS "runId",
      run_issue AS "runIssue", sec::float8 AS sec, is_error AS "isError"
    FROM v_slow_steps WHERE at >= ${span.since} AND ${before(sql, `at`, span.until)}
    ORDER BY sec DESC, at DESC, session_id LIMIT ${RANKED_SHOWN}`
  return rows.map((row) => toSlowStep(row, known))
}
