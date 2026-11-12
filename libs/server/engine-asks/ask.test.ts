/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { type } from "arktype"
import { PushKind } from "@server/engine-pushes/push.ts"
import {
  answerLink,
  AskInputType,
  askPush,
  clipQuestion,
  CONTEXT_MAX,
  OPTIONS_MAX,
  parseDecision,
  QUESTION_MAX,
} from "./ask.ts"

const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })

const OPTION = { label: `Ship it`, detail: `merge today` }
const DECISION = { question: `Ship v2?`, options: [OPTION], context: `CI is green` }

const ASK = {
  project: `seed`,
  source: `ask:session`,
  kind: `action`,
  question: `Rotate the key`,
  issue: null,
  runId: null,
  options: [],
  context: ``,
}

const invalid = (value: unknown) => AskInputType(value) instanceof type.errors

Deno.test(`a decision needs a question and one to ten labelled options`, () => {
  expect(parseDecision(DECISION)).toEqual(DECISION)
  expect(parseDecision({ ...DECISION, question: `  ` })).toBeNull()
  expect(parseDecision({ ...DECISION, options: [] })).toBeNull()
  expect(parseDecision({ ...DECISION, options: [{ label: ` `, detail: `` }] })).toBeNull()
  expect(parseDecision({ ...DECISION, options: Array(OPTIONS_MAX).fill(OPTION) })).not.toBeNull()
  expect(parseDecision({ ...DECISION, options: Array(OPTIONS_MAX + 1).fill(OPTION) })).toBeNull()
  expect(parseDecision({ ...DECISION, context: `x`.repeat(CONTEXT_MAX + 1) })).toBeNull()
  expect(parseDecision(null)).toBeNull()
  expect(parseDecision(`ship it`)).toBeNull()
})

Deno.test(`a decision drops undeclared keys without changing the answer it read`, () => {
  const value = { ...DECISION, extra: 1, options: [{ ...OPTION, extra: 2 }] }
  expect(parseDecision(value)).toEqual(DECISION)
  expect(value.extra).toBe(1)
  expect(value.options[0].extra).toBe(2)
})

Deno.test(`an ask is a known kind with a short visible question; only a decision has options`, () => {
  expect(invalid(ASK)).toBe(false)
  expect(invalid({ ...ASK, kind: `decision`, options: [OPTION] })).toBe(false)
  expect(invalid({ ...ASK, kind: `decision` })).toBe(true)
  expect(invalid({ ...ASK, options: [OPTION] })).toBe(true)
  expect(invalid({ ...ASK, kind: `manual` })).toBe(true)
  expect(invalid({ ...ASK, question: ` ` })).toBe(true)
  expect(invalid({ ...ASK, question: `x`.repeat(QUESTION_MAX) })).toBe(false)
  expect(invalid({ ...ASK, question: `x`.repeat(QUESTION_MAX + 1) })).toBe(true)
  expect(invalid({ ...ASK, issue: `spy4x/seed#12` })).toBe(false)
  expect(invalid({ ...ASK, issue: `seed#12` })).toBe(true)
  expect(invalid({ ...ASK, runId: `not-a-uuid` })).toBe(true)
  expect(invalid({ ...ASK, project: `` })).toBe(true)
})

Deno.test(`a long question is cut to the longest one an ask holds, with an ellipsis`, () => {
  expect(clipQuestion(`  Rotate the key \n`)).toBe(`Rotate the key`)
  const clipped = clipQuestion(`y`.repeat(QUESTION_MAX + 50))
  expect(clipped).toHaveLength(QUESTION_MAX)
  expect(clipped.endsWith(`…`)).toBe(true)
  expect(clipQuestion(`z`.repeat(QUESTION_MAX))).toBe(`z`.repeat(QUESTION_MAX))
})

Deno.test(`a decision's push names the project and links the panel's dashboard`, () => {
  const link = answerLink(env({ DOMAIN: `rm.example.com`, ENV: `prod` }))
  expect(link).toBe(`https://rm.example.com/dashboard`)
  expect(askPush(`seed`, `Ship v2?`, link)).toEqual({
    kind: PushKind.Ask,
    title: `seed: decision needed`,
    body: `Ship v2?\nAnswer: https://rm.example.com/dashboard`,
  })
  expect(answerLink(env({ DOMAIN: `app.localhost:8000`, ENV: `dev` }))).toBe(
    `http://app.localhost:8000/dashboard`,
  )
})

Deno.test(`without a usable DOMAIN the push names the place instead of a broken link`, () => {
  const place = `the panel's dashboard, "Waiting on you"`
  expect(answerLink(env({}))).toBe(place)
  expect(answerLink(env({ DOMAIN: `https://x.example/evil?` }))).toBe(place)
})
