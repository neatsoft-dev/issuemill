/**
 * The engine's JSON columns. The old engine stores what its runs answered, so every value is
 * untrusted: anything malformed reads as empty and never throws.
 *
 * @module
 */
import { type DecisionChoice, DecisionOption, OPTIONS_MAX, parseDecision } from "@domain/engine"
import { type } from "arktype"

/** At most this many strings are kept from one JSON list. */
export const MAX_LIST = 50

const StringList = type(`unknown[]`).pipe((items) =>
  items.filter((item): item is string => typeof item === `string`).slice(0, MAX_LIST)
)

/**
 * The strings of a JSON list, such as `queue.waits_on` or a run's `result -> 'prs'`, at most
 * {@link MAX_LIST}; empty when the value is not a list.
 */
export function stringList(value: unknown): string[] {
  const out = StringList(value)
  return out instanceof type.errors ? [] : out
}

/**
 * An ask's options when they are a valid list of a decision's options (at most
 * {@link OPTIONS_MAX}, each with its label and detail and nothing else), else none.
 */
export function choicesOf(options: unknown): DecisionChoice[] {
  const out = DecisionOption.array().atMostLength(OPTIONS_MAX)(options)
  return out instanceof type.errors ? [] : out
}

/**
 * An ask's options and context when its question, options and context make a valid
 * {@link parseDecision | decision}, with every key the decision does not name dropped; `null`
 * otherwise.
 */
export function decisionOf(
  question: unknown,
  options: unknown,
  context: unknown,
): { options: DecisionChoice[]; context: string } | null {
  const out = parseDecision({ question, options, context })
  return out === null ? null : { options: out.options, context: out.context }
}
