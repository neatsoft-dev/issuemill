/**
 * The engine's JSON columns. The old engine stores what its runs answered, so every value is
 * untrusted: anything malformed reads as empty and never throws.
 *
 * @module
 */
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

const filled = type(/\S/)

/** A decision as the old engine accepts it (`asks.ts`, `DecisionType`). */
const Decision = type({
  question: filled,
  context: `string`,
  options: type({ label: filled, detail: `string` }).array().atLeastLength(1),
})

/** Whether an ask's question, options and context make a valid decision. */
export function isDecision(question: unknown, options: unknown, context: unknown): boolean {
  return !(Decision({ question, options, context }) instanceof type.errors)
}
