/**
 * The two shapes a run hands back, checked with arktype because the CLI and the model write them:
 * the CLI's `result` event in `events.jsonl`, and the run's structured answer inside it. The answer
 * type is also the JSON schema `claude --json-schema` makes the model fill, so the two never drift.
 *
 * @module
 */
import { type } from "arktype"
import { RunResult } from "@domain/engine"
import { deniedDetails } from "@server/engine-lessons/lessons.ts"

/**
 * The run's final answer: the fields the old engine's result schema had, each with its shape from
 * the stored {@link RunResult}, all required but `waits_on`, `merge`, `watch` and a planning run's
 * `order` and `relations`, which are here so the CLI makes them lists. Each `watch` entry is only
 * shaped here; the queue keeps the ones on the engine's own Woodpecker server (`settle.ts`), so one
 * bad entry never costs the rest of the answer.
 */
export const RunAnswer = RunResult.pick(
  `status`,
  `summary`,
  `prs`,
  `needs_owner`,
  `injection`,
  `noticed`,
  `alert`,
  `good_news`,
  `handoff`,
  `decision`,
).required().merge(
  RunResult.pick(`waits_on`, `merge`, `watch`, `order`, `relations`),
)

/** A run's structured answer. */
export type RunAnswer = typeof RunAnswer.infer

/**
 * The schema `claude --json-schema` takes: {@link RunAnswer} as JSON Schema, without arktype's
 * `$schema` draft 2020-12 key, which the CLI's validator does not know and refuses.
 */
export const RESULT_JSON_SCHEMA = (() => {
  const { $schema: _draft, ...schema } = RunAnswer.toJsonSchema()
  return schema
})()

/**
 * The CLI's last event. Only the fields the engine reads are checked; the rest are ignored.
 * `structured_output` is checked apart, so a bad answer still leaves the cost and the turns.
 */
export const ResultEvent = type({
  type: `'result'`,
  subtype: `0 < string <= 64`,
  "total_cost_usd?": `0 <= number <= 100000`,
  "num_turns?": `0 <= number.integer <= 1000000`,
  "structured_output?": `unknown`,
  /** Commands the run was refused; only their `denied` lesson details are kept. */
  "permission_denials?": `unknown`,
})

/** The CLI's result event. */
export type ResultEvent = typeof ResultEvent.infer

/** What the engine keeps of a result event: cost, turns and the answer with the subtype. */
export interface RunOutcome {
  costMicros: number | null
  turns: number | null
  /**
   * The answer's fields, when it is valid, plus `subtype`; `answer_error` when it is not; `denied`,
   * the `denied` lesson details of the refused commands, when there are any.
   */
  result: Record<string, unknown>
}

/** Reads a parsed JSON value as a result event, or `null` when it is not one. */
export function toOutcome(value: unknown): RunOutcome | null {
  const event = ResultEvent(value)
  if (event instanceof type.errors) return null
  const answer = event.structured_output === undefined ? null : RunAnswer(event.structured_output)
  const valid = answer !== null && !(answer instanceof type.errors)
  const result: Record<string, unknown> = {
    ...(valid ? answer : {}),
    subtype: event.subtype,
    ...(answer instanceof type.errors ? { answer_error: answer.summary.slice(0, 500) } : {}),
  }
  // Only the CLI's own list may name refused commands, never a key the model put in its answer.
  delete result.denied
  const denied = deniedDetails(event.permission_denials)
  if (denied.length > 0) result.denied = denied
  return {
    costMicros: event.total_cost_usd === undefined
      ? null
      : Math.round(event.total_cost_usd * 1_000_000),
    turns: event.num_turns ?? null,
    result,
  }
}
