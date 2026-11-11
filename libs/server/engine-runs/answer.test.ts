/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { RESULT_JSON_SCHEMA, toOutcome } from "./answer.ts"
import { ANSWER } from "./testing/sample.ts"

const event = (fields: Record<string, unknown>) => ({
  type: `result`,
  subtype: `success`,
  total_cost_usd: 0.5,
  num_turns: 3,
  structured_output: ANSWER,
  ...fields,
})

Deno.test(`a result event gives the cost in micros, the turns and the answer`, () => {
  expect(toOutcome(event({}))).toEqual({
    costMicros: 500_000,
    turns: 3,
    result: { ...ANSWER, subtype: `success` },
  })
})

Deno.test(`an answer that breaks the schema keeps the cost but not its fields`, () => {
  const outcome = toOutcome(event({ structured_output: { ...ANSWER, status: `merged` } }))!
  expect(outcome.costMicros).toBe(500_000)
  expect(outcome.result.status).toBeUndefined()
  expect(outcome.result.subtype).toBe(`success`)
  expect(String(outcome.result.answer_error)).toContain(`status`)
})

Deno.test(`a result event without an answer keeps only its subtype`, () => {
  const outcome = toOutcome(event({ subtype: `error_max_turns`, structured_output: undefined }))
  expect(outcome?.result).toEqual({ subtype: `error_max_turns` })
})

Deno.test(`anything but a well-formed result event is none`, () => {
  for (
    const bad of [
      null,
      `result`,
      { type: `assistant` },
      event({ type: `assistant` }),
      event({ subtype: `` }),
      event({ subtype: `x`.repeat(65) }),
      event({ total_cost_usd: -0.01 }),
      event({ total_cost_usd: `1` }),
      event({ total_cost_usd: 1e9 }),
      event({ num_turns: 1.5 }),
    ]
  ) expect(toOutcome(bad)).toBeNull()
})

Deno.test(`the JSON schema for the model requires every answer field`, () => {
  const schema = RESULT_JSON_SCHEMA as { required: string[]; properties: Record<string, unknown> }
  expect(schema.required.sort()).toEqual(Object.keys(ANSWER).sort())
  expect(Object.keys(schema.properties)).toContain(`merge`)
})

Deno.test(`the JSON schema names no draft the CLI's validator refuses`, () => {
  expect(Object.keys(RESULT_JSON_SCHEMA)).not.toContain(`$schema`)
  expect(RESULT_JSON_SCHEMA).toMatchObject({ type: `object` })
})
