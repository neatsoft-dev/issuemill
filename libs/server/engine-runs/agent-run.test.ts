import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { type AgentRunDeps, main, USAGE } from "./agent-run.ts"

const RUN_ID = `0193a5c0-0000-7000-8000-000000000001`

/**
 * Deps whose database and `gh` throw when touched, with `ENGINE_RUN_ID` set to `runId`, or unset
 * for null.
 */
function untouched(runId: string | null = RUN_ID): AgentRunDeps {
  const sql = new Proxy({}, {
    get() {
      throw new Error(`touched the database`)
    },
  }) as postgres.Sql
  return {
    sql,
    env: { get: (name) => name === `ENGINE_RUN_ID` ? runId ?? undefined : undefined },
    github: { linkBlockedBy: () => Promise.reject(new Error(`touched gh`)) },
    now: () => new Date(`2026-11-30T00:00:00.000Z`),
  }
}

Deno.test(`push without a title and a body is refused with the usage, touching nothing`, async () => {
  for (const args of [[], [`Deploy done`], [`--urgent`, `Deploy done`], [`a`, `b`, `c`]]) {
    const outcome = await main([`push`, ...args], untouched())
    expect(outcome.code).toBe(1)
    expect(outcome.body).toEqual({
      success: false,
      error: `push needs a title and a body\n${USAGE}`,
    })
  }
})

Deno.test(`push refuses a blank body or a dash, which would mean standard input`, async () => {
  for (const body of [``, `  `, `\n`, `-`]) {
    const outcome = await main([`push`, `Deploy done`, body], untouched())
    expect(outcome.code).toBe(1)
    expect(outcome.body).toEqual({ success: false, error: `the body is empty\n${USAGE}` })
  }
})

Deno.test(`push refuses a blank or multi-line title as engine:push does`, async () => {
  for (const title of [``, `   `, `two\nlines`]) {
    const outcome = await main([`push`, title, `body`], untouched())
    expect(outcome.code).toBe(1)
    expect(outcome.body.success).toBe(false)
  }
})

Deno.test(`push refuses a body over ntfy's 4096 bytes`, async () => {
  const outcome = await main([`push`, `Title`, `é`.repeat(2049)], untouched())
  expect(outcome).toEqual({
    code: 1,
    body: { success: false, error: `the body is over 4096 bytes` },
  })
})

Deno.test(`push takes a body that starts with --, as text`, async () => {
  const outcome = await main([`push`, `Title`, `--not a flag`], untouched(null))
  expect(outcome).toEqual({
    code: 1,
    body: { success: false, error: `push works only inside a run (no ENGINE_RUN_ID)` },
  })
})

Deno.test(`push outside a run is refused before the database`, async () => {
  for (const runId of [null, ``, `not-a-run'; DROP TABLE runs; --`]) {
    const outcome = await main([`push`, `Title`, `body`], untouched(runId))
    expect(outcome).toEqual({
      code: 1,
      body: { success: false, error: `push works only inside a run (no ENGINE_RUN_ID)` },
    })
  }
})
