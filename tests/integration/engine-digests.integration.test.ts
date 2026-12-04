/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { DIGEST_PAGE_SIZE } from "@domain/engine"
import { readDigestList, readDigestPage } from "@server/engine-report/history.ts"
import { storeDigest } from "@server/engine-report/store.ts"
import { FULL, NOW } from "@server/engine-report/testing/facts.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The digest pages' reads (docs/digest-pages.md) against a real Postgres:
 * the list's order and pages, the merged count from the facts, and one digest's neighbours. Needs
 * `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they
 * are missing rather than skipping.
 */

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_digests_test_${uuidV7().replaceAll(`-`, ``)}`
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
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

const HOUR = 3_600_000

/** Stores a digest made `hours` after `NOW` with `done` merged items, and answers its id. */
function store(
  sql: postgres.Sql,
  hours: number,
  done = 0,
  summary: string | null = null,
): Promise<string> {
  const at = new Date(NOW.getTime() + hours * HOUR)
  return storeDigest(sql, {
    at,
    since: new Date(at.getTime() - 24 * HOUR),
    text: `Digest ${hours} <script>alert(1)</script>`,
    facts: { ...FULL, done: Array.from({ length: done }, () => FULL.done[0]) },
    summary,
  })
}

Deno.test(`readDigestPage answers the stored summary, and null for a digest without one`, async () => {
  await withSchema(async (sql) => {
    const plain = await store(sql, 0)
    const summed = await store(sql, 1, 0, `Merged 0 issues. Nothing waits on you.`)
    expect((await readDigestPage(sql, summed))?.summary).toBe(
      `Merged 0 issues. Nothing waits on you.`,
    )
    expect((await readDigestPage(sql, plain))?.summary).toBeNull()
  })
})

Deno.test(`readDigestList answers no digests and no next page on an empty table`, async () => {
  await withSchema(async (sql) => {
    expect(await readDigestList(sql, null)).toEqual({ digests: [], next: null })
  })
})

Deno.test(`readDigestList pages 31 digests as 30 newest then the 31st, in (at, id) order with ties`, async () => {
  await withSchema(async (sql) => {
    // Two digests share each hour, so half the order rests on the id alone.
    const ids: { id: string; hours: number }[] = []
    for (let i = 0; i < 31; i++) ids.push({ id: await store(sql, Math.floor(i / 2)), hours: i })
    const expected = ids.toSorted((a, b) =>
      Math.floor(b.hours / 2) - Math.floor(a.hours / 2) || (b.id < a.id ? -1 : 1)
    ).map((row) => row.id)

    const first = await readDigestList(sql, null)
    expect(first!.digests.map((row) => row.id)).toEqual(expected.slice(0, DIGEST_PAGE_SIZE))
    expect(first!.next).toBe(expected[DIGEST_PAGE_SIZE - 1])
    const second = await readDigestList(sql, first!.next)
    expect(second).toEqual({ digests: [expect.objectContaining({ id: expected[30] })], next: null })
  })
})

Deno.test(`readDigestList keeps a tie split across pages: none repeated, none skipped`, async () => {
  await withSchema(async (sql) => {
    // 31 digests in one millisecond: the page ends inside the tie.
    for (let i = 0; i < 31; i++) await store(sql, 0)
    const first = await readDigestList(sql, null)
    const second = await readDigestList(sql, first!.next)
    const seen = [...first!.digests, ...second!.digests].map((row) => row.id)
    expect(new Set(seen).size).toBe(31)
    expect(seen).toEqual(seen.toSorted().reverse())
  })
})

Deno.test(`readDigestList answers null for a before that names no digest`, async () => {
  await withSchema(async (sql) => {
    await store(sql, 0)
    expect(await readDigestList(sql, uuidV7())).toBeNull()
  })
})

Deno.test(`readDigestList counts the merged items: 3, 0, and null when done is missing or no list`, async () => {
  await withSchema(async (sql) => {
    const three = await store(sql, 3, 3)
    const none = await store(sql, 2, 0)
    const missing = uuidV7()
    const notList = uuidV7()
    await sql`INSERT INTO digests (id, at, since, text, facts) VALUES
      (${missing}, ${new Date(NOW.getTime() + HOUR)}, ${NOW}, 'x', '{}'),
      (${notList}, ${NOW}, ${NOW}, 'x', '{"done": {"length": 4}}')`
    const list = await readDigestList(sql, null)
    expect(list!.digests.map((row) => [row.id, row.done])).toEqual([
      [three, 3],
      [none, 0],
      [missing, null],
      [notList, null],
    ])
  })
})

Deno.test(`readDigestList answers only id, at, since and done: never the text or the facts`, async () => {
  await withSchema(async (sql) => {
    const id = await store(sql, 0, 1)
    const at = new Date(NOW.getTime())
    const list = await readDigestList(sql, null)
    expect(list!.digests).toEqual([{
      id,
      at: at.toISOString(),
      since: new Date(at.getTime() - 24 * HOUR).toISOString(),
      done: 1,
    }])
    expect(JSON.stringify(list)).not.toContain(`script`)
  })
})

Deno.test(`readDigestPage answers the text, the older neighbour, and no newer one for the newest`, async () => {
  await withSchema(async (sql) => {
    const oldest = await store(sql, 0)
    const middle = await store(sql, 1, 2)
    const newest = await store(sql, 2)

    const page = await readDigestPage(sql, newest)
    expect(page).toEqual(expect.objectContaining({
      id: newest,
      text: `Digest 2 <script>alert(1)</script>`,
      previousId: middle,
      previousAt: new Date(NOW.getTime() + HOUR).toISOString(),
      nextId: null,
      nextAt: null,
    }))
    expect(await readDigestPage(sql, middle)).toEqual(expect.objectContaining({
      done: 2,
      previousId: oldest,
      nextId: newest,
      nextAt: new Date(NOW.getTime() + 2 * HOUR).toISOString(),
    }))
    expect(await readDigestPage(sql, oldest)).toEqual(expect.objectContaining({
      previousId: null,
      nextId: middle,
    }))
  })
})

Deno.test(`readDigestPage steps through digests of the same millisecond by id`, async () => {
  await withSchema(async (sql) => {
    const first = await store(sql, 0)
    const second = await store(sql, 0)
    expect(await readDigestPage(sql, first)).toEqual(
      expect.objectContaining({ previousId: null, nextId: second }),
    )
    expect(await readDigestPage(sql, second)).toEqual(
      expect.objectContaining({ previousId: first, nextId: null }),
    )
  })
})

Deno.test(`readDigestPage answers null for an id that names no digest`, async () => {
  await withSchema(async (sql) => {
    await store(sql, 0)
    expect(await readDigestPage(sql, uuidV7())).toBeNull()
  })
})
