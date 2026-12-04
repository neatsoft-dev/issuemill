import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { CONTEXT_MAX, OPTIONS_MAX } from "@domain/engine"
import { decisionOf, MAX_LIST, stringList } from "./json.ts"

describe(`stringList`, () => {
  it(`keeps only the strings of a list`, () => {
    expect(stringList([`a`, 1, null, { x: 1 }, `b`])).toEqual([`a`, `b`])
  })

  it(`reads anything that is not a list as empty`, () => {
    for (const value of [null, undefined, `a`, 3, { prs: [`a`] }]) {
      expect(stringList(value)).toEqual([])
    }
  })

  it(`keeps at most ${MAX_LIST} strings of a huge list`, () => {
    const list = stringList(Array.from({ length: 100_000 }, (_, i) => `pr ${i}`))
    expect(list).toHaveLength(MAX_LIST)
    expect(list.at(-1)).toBe(`pr ${MAX_LIST - 1}`)
  })
})

describe(`decisionOf`, () => {
  const option = { label: `Ship it`, detail: `` }

  it(`gives a valid decision's options and context`, () => {
    expect(decisionOf(`Which?`, [option], `Why`)).toEqual({ options: [option], context: `Why` })
  })

  it(`refuses no options, a blank label or question, or a missing or wrong-typed field`, () => {
    expect(decisionOf(`Which?`, [], ``)).toBeNull()
    expect(decisionOf(`Which?`, [{ label: ` `, detail: `` }], ``)).toBeNull()
    expect(decisionOf(` `, [option], ``)).toBeNull()
    expect(decisionOf(`Which?`, [{ label: `Ship it` }], ``)).toBeNull()
    expect(decisionOf(`Which?`, [{ label: `Ship it`, detail: 3 }], ``)).toBeNull()
    expect(decisionOf(`Which?`, `not a list`, ``)).toBeNull()
    expect(decisionOf(`Which?`, [option], null)).toBeNull()
  })

  it(`refuses a decision past the limits an ask holds`, () => {
    expect(decisionOf(`Which?`, Array(OPTIONS_MAX).fill(option), ``)).not.toBeNull()
    expect(decisionOf(`Which?`, Array(OPTIONS_MAX + 1).fill(option), ``)).toBeNull()
    expect(decisionOf(`Which?`, [option], `c`.repeat(CONTEXT_MAX + 1))).toBeNull()
  })

  it(`drops every key of an option the decision does not name`, () => {
    const options = [{ ...option, href: `javascript:alert(1)`, nested: { deep: [1] } }]
    expect(decisionOf(`Which?`, options, ``)?.options).toEqual([option])
  })
})
