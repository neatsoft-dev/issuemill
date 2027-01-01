/// <reference lib="deno.ns" />
import { delay } from "@std/async/delay"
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
  dropOldTemplates,
  dropTestDatabase,
  refreshUsed,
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
  // Named like an old copy, but marked as a template that was last used long ago.
  const template = copyName(2 * 60 * 60 * 1000)
  const names = [old, fresh, unparseable, inUse, oldCopy, freshCopy, foreign, template]
  let held: postgres.Sql | undefined
  try {
    for (const name of names) {
      const ours = name === oldCopy || name === freshCopy
      await changeDatabases(
        admin,
        () => ours ? createMarked(admin, name) : admin`CREATE DATABASE ${admin(name)}`,
      )
    }
    await admin`COMMENT ON DATABASE ${admin(template)} IS 'seed_it_template:1'`
    held = postgres({ ...settings, database: inUse, max: 1, onnotice: () => {} })
    await held`SELECT 1`
    await changeDatabases(admin, () => dropOldBuilds(admin))
    const left = await admin<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE datname IN ${admin(names)}
    `
    expect(left.map((row) => row.datname).sort()).toEqual(
      [foreign, fresh, freshCopy, inUse, template, unparseable].sort(),
    )
  } finally {
    await held?.end({ timeout: 5 })
    for (const name of names) {
      await dropTestDatabase(admin, name)
    }
    await admin.end({ timeout: 5 })
  }
})

const MINUTE = 60 * 1000

/** Marks the template `name` as last used `agoMs` ago. */
async function setUsed(admin: postgres.Sql, name: string, agoMs: number): Promise<void> {
  const comment = `'seed_it_template:${Date.now() - agoMs}'`
  await admin`COMMENT ON DATABASE ${admin(name)} IS ${admin.unsafe(comment)}`
}

async function commentOf(admin: postgres.Sql, name: string): Promise<string> {
  const [row] = await admin<{ comment: string | null }[]>`
    SELECT shobj_description(oid, 'pg_database') AS comment
    FROM pg_database WHERE datname = ${name}
  `
  return row?.comment ?? ``
}

/** Those of `names` that are still on the server, in the order given. */
async function existing(admin: postgres.Sql, names: string[]): Promise<string[]> {
  const rows = await admin<{ datname: string }[]>`
    SELECT datname FROM pg_database WHERE datname IN ${admin(names)}
  `
  return names.filter((name) => rows.some((row) => row.datname === name))
}

/** `body` with an `admin` pool of one connection, a query on any database, and fresh copy names. */
async function withServer(
  body: (server: {
    admin: postgres.Sql
    tables: (database: string) => Promise<string[]>
    copyName: () => string
    newSource: () => Promise<{ given: Record<string, string> }>
    emptyTemplate: (kind: string, usedAgoMs?: number) => Promise<string>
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
  /** SQL no other run has, so its template is built here; the template is dropped afterwards. */
  const newSource = async () => {
    const source = { given: { "1.sql": `CREATE TABLE a_${uuidV7().replaceAll(`-`, ``)} (x int)` } }
    made.push(await templateName(source))
    return source
  }
  /** An empty database named as a template of `kind`, last used `usedAgoMs` ago if given. */
  const emptyTemplate = async (kind: string, usedAgoMs?: number) => {
    const name = `${kind}${uuidV7().replaceAll(`-`, ``).slice(16)}`
    made.push(name)
    await changeDatabases(admin, () => admin`CREATE DATABASE ${admin(name)}`)
    if (usedAgoMs !== undefined) await setUsed(admin, name, usedAgoMs)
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
    await body({ admin, tables, copyName, newSource, emptyTemplate })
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

Deno.test("building a second template of a kind keeps the first", async () => {
  await withServer(async ({ admin, copyName, newSource }) => {
    const [first, second] = [await newSource(), await newSource()]
    await createTestDatabase(admin, copyName(), first)
    await createTestDatabase(admin, copyName(), second)
    const templates = [await templateName(first), await templateName(second)]
    expect(await existing(admin, templates)).toEqual(templates)
  })
})

Deno.test("a template is built with its last-used time, even when the copy then fails", async () => {
  await withServer(async ({ admin, copyName, newSource }) => {
    const [taken, source] = [copyName(), await newSource()]
    await createTestDatabase(admin, taken, await newSource())
    await expect(createTestDatabase(admin, taken, source)).rejects.toThrow(`already exists`)
    expect(await commentOf(admin, await templateName(source))).toMatch(/^seed_it_template:\d{13}$/)
  })
})

Deno.test("a copy refreshes its template's last-used time once that is over a minute old", async () => {
  await withServer(async ({ admin, copyName, newSource }) => {
    const source = await newSource()
    const template = await templateName(source)
    await createTestDatabase(admin, copyName(), source)
    await setUsed(admin, template, MINUTE / 2)
    const recent = await commentOf(admin, template)
    await createTestDatabase(admin, copyName(), source)
    expect(await commentOf(admin, template)).toBe(recent)
    await setUsed(admin, template, 1.5 * MINUTE)
    const before = Date.now()
    await createTestDatabase(admin, copyName(), source)
    const used = Number((await commentOf(admin, template)).split(`:`)[1])
    expect(used).toBeGreaterThanOrEqual(before)
  })
})

/** A kind of template only this test has, so no other run's eviction or templates meet it. */
const ownKind = () => `seed_it_template_lru${uuidV7().replaceAll(`-`, ``).slice(16)}_`

Deno.test("over the cap, a template used in the last 30 minutes stays", async () => {
  await withServer(async ({ admin, emptyTemplate }) => {
    const kind = ownKind()
    const templates: string[] = []
    for (let age = 1; age <= 8; age++) templates.push(await emptyTemplate(kind, age * MINUTE))
    await changeDatabases(admin, () => dropOldTemplates(admin, kind))
    expect(await existing(admin, templates)).toEqual(templates)
  })
})

Deno.test("over the cap, the least recently used templates go unless a session holds one", async () => {
  await withServer(async ({ admin, emptyTemplate }) => {
    const kind = ownKind()
    const recent: string[] = []
    for (let age = 1; age <= 6; age++) recent.push(await emptyTemplate(kind, age * MINUTE))
    // Created from the most to the least recently used, so the order by oid is the wrong one.
    const seventh = await emptyTemplate(kind, 60 * MINUTE)
    const held = await emptyTemplate(kind, 120 * MINUTE)
    const older = await emptyTemplate(kind, 180 * MINUTE)
    const unmarked = await emptyTemplate(kind)
    const otherKind = await emptyTemplate(ownKind(), 240 * MINUTE)
    const session = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: held,
      max: 1,
      onnotice: () => {},
    })
    try {
      await session`SELECT 1`
      await changeDatabases(admin, () => dropOldTemplates(admin, kind))
      expect(await existing(admin, [...recent, seventh, held, older, unmarked, otherKind]))
        .toEqual([...recent, seventh, held, otherKind])
    } finally {
      await session.end({ timeout: 5 })
    }
  })
})

Deno.test("between templates last used at the same time, the one made later stays", async () => {
  await withServer(async ({ admin, emptyTemplate }) => {
    const kind = ownKind()
    const recent: string[] = []
    for (let age = 1; age <= 6; age++) recent.push(await emptyTemplate(kind, age * MINUTE))
    const [first, second] = [await emptyTemplate(kind), await emptyTemplate(kind)]
    await changeDatabases(admin, () => dropOldTemplates(admin, kind))
    expect(await existing(admin, [...recent, first, second])).toEqual([...recent, second])
  })
})

Deno.test("copying an old template lets it outlive newer templates nothing copied", async () => {
  await withServer(async ({ admin, copyName, newSource, emptyTemplate }) => {
    const source = await newSource()
    const template = await templateName(source)
    await createTestDatabase(admin, copyName(), source)
    await setUsed(admin, template, 120 * MINUTE)
    await createTestDatabase(admin, copyName(), source)
    for (let age = 41; age <= 47; age++) {
      await emptyTemplate(`seed_it_template_given_`, age * MINUTE)
    }
    await changeDatabases(admin, () => dropOldTemplates(admin, `seed_it_template_given_`))
    expect(await existing(admin, [template])).toEqual([template])
  })
})

Deno.test("building a template drops the least recently used one of its kind over the cap", async () => {
  await withServer(async ({ admin, copyName, newSource, emptyTemplate }) => {
    const templates: string[] = []
    // Used decades ago, so older than any other run's template; the first one longest ago.
    const decades = 40 * 365 * 24 * 60 * MINUTE
    for (let index = 0; index < 8; index++) {
      templates.push(await emptyTemplate(`seed_it_template_given_`, decades - index * MINUTE))
    }
    await createTestDatabase(admin, copyName(), await newSource())
    expect(await existing(admin, [templates[0]!])).toEqual([])
  })
})

Deno.test("a refresh ignores a template another run is dropping at that moment", async () => {
  await withServer(async ({ admin, emptyTemplate }) => {
    const template = await emptyTemplate(ownKind(), 60 * MINUTE)
    const settings = { ...buildPostgresOptions(requireDbConnection()), max: 1, onnotice: () => {} }
    const [holder, dropper, refresher] = [
      postgres(settings),
      postgres(settings),
      postgres(settings),
    ]
    /** Waits until `count` sessions queue for a lock on the template. */
    const queued = async (count: number) => {
      for (const end = Date.now() + 10_000; Date.now() < end; await delay(20)) {
        const waiting = await admin`
          SELECT 1 FROM pg_locks JOIN pg_database ON pg_database.oid = objid
          WHERE classid = 'pg_database'::regclass AND NOT granted AND datname = ${template}
        `
        if (waiting.length === count) return
      }
      throw new Error(`Never saw ${count} sessions wait for the template`)
    }
    try {
      let outcomes: Promise<PromiseSettledResult<unknown>[]> | undefined
      await holder.begin(async (sql) => {
        // The comment locks the template until this transaction ends, so the drop queues first and
        // the refresh, which still sees the template, queues behind it.
        await sql`COMMENT ON DATABASE ${sql(template)} IS 'seed_it_template:1'`
        const drop = dropper`DROP DATABASE ${dropper(template)}`.execute()
        await queued(1)
        outcomes = Promise.allSettled([drop, refreshUsed(refresher, template)])
        await queued(2)
      })
      expect((await outcomes)?.map(({ status }) => status)).toEqual([`fulfilled`, `fulfilled`])
      expect(await existing(admin, [template])).toEqual([])
    } finally {
      for (const sql of [holder, dropper, refresher]) await sql.end({ timeout: 5 })
    }
  })
})
