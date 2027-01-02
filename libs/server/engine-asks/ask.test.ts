import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type } from "arktype"
import type postgres from "postgres"
import { PushKind } from "@server/engine-pushes/+lib.ts"
import { answerLink, AskInputType, askPush, clipQuestion, pushAsk, QUESTION_MAX } from "./ask.ts"

const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })

const OPTION = { label: `Ship it`, detail: `merge today` }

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

Deno.test(`an ask is a known kind with a short visible question; only a decision has options`, () => {
  expect(invalid(ASK)).toBe(false)
  expect(invalid({ ...ASK, kind: `decision`, options: [OPTION] })).toBe(false)
  expect(invalid({ ...ASK, kind: `decision` })).toBe(true)
  expect(invalid({ ...ASK, options: [OPTION] })).toBe(true)
  expect(invalid({ ...ASK, kind: `manual` })).toBe(true)
  expect(invalid({ ...ASK, kind: `injection` })).toBe(true)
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

Deno.test(`a decision's push names the project and links the panel's Now page`, () => {
  const link = answerLink(env({ DOMAIN: `rm.example.com`, ENV: `prod` }))
  expect(link).toBe(`https://rm.example.com/`)
  expect(askPush(`seed`, `Ship v2?`, link)).toEqual({
    kind: PushKind.Ask,
    title: `seed: decision needed`,
    body: `Ship v2?\nAnswer: https://rm.example.com/`,
  })
  expect(answerLink(env({ DOMAIN: `app.localhost:8000`, ENV: `dev` }))).toBe(
    `http://app.localhost:8000/`,
  )
})

Deno.test(`without a usable DOMAIN the push names the place instead of a broken link`, () => {
  const place = `the panel's Now page, "Needs you"`
  expect(answerLink(env({}))).toBe(place)
  expect(answerLink(env({ DOMAIN: `https://x.example/evil?` }))).toBe(place)
})

Deno.test(`a sent push whose ask cannot be marked still answers sent`, async () => {
  const sql = (() => {
    throw new Error(`the database is gone`)
  }) as unknown as postgres.Sql
  const sent = { sent: true, detail: `sent to ENGINE_NTFY_TOPIC` }
  const ask = { id: `01990000-0000-7000-8000-000000000001`, project: `seed`, question: `Ship?` }
  const calls: unknown[][] = []
  const push = (...args: unknown[]) => {
    calls.push(args)
    return Promise.resolve(sent)
  }
  expect(await pushAsk(sql, push, ask, `link`, null)).toEqual(sent)
  expect(calls).toEqual([[askPush(`seed`, `Ship?`, `link`), null, ask.id]])
})
