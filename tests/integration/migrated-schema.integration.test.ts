import { expect } from "@std/expect"
import { migratedSchema } from "./migrated-schema.ts"

const { withSchema } = migratedSchema({ max: 1 })

/**
 * A failed insert consumes an identity value while the table heap stays empty. The next
 * `withSchema` call on the shared schema must still restart that sequence. Both calls run in one
 * test so `--shuffle` cannot reorder them.
 */
Deno.test(`withSchema restarts a sequence consumed by a rejected insert on an empty table`, async () => {
  await withSchema(async (sql) => {
    await sql`CREATE TABLE sequence_probe (
      id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      label text NOT NULL
    )`
    const error = await sql`INSERT INTO sequence_probe (label) VALUES (NULL)`.then(
      () => undefined,
      (cause: { code?: string }) => cause,
    )
    expect(error?.code).toBe(`23502`)
    const [{ size }] = await sql<{ size: string }[]>`
      SELECT pg_relation_size('sequence_probe')::text AS size`
    expect(size).toBe(`0`)
  })

  await withSchema(async (sql) => {
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO sequence_probe (label) VALUES ('ok') RETURNING id`
    expect(row.id).toBe(1)
  })
})
