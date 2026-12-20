import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  CHAT_IMAGE_EXPIRY_MINUTES,
  CHAT_IMAGE_PENDING_MAX,
  ChatContext,
  type ChatImage,
} from "@domain/engine"
import {
  chatImagesFull,
  deleteChatImage,
  keepChatImage,
  readChatImage,
  sweepChatImages,
} from "@server/engine-runs/chat-images.ts"
import { insertUser, withSchema } from "./group-team.ts"

/**
 * The image a person attaches to a chat question (docs/engine-runs.md, "Chat questions") on a real
 * Postgres built from schema.sql: who reads and deletes it, the cap on waiting images and its lock,
 * the expiry sweep, and the cascade when a person is deleted. Needs `DB_HOST`, `DB_USER`, `DB_PASS`
 * and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-12-17T12:00:00.000Z`)
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
const IMAGE: ChatImage = {
  contentType: `image/webp`,
  width: 4,
  height: 3,
  bytes: new Uint8Array([1, 2, 3, 250, 251]),
}

/** Keeps `count` images of `userId` made at `at`, and answers their ids. */
async function keepMany(sql: postgres.Sql, userId: number, count: number, at: Date) {
  const ids: string[] = []
  for (let one = 0; one < count; one++) ids.push((await keepChatImage(sql, userId, IMAGE, at))!)
  return ids
}

/** Ages the rows `ids` to `at`, as if they were kept then. */
async function age(sql: postgres.Sql, ids: string[], at: Date) {
  await sql`UPDATE chat_images SET created_at = ${at} WHERE id IN ${sql(ids)}`
}

const idsOf = async (sql: postgres.Sql) =>
  (await sql<{ id: string }[]>`SELECT id FROM chat_images ORDER BY id`).map((row) => row.id)

/** Attaches image `id` to a new turn of a new chat of `userId`. */
async function attach(sql: postgres.Sql, id: string, userId: number) {
  const chat = uuidV7()
  const turn = uuidV7()
  await sql`INSERT INTO chats (id, user_id, created_at, context)
    VALUES (${chat}, ${userId}, ${NOW}, ${ChatContext.Recent})`
  await sql`
    INSERT INTO chat_turns (id, chat_id, text, user_id, asked_at)
    VALUES (${turn}, ${chat}, ${`what is this`}, ${userId}, ${NOW})`
  await sql`UPDATE chat_images SET turn_id = ${turn} WHERE id = ${id}`
}

Deno.test(`the uploader reads back the bytes, type and size they kept; nobody else reads them`, async () => {
  await withSchema(async (sql) => {
    const owner = await insertUser(sql)
    const other = await insertUser(sql)
    const id = (await keepChatImage(sql, owner, IMAGE, NOW))!

    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/)
    const read = (await readChatImage(sql, id, owner))!
    expect([read.contentType, read.width, read.height]).toEqual([`image/webp`, 4, 3])
    expect([...read.bytes]).toEqual([...IMAGE.bytes])
    expect(await readChatImage(sql, id, other)).toBeNull()
    expect(await readChatImage(sql, uuidV7(), owner)).toBeNull()
  })
})

Deno.test(`a delete removes only the uploader's unattached image`, async () => {
  await withSchema(async (sql) => {
    const owner = await insertUser(sql)
    const other = await insertUser(sql)
    const [mine, attached] = await keepMany(sql, owner, 2, NOW)
    await attach(sql, attached, owner)

    expect(await deleteChatImage(sql, mine, other)).toBe(false)
    expect(await idsOf(sql)).toHaveLength(2)
    expect(await deleteChatImage(sql, attached, owner)).toBe(false)
    expect(await idsOf(sql)).toHaveLength(2)
    expect(await deleteChatImage(sql, mine, owner)).toBe(true)
    expect(await idsOf(sql)).toEqual([attached])
    expect(await deleteChatImage(sql, mine, owner)).toBe(false)
  })
})

