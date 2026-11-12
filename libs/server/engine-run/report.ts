/**
 * A run's final answer (`engine_runs.result`). The old engine stored what the run wrote, so every
 * field is untrusted: anything malformed reads as empty and never throws.
 *
 * @module
 */
import { type } from "arktype"
import type { PlannedRelation, RunReport } from "@domain/engine"
import { MAX_LIST, stringList } from "@server/engine-overview/json.ts"

/** At most this many characters are kept of one text the run wrote. */
export const MAX_TEXT = 20_000

const Filled = type(/\S/).pipe((text) => text.slice(0, MAX_TEXT))

/** `value` when it is a string with something besides white space, cut to {@link MAX_TEXT}. */
export function filledText(value: unknown): string | null {
  const out = Filled(value)
  return out instanceof type.errors ? null : out
}

const Answer = type(`Record<string, unknown>`).narrow((value) => !Array.isArray(value))

const Relation = type({ from: Filled, to: Filled, kind: Filled, "reason?": `unknown` })

/** The strings of a JSON list, at most {@link MAX_LIST}, each cut to {@link MAX_TEXT}. */
const texts = (value: unknown) => stringList(value).map((text) => text.slice(0, MAX_TEXT))

/** The relations a planning run proposed; one without `from`, `to` or `kind` is left out. */
function relations(value: unknown): PlannedRelation[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const out = Relation(item)
    if (out instanceof type.errors) return []
    return [{ from: out.from, to: out.to, kind: out.kind, reason: filledText(out.reason) ?? `` }]
  }).slice(0, MAX_LIST)
}

/** `result` as a {@link RunReport}; `null` when there is none or it is not a JSON object. */
export function parseReport(json: string | null): RunReport | null {
  if (json === null) return null
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const r = Answer(value)
  if (r instanceof type.errors) return null
  return {
    summary: filledText(r.summary),
    prs: texts(r.prs),
    needsOwner: filledText(r.needs_owner),
    injection: filledText(r.injection),
    noticed: texts(r.noticed).filter((item) => /\S/.test(item)),
    alert: filledText(r.alert),
    goodNews: filledText(r.good_news),
    handoff: filledText(r.handoff),
    waitsOn: texts(r.waits_on),
    order: texts(r.order),
    relations: relations(r.relations),
  }
}
