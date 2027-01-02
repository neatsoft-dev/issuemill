import type postgres from "postgres"
import { MAX_TOOL, RANKED_SHOWN, type SlowStep, stepRun } from "@domain/engine"
import { slugProject } from "@server/engine-settings/+lib.ts"
import { acrossSpan, before, type Span } from "./since.ts"

/** A slow step as `v_slow_steps` gives it, without its `summary`, which holds the call's input. */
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
export function toSlowStep(
  row: StepRecord,
  known: readonly string[],
  ownerOf: (name: string) => string = (name) => name,
): SlowStep {
  return {
    tool: row.tool,
    project: ownerOf(slugProject(row.project, known)),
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
  ownerOf: (name: string) => string = (name) => name,
): Promise<SlowStep[]> {
  return await readSlowStepsIn(sql, acrossSpan(now), known, ownerOf)
}

/**
 * The {@link RANKED_SHOWN} longest tool calls that started in `span`, read as {@link readSlowSteps}:
 * `v_slow_steps`' rows and order, from the span's timed calls only (spy4x/issuemill#1258). The
 * view rounds every call's seconds with the plpgsql `engine_round`, about 0.4 s for a week's calls,
 * so only the candidates are rounded: calls at most 1,000 ms shorter than the
 * {@link RANKED_SHOWN}-th longest call of a stored session (no bound with fewer). That keeps every
 * row the view lists: `engine_round` never decreases, so each listed call rounds to at least that
 * call's seconds, and two durations that round to the same tenth differ by at most 100 ms.
 */
export async function readSlowStepsIn(
  sql: postgres.Sql,
  span: Span,
  known: readonly string[],
  ownerOf: (name: string) => string = (name) => name,
): Promise<SlowStep[]> {
  const rows = await sql<StepRecord[]>`
    SELECT left(t.name, ${MAX_TOOL}) AS tool, s.project, r.id::text AS "runId",
      r.issue AS "runIssue", engine_round(t.duration_ms::FLOAT8 / 1000, 1) AS sec,
      COALESCE(t.is_error::INT4, 0) AS "isError"
    FROM engine_tool_calls t JOIN engine_sessions s ON s.id = t.session_id
    LEFT JOIN engine_runs r ON r.id::TEXT = s.transcript_session
    WHERE t.started_at >= ${span.since} AND ${before(sql, `t.started_at`, span.until)}
      AND t.duration_ms IS NOT NULL
      AND t.duration_ms >= COALESCE((SELECT c.duration_ms FROM engine_tool_calls c
        WHERE c.started_at >= ${span.since} AND ${before(sql, `c.started_at`, span.until)}
          AND c.duration_ms IS NOT NULL
          AND EXISTS (SELECT 1 FROM engine_sessions x WHERE x.id = c.session_id)
        ORDER BY c.duration_ms DESC OFFSET ${RANKED_SHOWN - 1} LIMIT 1) - 1000, '-infinity'::FLOAT8)
    ORDER BY sec DESC, t.started_at DESC, t.session_id LIMIT ${RANKED_SHOWN}`
  return rows.map((row) => toSlowStep(row, known, ownerOf))
}
