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

/** One assistant line: an API call `id` of `output` tokens on Opus 5.5 ($20 per million). */
export function spendLine(id: string, output: number, content: unknown[] = []): string {
  return JSON.stringify({
    type: `assistant`,
    message: { id, model: `claude-opus-5-5`, usage: { output_tokens: output }, content },
  })
}
