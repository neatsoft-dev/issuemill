/// <reference lib="deno.ns" />
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { recordTimeZone, setInstall } from "@server/engine-settings/install.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * `engine_local_day` counts days in `ENGINE_TIME_ZONE` as the API stores it (`recordTimeZone`),
 * and in UTC before it does (docs/engine-runs.md, "The installation"). Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME`; it fails when they are missing rather than skipping.
 */

/** 18:00 UTC on 30 November: still the 30th in UTC, already 1 December in UTC+7. */
const AT = new Date(`2026-11-30T18:00:00.000Z`)

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_time_zone_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 2,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await body(sql)
  } finally {
    setInstall(TEST_INSTALL)
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

const dayOf = async (sql: postgres.Sql) =>
  (await sql<{ day: string }[]>`SELECT engine_local_day(${AT}) AS day`)[0].day

Deno.test(`the views' day follows the stored engine zone, and is UTC's without one`, async () => {
  await withSchema(async (sql) => {
    expect(await dayOf(sql)).toBe(`2026-12-01`)

    setInstall({ ...TEST_INSTALL, timeZone: `Europe/Berlin` })
    await recordTimeZone(sql)
    expect(await sql`SELECT zone FROM engine_time_zone`).toEqual([{ zone: `Europe/Berlin` }])
    expect(await dayOf(sql)).toBe(`2026-11-30`)

    setInstall({ ...TEST_INSTALL, timeZone: `Asia/Tokyo` })
    await recordTimeZone(sql)
    expect(await dayOf(sql)).toBe(`2026-12-01`)

    await sql`DELETE FROM engine_time_zone`
    expect(await dayOf(sql)).toBe(`2026-11-30`)
  })
})
