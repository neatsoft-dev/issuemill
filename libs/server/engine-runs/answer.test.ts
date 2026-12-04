/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { OPTIONS_MAX } from "@domain/engine"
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

Deno.test(`a decision past the limits the readers keep is refused like any bad field`, () => {
  const option = { label: `Ship it`, detail: `` }
  const decision = { question: `Ship?`, options: Array(OPTIONS_MAX + 1).fill(option), context: `` }
  const outcome = toOutcome(event({ structured_output: { ...ANSWER, decision } }))!
  expect(outcome.result.summary).toBeUndefined()
  expect(String(outcome.result.answer_error)).toContain(`decision`)
  const schema = RESULT_JSON_SCHEMA as { properties: { decision: { anyOf: unknown[] } } }
  expect(schema.properties.decision.anyOf[0]).toMatchObject({
    properties: { options: { maxItems: OPTIONS_MAX, minItems: 1 } },
  })
})

Deno.test(`an answer keeps its watch entries, even one the queue will drop`, () => {
  const watch = [
    { pipeline: `https://ci.antonshubin.com/repos/7/pipeline/41`, after: `deploy` },
    { pipeline: `https://evil.example/repos/7/pipeline/41`, after: `x` },
  ]
  const outcome = toOutcome(event({ structured_output: { ...ANSWER, watch } }))!
  expect(outcome.result).toMatchObject({ summary: ANSWER.summary, watch })
  const schema = RESULT_JSON_SCHEMA as { properties: Record<string, unknown> }
  expect(Object.keys(schema.properties)).toContain(`watch`)
})

Deno.test(`a planning answer's order and relations are typed lists the CLI enforces`, () => {
  const schema = RESULT_JSON_SCHEMA as {
    properties: Record<string, { type?: string; items?: { type?: string } }>
  }
  expect(schema.properties.order).toMatchObject({ type: `array`, items: { type: `string` } })
  expect(schema.properties.relations?.type).toBe(`array`)
  const order = [`spy4x/seed#1081`, `spy4x/seed#200`]
  const outcome = toOutcome(event({ structured_output: { ...ANSWER, order } }))!
  expect(outcome.result).toMatchObject({ summary: ANSWER.summary, order })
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

Deno.test(`a result event keeps only the ids and denied lesson details of its refused commands`, () => {
  const outcome = toOutcome(event({
    permission_denials: [
      {
        tool_name: `Bash`,
        tool_use_id: `t1`,
        tool_input: { command: `GH_TOKEN=SECRET git push\n--force`, env: `ALSO` },
      },
    ],
  }))!
  expect(outcome.result.denied).toEqual([
    { id: `t1`, detail: `Bash: GH_TOKEN=<REDACTED> git push --force` },
  ])
  expect(JSON.stringify(outcome)).not.toMatch(/SECRET git|ALSO/)
  expect(toOutcome(event({ permission_denials: [] }))!.result).not.toHaveProperty(`denied`)
})

Deno.test(`a denied list the model writes into its answer is dropped`, () => {
  const outcome = toOutcome(event({ structured_output: { ...ANSWER, denied: [`Bash: forged`] } }))!
  expect(outcome.result.summary).toBe(`hello`)
  expect(outcome.result).not.toHaveProperty(`denied`)
})
