/// <reference lib="deno.ns" />
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { applyMigrations, migrationNames, MIGRATIONS_DIR } from "./migrations.ts"

/**
 * A database per test, copied from a template. Running every migration costs Postgres over a second
 * of CPU; copying a database that already has them costs about a tenth of that.
 *
 * A template is named after a hash of its SQL, so it is built once per server and SQL, and the next
 * run uses it again. Templates of other SQL stay, for runs on other branches: building one drops only
 * what {@link dropOldTemplates} finds beyond the cap and long unused. A run that still needed a
 * dropped one finds it missing and builds it again.
 */

/** `given` holds the SQL texts themselves, by name: how a test changes a file it cannot write. */
export type TemplateSource = "migrations" | "schema.sql" | { given: Record<string, string> }

const PREFIX = "seed_it_template_"
const BUILDING = `seed_it_building_`
/** The comment {@link createMarked} leaves on a database, so a cleanup drops only what it made. */
const COPY = `seed_it_copy`
const BUILD_MAX_AGE_MS = 60 * 60 * 1000
/** Starts the comment on a template; the epoch ms it was last used follows. */
const USED = `seed_it_template:`
/** A copy rewrites its template's last-used time only once it is this old. */
const TOUCH_AFTER_MS = 60 * 1000
/** How many templates of a kind stay, however long unused. */
const MAX_TEMPLATES = 8
/** A template used this recently stays, even beyond {@link MAX_TEMPLATES}. */
const TEMPLATE_MIN_AGE_MS = 30 * 60 * 1000
const SCHEMA_FILE = "libs/server/db/schema.sql"
/** The Postgres error codes: no such database, a session is connected to it, its name is taken. */
const MISSING = "3D000"
const IN_USE = "55006"
const TAKEN = new Set(["42P04", "23505"])
/**
 * The advisory lock that lets one connection build or drop templates at a time. Postgres keeps
 * advisory locks per database, so a run with another `DB_NAME` can build the same template too.
 */
const LOCK = 7_331_001
/** Held shared while a database is created or dropped, and alone by {@link withDatabasesStill}. */
const CHANGES = 7_331_002

const names = new Map<string, Promise<string>>()

/** The template's name for `source`: its kind and a hash of the SQL it is built from. */
export function templateName(source: TemplateSource): Promise<string> {
  if (typeof source === "object") return nameOf("given", source.given)
  let name = names.get(source)
  if (!name) {
    name = readTexts(source).then((texts) =>
      nameOf(source === "migrations" ? "migrations" : "schema", texts)
    )
    names.set(source, name)
  }
  return name
}

/** The one place a template's texts become its name, whatever the texts come from. */
async function nameOf(kind: string, texts: Record<string, string>): Promise<string> {
  return `${PREFIX}${kind}_${await digest(Object.entries(texts).flat())}`
}

/** The SQL texts of `source`, by file. */
async function readTexts(source: "migrations" | "schema.sql"): Promise<Record<string, string>> {
  const files = source === "migrations"
    ? migrationNames().map((name) => `${MIGRATIONS_DIR}/${name}`)
    : [SCHEMA_FILE]
  const texts = Object.fromEntries(
    await Promise.all(files.map(async (file) => [file, await Deno.readTextFile(file)])),
  )
  // The migrated template also holds the engine's zone, which `applyMigrations` stores.
  return source === "migrations" ? { ...texts, "time zone": TEST_INSTALL.timeZone } : texts
}

