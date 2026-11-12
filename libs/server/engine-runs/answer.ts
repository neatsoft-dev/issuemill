/**
 * The two shapes a run hands back, checked with arktype because the CLI and the model write them:
 * the CLI's `result` event in `events.jsonl`, and the run's structured answer inside it. The answer
 * type is also the JSON schema `claude --json-schema` makes the model fill, so the two never drift.
 *
 * @module
 */
import { type } from "arktype"
import { deniedDetails } from "@server/engine-lessons/lessons.ts"

const nullableText = `string | null` as const

/** The run's final answer: the fields the old engine's result schema had. */
export const RunAnswer = type({
  status: `'done' | 'parked' | 'blocked' | 'waiting' | 'failed'`,
  summary: `string`,
  prs: `string[]`,
  needs_owner: nullableText,
  injection: nullableText,
  noticed: `string[]`,
  alert: nullableText,
  good_news: nullableText,
  /** A parked run's handoff for the next run. */
  handoff: nullableText,
  /** A waiting run's prerequisites, `owner/repo#n` each. */
  "waits_on?": `string[]`,
  /** A parked run's PRs to merge when they are green. */
  "merge?": type({ pr: `string`, head: `string`, "after?": `string` }).array(),
  /** A blocked run's question for the owner, the recommended option first. */
  decision: type({
    question: `string`,
    options: type({ label: `string`, detail: `string` }).array(),
    context: `string`,
  }).or(`null`),
})

/** A run's structured answer. */
export type RunAnswer = typeof RunAnswer.infer

/**
 * The schema `claude --json-schema` takes: {@link RunAnswer} as JSON Schema, without arktype's
 * `$schema` draft 2020-12 key, which the CLI's validator does not know and refuses.
 */
export const RESULT_JSON_SCHEMA = (() => {
  const { $schema: _draft, ...schema } = RunAnswer.toJsonSchema() as Record<string, unknown>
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
