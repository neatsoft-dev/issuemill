/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { RETRO_TABLES } from "@server/engine-lessons/retro-role.ts"
import { createTestDatabase, dropTestDatabase } from "./test-database.ts"

/**
 * Checks that `RETRO_TABLES` matches both the migrated database's catalog and the tables/views
 * named in `retro-brief.md`, failing explicitly if any listed name is missing from the database.
 */
export function retroTableProblems(
  roleTables: readonly string[],
  created: ReadonlySet<string>,
  named: ReadonlySet<string>,
): { missing: string[]; expected: string[]; actual: string[] } {
  const missing = roleTables.filter((name) => !created.has(name)).sort()
  const expected = [...created.intersection(named)].sort()
  const actual = [...roleTables].sort()
  return { missing, expected, actual }
}

Deno.test(`the retro's role reads exactly the tables and views its brief names`, async () => {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const database = `retro_role_${uuidV7().replaceAll(`-`, ``)}`
  await createTestDatabase(admin, database)
  const sql = postgres({ ...settings, database, max: 1, onnotice: () => {} })
  try {
    const rows = await sql<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
    `
    const created = new Set(rows.map((row) => row.relname))
    const brief = await Deno.readTextFile(`libs/server/engine-lessons/retro-brief.md`)
    const named = new Set(brief.match(/(?<=`)\w+(?=`)/g))
    const { missing, expected, actual } = retroTableProblems(RETRO_TABLES, created, named)
    expect(
      missing,
      `RETRO_TABLES names tables or views missing from the migrated database.`,
    ).toEqual([])
    expect(actual).toEqual(expected)
  } finally {
    await sql.end({ timeout: 5 })
    await dropTestDatabase(admin, database)
    await admin.end({ timeout: 5 })
  }
})
