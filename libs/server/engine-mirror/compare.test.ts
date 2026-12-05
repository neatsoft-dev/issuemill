/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { diffRows } from "./compare.ts"

Deno.test("rows are compared as multisets: order does not count, a duplicate does", () => {
  const a = { day: `2026-11-12`, cost_usd: 1.5 }
  const b = { day: `2026-11-11`, cost_usd: 0.25 }
  expect(diffRows(`v_daily_spend`, [a, b], [b, a])).toEqual({ onlySqlite: [], onlyPostgres: [] })
  expect(diffRows(`v_daily_spend`, [a, a], [a, b])).toEqual({ onlySqlite: [a], onlyPostgres: [b] })
})

Deno.test("v_goal's red_main, red periods in Postgres, is not compared; its other columns are", () => {
  const sqlite = { day: `2026-11-12`, reverts: 0, red_main: 2 }
  const periods = { ...sqlite, red_main: 1 }
  expect(diffRows(`v_goal`, [sqlite], [periods])).toEqual({ onlySqlite: [], onlyPostgres: [] })
  const reverted = { ...periods, reverts: 1 }
  expect(diffRows(`v_goal`, [sqlite], [reverted]).onlyPostgres).toEqual([reverted])
  expect(diffRows(`v_red_main`, [sqlite], [periods]).onlyPostgres).toEqual([periods])
})

Deno.test("v_red_main leaves out the renamed repository's rows on both sides, no other repository's", () => {
  const red = { day: `2026-11-28`, repo: `spy4x/ringmaster`, red_merges: 1, prs: `a` }
  const renamed = [
    { ...red, repo: `spy4x/ringmaster-next` },
    { ...red, repo: `spy4x/ringmaster-prototype`, prs: `b` },
    { ...red, repo: `spy4x/issuemill`, prs: `c` },
  ]
  expect(diffRows(`v_red_main`, renamed, [red])).toEqual({ onlySqlite: [], onlyPostgres: [] })
  const seed = { ...red, repo: `acme/seed` }
  expect(diffRows(`v_red_main`, [seed], [{ ...seed, red_merges: 2 }]).onlySqlite).toEqual([seed])
  expect(diffRows(`v_goal`, [red], []).onlySqlite).toEqual([red])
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
