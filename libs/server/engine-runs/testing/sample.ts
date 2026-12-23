/**
 * Sample runs and stream lines for the engine's tests.
 *
 * @module
 */
import { RunMode } from "@domain/engine"
import { type Run, RunStatus } from "../run.ts"

/** A read-only run, running. */
export const RUN: Run = {
  id: `0197a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b`,
  name: `sample`,
  mode: RunMode.Read,
  model: `haiku`,
  effort: `low`,
  cwd: `/work`,
  deadlineSec: 60,
  budgetMicros: 500_000,
  maxTurns: 3,
  allow: [`Bash(git log:*)`],
  issue: null,
  startedAt: new Date(`2026-11-12T10:00:00.000Z`),
  endedAt: null,
  status: RunStatus.Running,
  activity: null,
  costMicros: null,
  turns: null,
  result: null,
  resumeId: null,
}

/** A valid structured answer. */
export const ANSWER = {
  status: `done`,
  summary: `hello`,
  prs: [],
  needs_owner: null,
  injection: null,
  noticed: [],
  alert: null,
  good_news: null,
  handoff: null,
  decision: null,
}

/** The CLI's result event, as one stream line. */
export function resultLine(fields: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: `result`,
    subtype: `success`,
    total_cost_usd: 0.0123,
    num_turns: 2,
    structured_output: ANSWER,
    ...fields,
  })
}

/**
 * A real `rate_limit_event` line, from `claude -p … --output-format stream-json --verbose` with a
 * setup token on 2026-11-27: 5% of the five-hour window, 27% of the week. The engine does not read
 * its `uuid` and `session_id`; their values are this sample's.
 */
export const RATE_LIMIT_LINE =
  `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1795781400,"rateLimitType":"five_hour","overageStatus":"rejected","overageDisabledReason":"org_level_disabled","isUsingOverage":false,"unifiedWindows":{"five_hour":{"utilization":0.05,"resetsAt":1795781400,"status":"allowed"},"seven_day":{"utilization":0.27,"resetsAt":1796209200,"status":"allowed"}}},"uuid":"019ac4f0-5a10-7000-8000-000000000001","session_id":"019ac4f0-5a10-7000-8000-000000000002"}`

/** The five-hour and seven-day resets of {@link RATE_LIMIT_LINE}. */
export const SESSION_RESETS_AT = new Date(1795781400 * 1000)
export const WEEKLY_RESETS_AT = new Date(1796209200 * 1000)

/** {@link RATE_LIMIT_LINE} with the five-hour window at `session` (a fraction), as a later run's. */
export const rateLimitLine = (session: number): string =>
  RATE_LIMIT_LINE.replace(`"utilization":0.05`, `"utilization":${session}`)

/**
 * The same day's line of another account, whose event had the seven-day window only (shape as
 * reported; its values are this sample's).
 */
export const WEEKLY_ONLY_LINE =
  `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796209200,"rateLimitType":"seven_day","unifiedWindows":{"seven_day":{"utilization":0.27,"resetsAt":1796209200,"status":"allowed"}}}}`

/** The same line with the five-hour window only, at 12% (shape as reported; values this sample's). */
export const SESSION_ONLY_LINE =
  `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1795781400,"rateLimitType":"five_hour","unifiedWindows":{"five_hour":{"utilization":0.12,"resetsAt":1795781400,"status":"allowed"}}}}`

/**
 * One assistant line: an API call `id` on Opus 5.5 costing what `output` output tokens would ($20
 * per million). It spends them as five times as many input tokens ($4 per million), since the
 * stream's `output_tokens` is a placeholder the engine does not price. `content` adds its own
 * estimate of output.
 */
export function spendLine(id: string, output: number, content: unknown[] = []): string {
  return JSON.stringify({
    type: `assistant`,
    message: { id, model: `claude-opus-5-5`, usage: { input_tokens: output * 5 }, content },
  })
}