Deno.test(`the pending check counts only this user's unexpired unattached images without deleting any`, async () => {
  await withSchema(async (sql) => {
    const owner = await insertUser(sql)
    await keepMany(sql, await insertUser(sql), 1, NOW)
    const ids = await keepMany(sql, owner, CHAT_IMAGE_PENDING_MAX - 1, NOW)
    expect(await chatImagesFull(sql, owner, NOW)).toBe(false)

    await keepChatImage(sql, owner, IMAGE, NOW)
    const cutoff = minutesAgo(CHAT_IMAGE_EXPIRY_MINUTES)
    await age(sql, [ids[0]], cutoff)
    expect(await chatImagesFull(sql, owner, NOW)).toBe(true)
    expect(await chatImagesFull(sql, owner, new Date(NOW.getTime() + 1))).toBe(false)
    expect(await idsOf(sql)).toContain(ids[0])

    await attach(sql, ids[1], owner)
    expect(await chatImagesFull(sql, owner, NOW)).toBe(false)
  })
})

Deno.test(`a person with the most waiting images keeps no more, and another person still can`, async () => {
  await withSchema(async (sql) => {
    const owner = await insertUser(sql)
    const other = await insertUser(sql)
    await keepMany(sql, owner, CHAT_IMAGE_PENDING_MAX, NOW)

    expect(await keepChatImage(sql, owner, IMAGE, NOW)).toBeNull()
    expect(await idsOf(sql)).toHaveLength(CHAT_IMAGE_PENDING_MAX)
    expect(await keepChatImage(sql, other, IMAGE, NOW)).not.toBeNull()
  })
})

Deno.test(`an attached image does not count as waiting`, async () => {
  await withSchema(async (sql) => {
    const owner = await insertUser(sql)
    const ids = await keepMany(sql, owner, CHAT_IMAGE_PENDING_MAX, NOW)
    await attach(sql, ids[0], owner)

    expect(await keepChatImage(sql, owner, IMAGE, NOW)).not.toBeNull()
  })
})

Deno.test(`a keep at the cap deletes the person's expired image and is accepted`, async () => {
  await withSchema(async (sql) => {
    const owner = await insertUser(sql)
    const ids = await keepMany(sql, owner, CHAT_IMAGE_PENDING_MAX, NOW)
    await age(sql, [ids[0]], minutesAgo(CHAT_IMAGE_EXPIRY_MINUTES + 1))

    const kept = await keepChatImage(sql, owner, IMAGE, NOW)

    expect(kept).not.toBeNull()
    const left = await idsOf(sql)
    expect(left).toHaveLength(CHAT_IMAGE_PENDING_MAX)
    expect(left).not.toContain(ids[0])
    expect(left).toContain(kept!)
  })
})

Deno.test(`two uploads at once with four waiting keep exactly one`, async () => {
  await withSchema(async (sql) => {
    const owner = await insertUser(sql)
    await keepMany(sql, owner, CHAT_IMAGE_PENDING_MAX - 1, NOW)

    const kept = await Promise.all([
      keepChatImage(sql, owner, IMAGE, NOW),
      keepChatImage(sql, owner, IMAGE, NOW),
    ])

    expect(kept.filter((id) => id !== null)).toHaveLength(1)
    expect(await idsOf(sql)).toHaveLength(CHAT_IMAGE_PENDING_MAX)
  })
})

Deno.test(`the sweep deletes unattached images older than the expiry, keeps the rest, and a second run deletes none`, async () => {
  await withSchema(async (sql) => {
    const owner = await insertUser(sql)
    const [old, oldAttached, fresh, edge] = await keepMany(sql, owner, 4, NOW)
    await age(sql, [old, oldAttached], minutesAgo(CHAT_IMAGE_EXPIRY_MINUTES + 1))
    await age(sql, [edge], minutesAgo(CHAT_IMAGE_EXPIRY_MINUTES))
    await attach(sql, oldAttached, owner)

    expect(await sweepChatImages(sql, NOW)).toBe(1)
    expect((await idsOf(sql)).sort()).toEqual([oldAttached, fresh, edge].sort())
    expect(await sweepChatImages(sql, NOW)).toBe(0)
  })
})

Deno.test(`deleting a person deletes their images`, async () => {
  await withSchema(async (sql) => {
    const owner = await insertUser(sql)
    const other = await insertUser(sql)
    await keepMany(sql, owner, 2, NOW)
    const [kept] = await keepMany(sql, other, 1, NOW)

    await sql`DELETE FROM users WHERE id = ${owner}`

    expect(await idsOf(sql)).toEqual([kept])
  })
})
