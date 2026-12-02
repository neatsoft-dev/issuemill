/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  CONTACT_MAIL_JOB,
  CONTACT_PUSH_JOB,
  type NewContactMessage,
  purgeContactMessages,
  storeContactMessage,
} from "@server/jobs/contact-message.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * Contact page messages against a real Postgres with every migration applied: a repeated id
 * stores and queues once, a choice outside the list is refused by the table, and the purge removes
 * only messages past their age.
 *
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md). It fails when
 * they are missing rather than skipping.
 */

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `contact_messages_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 5,
    transform: postgres.camel,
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

function message(fields: Partial<NewContactMessage> = {}): NewContactMessage {
  return {
    id: uuidV7(),
    name: `Ada Lovelace`,
    email: `ada@example.com`,
    service: `setup`,
    message: `Please set it up on our servers.`,
    language: `en`,
    ...fields,
  }
}

async function queued(sql: postgres.Sql, id: string): Promise<string[]> {
  const rows = await sql<{ eventKind: string }[]>`
    SELECT event_kind FROM outbox_events WHERE aggregate_id = ${id} ORDER BY event_kind
  `
  return rows.map(({ eventKind }) => eventKind)
}

Deno.test(`a repeated contact message id stores one row and queues its mail and push once`, async () => {
  await withSchema(async (sql) => {
    const first = message()

    expect(await storeContactMessage(sql, first)).toBe(true)
    expect(await storeContactMessage(sql, { ...first, message: `A second, different text.` }))
      .toBe(false)

    const rows = await sql`SELECT message FROM contact_messages WHERE id = ${first.id}`
    expect(rows.map((row) => row.message)).toEqual([first.message])
    expect(await queued(sql, first.id)).toEqual([CONTACT_MAIL_JOB, CONTACT_PUSH_JOB].sort())
  })
})

Deno.test(`the contact messages table refuses a service the page does not offer`, async () => {
  await withSchema(async (sql) => {
    const odd = message({ service: `team` as NewContactMessage[`service`] })

    await expect(storeContactMessage(sql, odd)).rejects.toThrow(/contact_messages_service_check/)
    expect(await queued(sql, odd.id)).toEqual([])
  })
})

Deno.test(`the purge deletes contact messages older than the retention and keeps newer ones`, async () => {
  await withSchema(async (sql) => {
    const old = message()
    const recent = message()
    await storeContactMessage(sql, old)
    await storeContactMessage(sql, recent)
    await sql`
      UPDATE contact_messages SET created_at = now() - interval '366 days' WHERE id = ${old.id}
    `
    await sql`
      UPDATE contact_messages SET created_at = now() - interval '364 days' WHERE id = ${recent.id}
    `

    expect(await purgeContactMessages(sql)).toBe(1)
    const left = await sql<{ id: string }[]>`SELECT id FROM contact_messages`
    expect(left.map(({ id }) => id)).toEqual([recent.id])
  })
})
