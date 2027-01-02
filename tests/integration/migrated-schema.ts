import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { recordTimeZone } from "@server/engine-settings/install.ts"
import { applyMigrations } from "./migrations.ts"
import {
  changeDatabases,
  createMarked,
  createTestDatabase,
  dropTestDatabase,
} from "./test-database.ts"

interface Fixture {
  max: number
  camel?: boolean
  appMax?: number
  seed?: (sql: postgres.Sql) => Promise<void>
}

type Case = (sql: postgres.Sql, app: postgres.Sql, schema: string) => Promise<void>

/**
 * One database per serial test file, copied ready-made ({@link createTestDatabase}). Each case gets
 * new pools so session settings, prepared statements and locks cannot cross cases. Use
 * withFreshSchema for DDL, and for partial migrations, which run on an empty database.
 *
 * The tables are in a schema named like the database, and `public` is empty, so a case can tell its
 * own change notices from another file's. A connection a case opens itself needs
 * `database: schema`: Postgres delivers a notice inside one database only.
 */
export function migratedSchema({ max, camel, appMax, seed }: Fixture) {
  let shared: string | undefined

  Deno.test.afterAll(async () => {
    if (shared) await drop(shared)
  })

  async function drop(schema: string) {
    const admin = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      max: 1,
      onnotice: () => {},
    })
    try {
      await dropTestDatabase(admin, schema)
    } finally {
      await admin.end({ timeout: 5 })
    }
  }

  async function create(schema: string, names?: readonly string[]) {
    const settings = {
      ...buildPostgresOptions(requireDbConnection()),
      max: 1,
      onnotice: () => {},
    }
    const admin = postgres(settings)
    const own = postgres({ ...settings, database: schema })
    try {
      if (names) {
        await changeDatabases(admin, () => createMarked(admin, schema))
        await own`CREATE SCHEMA ${own(schema)}`
        await own`SELECT set_config('search_path', ${schema}, false)`
        await applyMigrations(own, names)
      } else {
        await createTestDatabase(admin, schema)
        await own`ALTER SCHEMA public RENAME TO ${own(schema)}`
        await own`CREATE SCHEMA public`
        await own`GRANT USAGE ON SCHEMA public TO PUBLIC`
      }
    } finally {
      await Promise.all([own.end({ timeout: 5 }), admin.end({ timeout: 5 })])
    }
  }

  /** Only publish a shared database once it is complete. */
  async function run(body: Case, fresh: boolean, names?: readonly string[]) {
    const reuse = fresh ? undefined : shared
    const schema = reuse ?? `test_${uuidV7().replaceAll(`-`, ``)}`
    const options = {
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      connection: { options: `-c search_path=${schema}`, application_name: schema },
      onnotice: () => {},
    }
    const sql = postgres({ ...options, max, transform: camel ? postgres.camel : undefined })
    const app = postgres({ ...options, max: appMax, transform: postgres.camel })
    try {
      if (reuse) {
        await reset(sql)
      } else {
        await create(schema, names)
        if (!fresh) shared = schema
      }
      await seed?.(sql)
      await body(sql, app, schema)
    } finally {
      await Promise.all([sql.end({ timeout: 5 }), app.end({ timeout: 5 })])
      if (schema !== shared) await drop(schema)
    }
  }

  return {
    withSchema: (body: Case) => run(body, false),
    withFreshSchema: (body: Case, names?: readonly string[]) => run(body, true, names),
  }
}

/**
 * Skip untouched heaps: rebuilding every empty index dominates TRUNCATE. Include sequence
 * owners even after a rolled-back insert. CASCADE includes empty referencing tables too.
 * The only row on a full install is the zone. Queue defaults are seeded anew by each fixture.
 */
async function reset(sql: postgres.Sql) {
  const tables = await sql<{ name: string }[]>`
    SELECT relname AS name FROM pg_class c
    WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r'
      AND (pg_relation_size(c.oid) > 0 OR EXISTS (
        SELECT FROM pg_depend d JOIN pg_class s ON s.oid = d.objid
        WHERE d.refobjid = c.oid AND d.classid = 'pg_class'::regclass
          AND CASE WHEN s.relkind = 'S' AND s.relnamespace = c.relnamespace
                   THEN pg_sequence_last_value(s.oid) IS NOT NULL END
      ))`
  await sql`TRUNCATE ${sql(tables.map(({ name }) => name))} RESTART IDENTITY CASCADE`
  await recordTimeZone(sql)
}
