/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { answerOf, CLOSED_MARK, markClosed, waitsOnOf } from "./read.ts"

Deno.test(`a run's result is read as its answer, missing fields as none`, () => {
  expect(answerOf({ summary: `s`, prs: [`p`], good_news: `g`, alert: `ignored` })).toEqual({
    summary: `s`,
    prs: [`p`],
    goodNews: `g`,
    needsOwner: null,
    injection: null,
  })
  expect(answerOf({ prs: null, needs_owner: `n`, injection: `i` })).toEqual({
    summary: null,
    prs: [],
    goodNews: null,
    needsOwner: `n`,
    injection: `i`,
  })
})

Deno.test(`no result, or a result that is no JSON object, reads as no answer`, () => {
  for (const result of [null, undefined, `text`, 3, [{ summary: `s` }]]) {
    expect(answerOf(result)).toBeNull()
  }
})

Deno.test(`a malformed field reads as none and the rest of the answer is kept`, () => {
  expect(answerOf({ summary: 3, prs: [`a`, 1], good_news: [`g`], needs_owner: `n` })).toEqual({
    summary: null,
    prs: [`a`],
    goodNews: null,
    needsOwner: `n`,
    injection: null,
  })
})

Deno.test(`waits_on reads as a list of strings, anything else as none`, () => {
  expect(waitsOnOf([`spy4x/seed#1`, `spy4x/seed#2`])).toEqual([`spy4x/seed#1`, `spy4x/seed#2`])
  for (const value of [null, `spy4x/seed#1`, { a: 1 }, [`a`, 2]]) {
    expect(waitsOnOf(value)).toEqual([])
  }
})

Deno.test(`a blocker known to be closed is marked closed, in any letter case`, () => {
  const closed = new Set([`acme/ringmaster-next#204`])
  expect(markClosed([`acme/RingMaster-next#204`, `spy4x/seed#2`], closed)).toEqual([
    `acme/RingMaster-next#204${CLOSED_MARK}`,
    `spy4x/seed#2`,
  ])
})
