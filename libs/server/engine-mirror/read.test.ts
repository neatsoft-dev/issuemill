/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { OPTIONS_MAX } from "@domain/engine"
import { parseResult } from "./read.ts"

const OPTION = { label: `Ship it`, detail: `merge today` }
const DECISION = { question: `Ship v2?`, options: [OPTION], context: `CI is green` }

Deno.test(`a run's result gives the summary, needs_owner, PRs and decision the tools show`, () => {
  expect(parseResult({ summary: `s`, needs_owner: `n`, prs: [`p`], decision: DECISION, x: 1 }))
    .toEqual({ summary: `s`, needsOwner: `n`, prs: [`p`], decision: DECISION })
})

Deno.test(`a malformed or blank field reads as none and the rest is kept`, () => {
  expect(parseResult({ summary: ` `, needs_owner: 7, prs: [`p`, 1], decision: { question: `?` } }))
    .toEqual({ summary: null, needsOwner: null, prs: [`p`], decision: null })
})

Deno.test(`a decision past the limits an ask holds reads as none`, () => {
  const decision = { ...DECISION, options: Array(OPTIONS_MAX + 1).fill(OPTION) }
  expect(parseResult({ summary: `s`, decision })).toEqual({
    summary: `s`,
    needsOwner: null,
    prs: [],
    decision: null,
  })
})

Deno.test(`a result that is no JSON object reads as none`, () => {
  for (const value of [null, `text`, 3, [DECISION]]) expect(parseResult(value)).toBeNull()
})
