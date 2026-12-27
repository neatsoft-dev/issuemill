import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type } from "arktype"
import type postgres from "postgres"
import { announceEngineChange, ENGINE_CHANGE_CHANNEL, engineChangeSchema } from "./change-notify.ts"

/** A stand-in for a transaction that records each query's values. */
function recordingSql() {
  const calls: unknown[][] = []
  const sql = (_strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push(values)
    return Promise.resolve([])
  }
  return { sql: sql as unknown as postgres.Sql, calls }
}

describe(`engine change hint`, () => {
  it(`accepts a positive whole count only`, () => {
    expect(engineChangeSchema({ changed: 3 })).toEqual({ changed: 3 })
    expect(engineChangeSchema({ changed: 3, schema: `public` })).toEqual({
      changed: 3,
      schema: `public`,
    })
    expect(engineChangeSchema({ changed: 3, schema: 7 })).toBeInstanceOf(type.errors)
    for (
      const payload of [{ changed: 0 }, { changed: 1.5 }, { changed: `3` }, {}, null, {
        changed: 1,
        extra: true,
      }, { changed: 2 ** 53 }]
    ) {
      expect(engineChangeSchema(payload)).toBeInstanceOf(type.errors)
    }
  })

  it(`announces the count on the engine channel when rows changed`, async () => {
    const { sql, calls } = recordingSql()
    await announceEngineChange(sql, 4)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain(ENGINE_CHANGE_CHANNEL)
    expect(calls[0]).toContain(4)
  })

  it(`announces nothing when no row changed`, async () => {
    const { sql, calls } = recordingSql()
    await announceEngineChange(sql, 0)
    expect(calls).toEqual([])
  })
})
