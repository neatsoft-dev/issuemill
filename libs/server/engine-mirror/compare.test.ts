/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { diffRows } from "./compare.ts"

Deno.test("rows are compared as multisets: order does not count, a duplicate does", () => {
  const a = { day: `2026-11-12`, cost_usd: 1.5 }
  const b = { day: `2026-11-11`, cost_usd: 0.25 }
  expect(diffRows(`v_daily_spend`, [a, b], [b, a])).toEqual({ onlySqlite: [], onlyPostgres: [] })
  expect(diffRows(`v_daily_spend`, [a, a], [a, b])).toEqual({ onlySqlite: [a], onlyPostgres: [b] })
})

Deno.test("only a tolerant column may differ in its last digits, and only a little", () => {
  const sqlite = { id: `s`, tree_cost_usd: 0.30000000000000004, cost_usd: 0.1 }
  const close = { ...sqlite, tree_cost_usd: 0.3 }
  expect(diffRows(`v_session_rollup`, [sqlite], [close]).onlyPostgres).toEqual([])
  const far = { ...sqlite, tree_cost_usd: 0.31 }
  expect(diffRows(`v_session_rollup`, [sqlite], [far]).onlyPostgres).toEqual([far])
  const elsewhere = { ...sqlite, cost_usd: 0.10000000000000002 }
  expect(diffRows(`v_session_rollup`, [sqlite], [elsewhere]).onlyPostgres).toEqual([elsewhere])
})
