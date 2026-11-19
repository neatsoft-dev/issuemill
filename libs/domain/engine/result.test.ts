import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import {
  CONTEXT_MAX,
  DETAIL_MAX,
  LABEL_MAX,
  OPTIONS_MAX,
  parseDecision,
  readRunResult,
} from "./result.ts"

const OPTION = { label: `Ship it`, detail: `merge today` }
const DECISION = { question: `Ship v2?`, options: [OPTION], context: `CI is green` }

/** `depth` lists, each inside the next. */
function nested(depth: number): unknown {
  let value: unknown = `x`
  for (let i = 0; i < depth; i++) value = [value]
  return value
}

describe(`parseDecision`, () => {
  it(`needs a visible question and one to ten options within the length limits`, () => {
    expect(parseDecision(DECISION)).toEqual(DECISION)
    expect(parseDecision({ ...DECISION, options: Array(OPTIONS_MAX).fill(OPTION) })).not.toBeNull()
    for (
      const bad of [
        { ...DECISION, question: `  ` },
        { ...DECISION, options: [] },
        { ...DECISION, options: [{ label: ` `, detail: `` }] },
        { ...DECISION, options: Array(OPTIONS_MAX + 1).fill(OPTION) },
        { ...DECISION, options: [{ ...OPTION, label: `l`.repeat(LABEL_MAX + 1) }] },
        { ...DECISION, options: [{ ...OPTION, detail: `d`.repeat(DETAIL_MAX + 1) }] },
        { ...DECISION, context: `x`.repeat(CONTEXT_MAX + 1) },
        null,
        `ship it`,
      ]
    ) expect(parseDecision(bad)).toBeNull()
  })

  it(`drops undeclared keys without changing the value it read`, () => {
    const value = { ...DECISION, extra: 1, options: [{ ...OPTION, extra: 2 }] }
    expect(parseDecision(value)).toEqual(DECISION)
    expect(value.extra).toBe(1)
    expect(value.options[0].extra).toBe(2)
  })
})

describe(`readRunResult`, () => {
  it(`reads every field that fits its type`, () => {
    const answer = {
      status: `blocked`,
      summary: `s`,
      prs: [`p`],
      needs_owner: null,
      injection: `i`,
      noticed: [`n`],
      alert: null,
      good_news: `g`,
      handoff: `h`,
      waits_on: [`spy4x/seed#1`],
      merge: [{ pr: `spy4x/seed#2`, head: `abc` }],
      watch: [{ pipeline: `https://ci.antonshubin.com/repos/1/pipeline/2`, after: `deploy` }],
      decision: DECISION,
      order: [`spy4x/seed#3`],
      relations: [{ from: `a`, to: `b`, kind: `blocked_by`, reason: `r` }],
    }
    expect(readRunResult(answer)).toEqual(answer)
  })

  it(`leaves a malformed field out and keeps the rest`, () => {
    const r = readRunResult({
      status: `merged`,
      summary: 3,
      prs: `spy4x/seed#1`,
      needs_owner: `Rotate the key`,
      decision: { ...DECISION, options: Array(OPTIONS_MAX + 1).fill(OPTION) },
    })
    expect(r).toEqual({
      status: undefined,
      summary: undefined,
      prs: undefined,
      needs_owner: `Rotate the key`,
      injection: undefined,
      noticed: undefined,
      alert: undefined,
      good_news: undefined,
      handoff: undefined,
      waits_on: undefined,
      merge: undefined,
      watch: undefined,
      decision: undefined,
      order: undefined,
      relations: undefined,
    })
  })

  it(`keeps only the items of a list that fit`, () => {
    const r = readRunResult({
      prs: [`a`, 1, null, `b`],
      merge: [{ pr: `x`, head: `h` }, { pr: 1 }],
      relations: [{ from: `a`, to: `b`, kind: `k` }, { from: ` `, to: `b`, kind: `k` }],
    })
    expect(r?.prs).toEqual([`a`, `b`])
    expect(r?.merge).toEqual([{ pr: `x`, head: `h` }])
    expect(r?.relations).toEqual([{ from: `a`, to: `b`, kind: `k` }])
  })

  it(`reads anything but a JSON object as no answer`, () => {
    for (const value of [null, undefined, `text`, 3, [], [{ summary: `s` }]]) {
      expect(readRunResult(value)).toBeNull()
    }
  })

  it(`reads a huge or deeply nested answer without walking what it does not keep`, () => {
    const deep = nested(100_000)
    const r = readRunResult({
      summary: `s`,
      prs: Array(100_000).fill(`p`),
      noticed: deep,
      alert: deep,
      decision: { ...DECISION, context: deep },
      extra: deep,
    })
    expect(r?.summary).toBe(`s`)
    expect(r?.prs).toHaveLength(100_000)
    expect(r?.noticed).toEqual([])
    expect(r?.alert).toBeUndefined()
    expect(r?.decision).toBeUndefined()
  })
})
