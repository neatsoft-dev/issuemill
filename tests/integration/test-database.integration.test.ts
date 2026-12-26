/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { migrationNames, MIGRATIONS_DIR } from "./migrations.ts"
import {
  changeDatabases,
  createMarked,
  createTestDatabase,
  dropOldBuilds,
  dropTestDatabase,
  templateName,
} from "./test-database.ts"

/** A build name whose UUID v7 time is `ageMs` ago; `tail` is the rest of the 32 hex digits. */
function buildName(ageMs: number, tail: string): string {
  const time = (Date.now() - ageMs).toString(16).padStart(12, `0`)
  return `seed_it_building_${time}${tail}`
}

Deno.test("dropOldBuilds drops old builds and copies and keeps fresh, in-use and unrelated ones", async () => {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const tail = () => uuidV7().replaceAll(`-`, ``).slice(12)
  const old = buildName(2 * 60 * 60 * 1000, tail())
  const fresh = buildName(1000, tail())
  const unparseable = `seed_it_building_zz${tail()}`
  const inUse = buildName(2 * 60 * 60 * 1000, tail())
  const copyName = (ageMs: number) =>
    buildName(ageMs, uuidV7().replaceAll(`-`, ``).slice(12))
      .replace(`seed_it_building_`, `fixture_test_`)
  const oldCopy = copyName(2 * 60 * 60 * 1000)
  const freshCopy = copyName(1000)
  // Named like an old copy, but this fixture did not make it.
  const foreign = copyName(2 * 60 * 60 * 1000)
  const names = [old, fresh, unparseable, inUse, oldCopy, freshCopy, foreign]
  let held: postgres.Sql | undefined
  try {
    for (const name of names) {
      const ours = name === oldCopy || name === freshCopy
      await changeDatabases(
        admin,
        () => ours ? createMarked(admin, name) : admin`CREATE DATABASE ${admin(name)}`,
      )
    }
    held = postgres({ ...settings, database: inUse, max: 1, onnotice: () => {} })
    await held`SELECT 1`
    await changeDatabases(admin, () => dropOldBuilds(admin))
    const left = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE datname IN ${admin(names)}
    `
    expect(left.map((row) => row.datname).sort()).toEqual(
      [foreign, fresh, freshCopy, inUse, unparseable].sort(),
    )
  } finally {
    await held?.end({ timeout: 5 })
    for (const name of names) {
      await dropTestDatabase(admin, name)
    }
    await admin.end({ timeout: 5 })
  }
})

/** `body` with an `admin` pool of one connection, a query on any database, and fresh copy names. */
async function withServer(
  body: (server: {
    admin: postgres.Sql
    tables: (database: string) => Promise<string[]>
    copyName: () => string
  }) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const made: string[] = []
  const copyName = () => {
    const name = `fixture_test_${uuidV7().replaceAll(`-`, ``)}`
    made.push(name)
    return name
  }
  const tables = async (database: string) => {
    const sql = postgres({ ...settings, database, max: 1, onnotice: () => {} })
    try {
      return (await sql<{ name: string }[]>`
        SELECT table_name || '.' || column_name AS name FROM information_schema.columns
        WHERE table_schema = 'public' ORDER BY name`).map(({ name }) => name)
    } finally {
      await sql.end({ timeout: 5 })
    }
  }
  try {
    await body({ admin, tables, copyName })
  } finally {
    for (const name of made) await dropTestDatabase(admin, name)
    await admin.end({ timeout: 5 })
  }
}

Deno.test("a changed text under the same file name gives the next copy the new schema", async () => {
  await withServer(async ({ admin, tables, copyName }) => {
    const [before, after] = [copyName(), copyName()]
    await createTestDatabase(admin, before, { given: { "1.sql": `CREATE TABLE a (old int)` } })
    await createTestDatabase(admin, after, { given: { "1.sql": `CREATE TABLE a (new int)` } })
    expect(await tables(before)).toEqual([`a.old`])
    expect(await tables(after)).toEqual([`a.new`])
  })
})

Deno.test("the migrations and schema.sql are named by the hash that covers their text", async () => {
  const files = async (paths: string[]) =>
    Object.fromEntries(
      await Promise.all(paths.map(async (path) => [path, await Deno.readTextFile(path)])),
    )
  const hash = async (given: Record<string, string>) =>
    (await templateName({ given })).split(`_`).at(-1)
  const migrations = await files(migrationNames().map((name) => `${MIGRATIONS_DIR}/${name}`))
  const schema = await files([`libs/server/db/schema.sql`])
  expect((await templateName(`migrations`)).split(`_`).at(-1)).toBe(
    await hash({ ...migrations, "time zone": TEST_INSTALL.timeZone }),
  )
  expect((await templateName(`schema.sql`)).split(`_`).at(-1)).toBe(await hash(schema))
})

Deno.test("a copy holds what its template holds and shares no later write with another copy", async () => {
  await withServer(async ({ admin, tables, copyName }) => {
    const source = { given: { "1.sql": `CREATE TABLE a (x int); INSERT INTO a VALUES (1)` } }
    const [one, two] = [copyName(), copyName()]
    await createTestDatabase(admin, one, source)
    const sql = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: one,
      max: 1,
      onnotice: () => {},
    })
    try {
      expect(await sql`SELECT x FROM a`).toEqual([{ x: 1 }])
      await sql`CREATE TABLE later (y int)`
    } finally {
      await sql.end({ timeout: 5 })
    }
    await createTestDatabase(admin, two, source)
    expect(await tables(two)).toEqual([`a.x`])
  })
})

Deno.test("SQL that fails half-way is never copied, and leaves no copy", async () => {
  await withServer(async ({ admin, copyName }) => {
    const name = copyName()
    const source = { given: { "1.sql": `CREATE TABLE a (x int)`, "2.sql": `SELECT broken` } }
    for (let run = 0; run < 2; run++) {
      await expect(createTestDatabase(admin, name, source)).rejects.toThrow(`broken`)
    }
    expect(await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`).toEqual([])
  })
})