async function digest(texts: string[]): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(texts.join("\n")),
  )
  return [...new Uint8Array(hash).slice(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

/**
 * Creates `database`, empty or as a copy of `template`, and marks it as this fixture's, so
 * {@link dropOldBuilds} may drop it once it is old. Its name ends with a UUID v7.
 */
export async function createMarked(
  admin: postgres.Sql,
  database: string,
  template = "template1",
): Promise<void> {
  await admin`CREATE DATABASE ${admin(database)} TEMPLATE ${admin(template)}`
  await admin`COMMENT ON DATABASE ${admin(database)} IS ${admin.unsafe(`'${COPY}'`)}`
}

/**
 * Drops the builds and the marked copies a killed run left. Another run may be using its own now,
 * so only one whose name's UUID v7 time is over an hour old goes, and never one with a session
 * connected. A database this fixture did not make has no mark and stays, whatever its name.
 */
export async function dropOldBuilds(admin: postgres.Sql): Promise<void> {
  const builds = await admin<{ datname: string }[]>`
    SELECT datname FROM pg_database
    WHERE starts_with(datname, ${BUILDING}) OR shobj_description(oid, 'pg_database') = ${COPY}
  `
  for (const { datname } of builds) {
    const time = /_([0-9a-f]{12})[0-9a-f]{20}$/.exec(datname)?.[1]
    if (!time || Date.now() - parseInt(time, 16) < BUILD_MAX_AGE_MS) continue
    await dropUnlessInUse(admin, datname)
  }
}

/**
 * Drops the templates of `kind`, a name prefix, that are both beyond the newest
 * `MAX_TEMPLATES - 1`, which leaves room for the one being built, and unused for over
 * {@link TEMPLATE_MIN_AGE_MS}.
 */
export async function dropOldTemplates(admin: postgres.Sql, kind: string): Promise<void> {
  const templates = await admin<{ datname: string; oid: number; comment: string | null }[]>`
    SELECT datname, oid, shobj_description(oid, 'pg_database') AS comment
    FROM pg_database WHERE starts_with(datname, ${kind})
  `
  const stale = templates
    .map(({ datname, oid, comment }) => ({ datname, oid, used: usedAt(comment) }))
    .sort((a, b) => b.used - a.used || b.oid - a.oid)
    .slice(MAX_TEMPLATES - 1)
    .filter(({ used }) => Date.now() - used > TEMPLATE_MIN_AGE_MS)
  for (const { datname } of stale) await dropUnlessInUse(admin, datname)
}

async function dropUnlessInUse(admin: postgres.Sql, database: string): Promise<void> {
  await admin`DROP DATABASE IF EXISTS ${admin(database)}`.catch((error) => {
    // A session is connected to it: a later build drops it.
    if (error.code !== IN_USE) throw error
  })
}

/** The last-used time a template's comment holds, 0 when it holds none. */
function usedAt(comment: string | null | undefined): number {
  return comment?.startsWith(USED) ? Number(comment.slice(USED.length)) || 0 : 0
}

async function markUsed(admin: postgres.Sql, database: string): Promise<void> {
  const comment = admin.unsafe(`'${USED}${Date.now()}'`)
  await admin`COMMENT ON DATABASE ${admin(database)} IS ${comment}`
}

/**
 * Marks `template` used now. Postgres only warns when it is already gone, and fails when another
 * run is dropping it at that moment; the copy is made either way.
 */
export async function refreshUsed(admin: postgres.Sql, template: string): Promise<void> {
  const [row] = await admin<{ comment: string | null }[]>`
    SELECT shobj_description(oid, 'pg_database') AS comment
    FROM pg_database WHERE datname = ${template}
  `
  if (Date.now() - usedAt(row?.comment) <= TOUCH_AFTER_MS) return
  await markUsed(admin, template).catch((error) => {
    if (error.code !== MISSING) throw error
  })
}

/** Builds the template `name` unless another connection already did. */
async function buildTemplate(
  admin: postgres.Sql,
  name: string,
  source: TemplateSource,
): Promise<void> {
  await admin`SELECT pg_advisory_lock(${LOCK})`
  try {
    const [found] = await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`
    if (found) return
    const kind = name.slice(0, name.lastIndexOf("_") + 1)
    await dropOldTemplates(admin, kind)
    await dropOldBuilds(admin)
    // Built under another name, so a build that stops half-way is never copied.
    const building = `${BUILDING}${uuidV7().replaceAll("-", "")}`
    await admin`CREATE DATABASE ${admin(building)}`
    try {
      const sql = postgres({
        ...buildPostgresOptions(requireDbConnection()),
        database: building,
        max: 1,
        onnotice: () => {},
      })
      try {
        if (typeof source === "object") {
          for (const text of Object.values(source.given)) await sql.unsafe(text)
        } else if (source === "migrations") await applyMigrations(sql)
        else await sql.unsafe(await Deno.readTextFile(SCHEMA_FILE))
      } finally {
        await sql.end({ timeout: 5 })
      }
      // Before the rename, so no template is ever seen without a last-used time.
      await markUsed(admin, building)
      await admin`ALTER DATABASE ${admin(building)} RENAME TO ${admin(name)}`.catch(
        async (error) => {
          // A run with another `DB_NAME` finished the same template first: use that one.
          if (!TAKEN.has(error.code)) throw error
          await admin`DROP DATABASE ${admin(building)}`
        },
      )
    } catch (error) {
      await admin`DROP DATABASE IF EXISTS ${admin(building)} WITH (FORCE)`
      throw error
    }
  } finally {
    await admin`SELECT pg_advisory_unlock(${LOCK})`
  }
}

/** Creates `database` with the schema of `source` in it. `admin` is a pool of one connection. */
export async function createTestDatabase(
  admin: postgres.Sql,
  database: string,
  source: TemplateSource = "migrations",
): Promise<void> {
  const template = await templateName(source)
  await changeDatabases(admin, async () => {
    for (let attempt = 1;; attempt++) {
      try {
        await createMarked(admin, database, template)
        return
      } catch (error) {
        if ((error as { code?: string }).code !== MISSING || attempt === 3) throw error
        await buildTemplate(admin, template, source)
      }
    }
  })
  await refreshUsed(admin, template)
}

/** Drops what `createTestDatabase` made, and closes connections a test left open to it. */
export async function dropTestDatabase(admin: postgres.Sql, database: string): Promise<void> {
  await changeDatabases(
    admin,
    () => admin`DROP DATABASE IF EXISTS ${admin(database)} WITH (FORCE)`,
  )
}

/** Runs `change`, which creates or drops databases, once no {@link withDatabasesStill} is running. */
export async function changeDatabases(
  admin: postgres.Sql,
  change: () => Promise<unknown>,
): Promise<void> {
  await admin`SELECT pg_advisory_lock_shared(${CHANGES})`
  try {
    await change()
  } finally {
    await admin`SELECT pg_advisory_unlock_shared(${CHANGES})`
  }
}

/**
 * Runs `body` while no other test file creates or drops a database, for code that changes every
 * database of the server, as the retro's role does. `body` itself must not call
 * {@link createTestDatabase} or {@link dropTestDatabase}: they would wait for it forever.
 */
export async function withDatabasesStill(body: () => Promise<void>): Promise<void> {
  const admin = postgres({
    ...buildPostgresOptions(requireDbConnection()),
    max: 1,
    onnotice: () => {},
  })
  try {
    await admin`SELECT pg_advisory_lock(${CHANGES})`
    await body()
  } finally {
    // Ending the session releases its lock.
    await admin.end({ timeout: 5 })
  }
}
