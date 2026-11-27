/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import { BUDGET_SET_EVENT } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { main, sqlSettingsStore } from "@server/engine-settings/cli.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * `deno task engine:settings` (docs/homelab-engine-jobs.md, "Read and change the settings") on a
 * real Postgres with every migration applied: the read runs every reader, a set acts as the oldest
 * live administrator and writes the audit row the Limits page writes, and a refused set writes
 * nothing. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it
 * fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-27T20:00:00.000Z`)

/** Runs `body` on a fresh schema with every migration applied. */
async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_settings_cli_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 4,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** An account of `role`, as the users table holds it. */
async function account(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Owner', ${role} FROM auth_user RETURNING id`
  return Number(id)
}

const run = (sql: postgres.Sql, line: string) =>
  main(line ? line.split(` `) : [], { store: sqlSettingsStore(sql), now: () => NOW })

Deno.test(`engine:settings reads every setting and sets the budget as the oldest live administrator`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.OPERATOR)
    const blocked = await account(sql, UserRole.ADMIN)
    await sql`UPDATE users SET blocked_at = now() WHERE id = ${blocked}`
    const owner = await account(sql, UserRole.ADMIN)
    await account(sql, UserRole.ADMIN)

    const read = await run(sql, ``)
    expect(read.code).toBe(0)
    const output = (read.body as { output: { budget: { usd: number; todayUsd: number } } }).output
    expect(output.budget.todayUsd).toBe(0)
    expect(read.body).toMatchObject({
      success: true,
      output: { pause: { reason: null, until: null }, usage: [], projects: [] },
    })

    const set = await run(sql, `set budget ${output.budget.usd + 7}`)
    expect(set).toMatchObject({ code: 0, body: { success: true } })
    expect(
      await sql`
        SELECT event_kind, actor_user_id, request_id, entity_type, details FROM audit_events`,
    ).toEqual([{
      event_kind: BUDGET_SET_EVENT,
      actor_user_id: owner,
      request_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7/),
      entity_type: `engine`,
      details: { old: output.budget.usd, new: output.budget.usd + 7 },
    }])

    const bad = await run(sql, `set budget lots`)
    expect(bad).toMatchObject({ code: 1, body: { code: `BUDGET_INVALID` } })
    expect((await sql`SELECT count(*)::int AS n FROM audit_events`)[0].n).toBe(1)
  })
})

Deno.test(`engine:settings sets nothing when no live administrator exists`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.OPERATOR)
    const outcome = await run(sql, `set budget 10`)
    expect(outcome.code).toBe(1)
    expect((await sql`SELECT count(*)::int AS n FROM audit_events`)[0].n).toBe(0)
  })
})
