import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { isDecision, MAX_LIST, stringList } from "./json.ts"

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

describe(`isDecision`, () => {
  const option = { label: `Ship it`, detail: `` }

  it(`accepts a question, a string context and one labelled option`, () => {
    expect(isDecision(`Which?`, [option], ``)).toBe(true)
  })

  it(`refuses no options, a blank label, a blank question or a missing detail`, () => {
    expect(isDecision(`Which?`, [], ``)).toBe(false)
    expect(isDecision(`Which?`, [{ label: ` `, detail: `` }], ``)).toBe(false)
    expect(isDecision(` `, [option], ``)).toBe(false)
    expect(isDecision(`Which?`, [{ label: `Ship it` }], ``)).toBe(false)
    expect(isDecision(`Which?`, `not a list`, ``)).toBe(false)
  })
})
