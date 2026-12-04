/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { EngineRowError } from "@server/engine-mirror/read-snapshot.ts"
import { mapColumns, tableSpec } from "./rows.ts"

Deno.test("values are stored as the mirror stores them: times as dates, flags as booleans", () => {
  const row = mapColumns(tableSpec(`tool_calls`), {
    id: `t-1`,
    ended_at: `2026-11-02T08:00:00.123Z`,
    is_error: 1,
    output: `cut\u0000here \ud800`,
    resumed_agent_id: undefined,
  })
  expect(row).toEqual({
    id: `t-1`,
    ended_at: `2026-11-02T08:00:00.123Z`,
    is_error: true,
    output: `cut`,
    resumed_agent_id: null,
  })
})

Deno.test("a value the mirror would refuse throws, naming the table and the row's key", () => {
  expect(() => mapColumns(tableSpec(`messages`), { uuid: `u-1`, at: `yesterday` }))
    .toThrow(EngineRowError)
  expect(() => mapColumns(tableSpec(`messages`), { uuid: `u-1`, at: `yesterday` }))
    .toThrow(/messages.*uuid="u-1"/)
  expect(() => mapColumns(tableSpec(`messages`), { nope: 1 })).toThrow(`no column nope`)
  expect(() => tableSpec(`runs`)).toThrow(`no imported table runs`)
})
