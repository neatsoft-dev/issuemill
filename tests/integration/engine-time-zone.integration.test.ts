import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { publishTimeZone, recordTimeZone, setInstall } from "@server/engine-settings/install.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * `engine_local_day` counts days in the connection's `issuemill.time_zone`, which the API makes the
 * database's default (`publishTimeZone`), else in `ENGINE_TIME_ZONE` as the API stores it
 * (`recordTimeZone`), and in UTC before it does (docs/engine-runs.md, "The installation").
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails when they are missing rather than
 * skipping.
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

/** The day of {@link AT} on one connection whose `issuemill.time_zone` is `zone`. */
const dayWithSetting = (sql: postgres.Sql, zone: string) =>
  sql.begin(async (tx) => {
    await tx`SELECT set_config('issuemill.time_zone', ${zone}, true)`
    return (await tx<{ day: string }[]>`SELECT engine_local_day(${AT}) AS day`)[0].day
  })

Deno.test(`the issuemill.time_zone setting wins over the stored zone`, async () => {
  await withSchema(async (sql) => {
    // The stored zone is the tests' UTC+7, where AT is already 1 December.
    expect(await dayWithSetting(sql, `Europe/Berlin`)).toBe(`2026-11-30`)
    await sql`DELETE FROM engine_time_zone`
    expect(await dayWithSetting(sql, `Asia/Tokyo`)).toBe(`2026-12-01`)
  })
})

Deno.test(`an empty issuemill.time_zone setting falls back to the stored zone`, async () => {
  await withSchema(async (sql) => {
    expect(await dayWithSetting(sql, ``)).toBe(`2026-12-01`)
  })
})

Deno.test(`a missing time gives no day`, async () => {
  await withSchema(async (sql) => {
    expect(await sql`SELECT engine_local_day(NULL) AS day`).toEqual([{ day: null }])
    expect(
      await sql.begin(async (tx) => {
        await tx`SELECT set_config('issuemill.time_zone', 'Europe/Berlin', true)`
        return await tx`SELECT engine_local_day(NULL) AS day`
      }),
    ).toEqual([{ day: null }])
  })
})

Deno.test(`engine_local_day is folded into the query, so it costs no call per row`, async () => {
  await withSchema(async (sql) => {
    const plan = await sql.unsafe<{ "QUERY PLAN": string }[]>(
      `EXPLAIN (VERBOSE) SELECT engine_local_day(at) FROM engine_api_calls`,
    )
    const text = plan.map((row) => row[`QUERY PLAN`]).join(`\n`)
    expect(text).toContain(`current_setting('issuemill.time_zone'`)
    expect(text).not.toContain(`engine_local_day`)
  })
})

Deno.test(`publishTimeZone makes the engine zone the database's default for new connections`, async () => {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const database = `issuemill_tz_${uuidV7().replaceAll(`-`, ``)}`
  const open = () => postgres({ ...settings, database, max: 1, onnotice: () => {} })
  const settingOf = async () => {
    const fresh = open()
    try {
      return (await fresh<{ zone: string | null }[]>`
        SELECT current_setting('issuemill.time_zone', true) AS zone`)[0].zone
    } finally {
      await fresh.end({ timeout: 5 })
    }
  }
  try {
    await admin`CREATE DATABASE ${admin(database)}`
    const sql = open()
    try {
      setInstall({ ...TEST_INSTALL, timeZone: `Europe/Berlin` })
      await publishTimeZone(sql)
      expect(await settingOf()).toBe(`Europe/Berlin`)
      setInstall({ ...TEST_INSTALL, timeZone: `Asia/Tokyo` })
      await publishTimeZone(sql)
      await publishTimeZone(sql)
      expect(await settingOf()).toBe(`Asia/Tokyo`)
      expect(
        await admin`
          SELECT s.setconfig FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase
          WHERE d.datname = ${database} AND s.setrole = 0`,
      ).toEqual([{ setconfig: [`issuemill.time_zone=Asia/Tokyo`] }])
    } finally {
      await sql.end({ timeout: 5 })
    }
  } finally {
    setInstall(TEST_INSTALL)
    await admin`DROP DATABASE IF EXISTS ${admin(database)} WITH (FORCE)`
    await admin.end({ timeout: 5 })
  }
})

Deno.test(`publishTimeZone sets the zone of a database whose name holds quotes, a semicolon and a space`, async () => {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const database = `tz"q'x; DROP ${uuidV7().replaceAll(`-`, ``)}`
  try {
    await admin`CREATE DATABASE ${admin(database)}`
    const sql = postgres({ ...settings, database, max: 1, onnotice: () => {} })
    try {
      setInstall({ ...TEST_INSTALL, timeZone: `Asia/Tokyo` })
      await publishTimeZone(sql)
    } finally {
      await sql.end({ timeout: 5 })
    }
    expect(
      await admin`
        SELECT s.setconfig FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase
        WHERE d.datname = ${database} AND s.setrole = 0`,
    ).toEqual([{ setconfig: [`issuemill.time_zone=Asia/Tokyo`] }])
  } finally {
    setInstall(TEST_INSTALL)
    await admin`DROP DATABASE IF EXISTS ${admin(database)} WITH (FORCE)`
    await admin.end({ timeout: 5 })
  }
})
