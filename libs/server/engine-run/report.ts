/**
 * A run's final answer (`engine_runs.result`). The old engine stored what the run wrote, so every
 * field is untrusted: anything malformed reads as empty and never throws.
 *
 * @module
 */
import { type } from "arktype"
import { type PlannedRelation, readRunResult, type RunReport } from "@domain/engine"
import { MAX_LIST } from "@server/engine-overview/json.ts"

/** At most this many characters are kept of one text the run wrote. */
export const MAX_TEXT = 20_000

const Filled = type(/\S/).pipe((text) => text.slice(0, MAX_TEXT))

/** `value` when it is a string with something besides white space, cut to {@link MAX_TEXT}. */
export function filledText(value: unknown): string | null {
  const out = Filled(value)
  return out instanceof type.errors ? null : out
}

/** The first {@link MAX_LIST} of `list`, each cut to {@link MAX_TEXT}; `[]` for none. */
const texts = (list: string[] = []) =>
  list.slice(0, MAX_LIST).map((text) => text.slice(0, MAX_TEXT))

/** `result` as a {@link RunReport}; `null` when there is none or it is not a JSON object. */
export function parseReport(json: string | null): RunReport | null {
  if (json === null) return null
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const r = readRunResult(value)
  if (r === null) return null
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
    relations: (r.relations ?? []).slice(0, MAX_LIST).map((relation): PlannedRelation => ({
      from: relation.from.slice(0, MAX_TEXT),
      to: relation.to.slice(0, MAX_TEXT),
      kind: relation.kind.slice(0, MAX_TEXT),
      reason: filledText(relation.reason) ?? ``,
    })),
  }
}
