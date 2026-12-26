/**
 * A run's answer as the engine stores it (`runs.result`, `engine_runs.result`), with its snake_case
 * keys, and the decision inside it. The run writes the answer, so every reader treats it as
 * untrusted: {@link readRunResult} keeps each field that fits its type and drops the rest.
 *
 * @module
 */
import { type } from "arktype"

/** The most options a decision has. */
export const OPTIONS_MAX = 10

/** The longest option label, option detail and context, in UTF-16 units. */
export const LABEL_MAX = 200
export const DETAIL_MAX = 1000
export const CONTEXT_MAX = 4000

/** Text with something visible in it. */
const filled = type(/\S/)

/** One choice of a decision; keys it does not name are dropped. */
export const DecisionOption = type({
  "+": `delete`,
  label: filled.atMostLength(LABEL_MAX),
  detail: type(`string`).atMostLength(DETAIL_MAX),
})

/** One choice of a decision. */
export type DecisionOption = typeof DecisionOption.infer

/**
 * A run's question for the owner: a non-blank question, at least one and at most
 * {@link OPTIONS_MAX} options, the recommended one first, and a context. Keys it does not name are
 * dropped. The question's length is not checked: an ask shortens a long one rather than lose it.
 */
export const Decision = type({
  "+": `delete`,
  question: filled,
  options: DecisionOption.array().atLeastLength(1).atMostLength(OPTIONS_MAX),
  context: type(`string`).atMostLength(CONTEXT_MAX),
})

/** A run's question for the owner. */
export type Decision = typeof Decision.infer

/** `value` as a {@link Decision}, or `null` when it is not one; `value` itself is never changed. */
export function parseDecision(value: unknown): Decision | null {
  const decision = Decision(value)
  return decision instanceof type.errors ? null : decision
}

const Status = type(`'done' | 'parked' | 'blocked' | 'waiting' | 'failed'`)
const Text = type(`string`)
const NullableText = type(`string | null`)
const Merge = type({ pr: `string`, head: `string`, "after?": `string`, "release?": `string` })
const Watch = type({ pipeline: `string`, "after?": `string` })
/** A relation a planning run proposed; its `reason` is read by each reader as it likes. */
const Relation = type({ from: filled, to: filled, kind: filled, "reason?": `unknown` })
const DecisionField = Decision.or(`null`)

/**
 * Every field of a run's answer the engine writes or a reader reads, each optional, as the old
 * engine stored them. `order` and `relations` come from planning runs only.
 */
export const RunResult = type({
  "status?": Status,
  "summary?": Text,
  "prs?": Text.array(),
  "needs_owner?": NullableText,
  "injection?": NullableText,
  "noticed?": Text.array(),
  "alert?": NullableText,
  "good_news?": NullableText,
  /** A parked run's handoff for the next run. */
  "handoff?": NullableText,
  /** A waiting run's prerequisites, `owner/repo#n` each. */
  "waits_on?": Text.array(),
  /** A parked run's PRs to merge when they are green. */
  "merge?": Merge.array(),
  /** A parked run's Woodpecker pipelines to wait on, with the steps once each passes. */
  "watch?": Watch.array(),
  /** A blocked run's question for the owner, the recommended option first. */
  "decision?": DecisionField,
  /** A planning run's issues in the order it proposes. */
  "order?": Text.array(),
  /** A planning run's proposed relations between issues. */
  "relations?": Relation.array(),
})

/** A run's answer, every field optional. */
export type RunResult = typeof RunResult.infer

const JsonObject = type(`Record<string, unknown>`).narrow((value) => !Array.isArray(value))
const List = type(`unknown[]`)

/** `value` when it fits `field`, else `undefined`. */
function one<T>(field: (value: unknown) => T | type.errors, value: unknown): T | undefined {
  if (value === undefined) return undefined
  const out = field(value)
  return out instanceof type.errors ? undefined : out
}

/** The items of `value` that fit `item`; `undefined` when `value` is no list. */
function each<T>(item: (value: unknown) => T | type.errors, value: unknown): T[] | undefined {
  const list = List(value)
  if (list instanceof type.errors) return undefined
  return list.flatMap((entry) => {
    const out = item(entry)
    return out instanceof type.errors ? [] : [out]
  })
}

/**
 * A stored answer, read field by field: a field that does not fit {@link RunResult} reads as
 * `undefined` and the rest is kept, and a list keeps only its items that fit. `null` when `value` is no JSON
 * object. Each field is checked once, and keys the type does not name are never looked at, so the
 * cost is linear in the size of the named fields.
 */
export function readRunResult(value: unknown): RunResult | null {
  const r = JsonObject(value)
  if (r instanceof type.errors) return null
  return {
    status: one(Status, r.status),
    summary: one(Text, r.summary),
    prs: each(Text, r.prs),
    needs_owner: one(NullableText, r.needs_owner),
    injection: one(NullableText, r.injection),
    noticed: each(Text, r.noticed),
    alert: one(NullableText, r.alert),
    good_news: one(NullableText, r.good_news),
    handoff: one(NullableText, r.handoff),
    waits_on: each(Text, r.waits_on),
    merge: each(Merge, r.merge),
    watch: each(Watch, r.watch),
    decision: one(DecisionField, r.decision),
    order: each(Text, r.order),
    relations: each(Relation, r.relations),
  }
}
