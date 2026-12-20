/**
 * The image a person attaches to a chat question (docs/engine-runs.md, "Chat questions"): kept in
 * `chat_images`, not the file store, because the chat starter on the host reads Postgres only. Only
 * the uploader reads or deletes it, and one nobody attached is swept after an hour. The bytes are
 * never logged or put in an error.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { ImageRefusal, processImage } from "@spy4x/server/images"
import {
  CHAT_IMAGE_EXPIRY_MINUTES,
  CHAT_IMAGE_MAX_PIXELS,
  CHAT_IMAGE_PENDING_MAX,
  CHAT_IMAGE_WIDTH,
  type ChatImage,
  type ChatImageErrorCode,
} from "@domain/engine"

/** How long vips may run on one upload. */
const STRIP_TIMEOUT_MS = 60_000

/** Why an upload cannot be stored: vips cannot read it, or it has too many pixels. */
export type ChatImageRefusal = Extract<
  ChatImageErrorCode,
  `CHAT_IMAGE_UNREADABLE` | `CHAT_IMAGE_PIXELS`
>

/**
 * Turns an upload into the image to store: upright, at most {@link CHAT_IMAGE_WIDTH} wide, WebP,
 * with no EXIF, XMP, GPS or colour profile. Check the bytes with `matchesContentType` first. A
 * refusal is final; a throw (vips missing, stopped or out of memory) is worth a retry. The folder
 * it works in is removed either way. `process` is `processImage` unless a test passes its own.
 */
export async function stripChatImage(
  bytes: Uint8Array,
  process: typeof processImage = processImage,
): Promise<ChatImage | ChatImageRefusal> {
  const fs = runtimeFileSystem
  const dir = await fs.makeTempDir!(`/tmp`)
  try {
    const input = `${dir}/original`
    await fs.writeBytes!(input, bytes)
    const result = await process(input, dir, {
      widths: [CHAT_IMAGE_WIDTH],
      maxPixels: CHAT_IMAGE_MAX_PIXELS,
      signal: AbortSignal.timeout(STRIP_TIMEOUT_MS),
    })
    if (!result.success) {
      return result.error === ImageRefusal.TooLarge ? `CHAT_IMAGE_PIXELS` : `CHAT_IMAGE_UNREADABLE`
    }
    const webp = result.output.find((variant) => variant.type === `image/webp`)
    const made = webp && await fs.readBytes!(webp.path)
    if (!webp || !made) throw new Error(`vips made no WebP of the chat image`)
    return { contentType: webp.type, width: webp.width, height: webp.height, bytes: made }
  } finally {
    await fs.removeTree!(dir)
  }
}

/** Checks capacity before conversion. Concurrent uploads still need the lock in keepChatImage. */
export async function chatImagesFull(
  sql: postgres.Sql,
  userId: number,
  at: Date,
): Promise<boolean> {
  const [{ count }] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM chat_images WHERE user_id = ${userId} AND turn_id IS NULL
      AND created_at >= ${at}::timestamptz - make_interval(mins => ${CHAT_IMAGE_EXPIRY_MINUTES})`
  return count >= CHAT_IMAGE_PENDING_MAX
}

/**
 * Keeps `image` as the person's and answers its id, or `null` when they already have
 * {@link CHAT_IMAGE_PENDING_MAX} unattached ones. One transaction locks the person's row, deletes
 * their expired unattached images and counts the rest, so uploads sent at once wait for each other.
 */
export async function keepChatImage(
  sql: postgres.Sql,
  userId: number,
  image: ChatImage,
  at: Date,
): Promise<string | null> {
  return await sql.begin(async (tx: postgres.TransactionSql) => {
    await tx`SELECT 1 FROM users WHERE id = ${userId} FOR NO KEY UPDATE`
    await tx`
      DELETE FROM chat_images WHERE user_id = ${userId} AND turn_id IS NULL
        AND created_at < ${at}::timestamptz - make_interval(mins => ${CHAT_IMAGE_EXPIRY_MINUTES})`
    const [{ count }] = await tx<{ count: number }[]>`
      SELECT count(*)::int AS count FROM chat_images WHERE user_id = ${userId} AND turn_id IS NULL`
    if (count >= CHAT_IMAGE_PENDING_MAX) return null
    const id = uuidV7()
    await tx`
      INSERT INTO chat_images (id, user_id, content_type, width, height, bytes, created_at)
      VALUES (${id}, ${userId}, ${image.contentType}, ${image.width}, ${image.height},
        ${image.bytes}, ${at})`
    return id
  })
}

/**
 * Image `id` of person `userId`; `null` for anyone else's and for an unknown one alike, so the
 * answer tells nothing about another person's images.
 */
export async function readChatImage(
  sql: postgres.Sql,
  id: string,
  userId: number,
): Promise<ChatImage | null> {
  const [row] = await sql<ChatImage[]>`
    SELECT content_type AS "contentType", width, height, bytes
    FROM chat_images WHERE id = ${id} AND user_id = ${userId}`
  return row ?? null
}

/** Deletes the person's unattached image `id` and answers whether it was there. */
export async function deleteChatImage(
  sql: postgres.Sql,
  id: string,
  userId: number,
): Promise<boolean> {
  const deleted = await sql`
    DELETE FROM chat_images WHERE id = ${id} AND user_id = ${userId} AND turn_id IS NULL`
  return deleted.count > 0
}

/** Deletes every unattached image kept more than the expiry before `now`; answers how many. */
export async function sweepChatImages(sql: postgres.Sql, now: Date): Promise<number> {
  const swept = await sql`
    DELETE FROM chat_images WHERE turn_id IS NULL
      AND created_at < ${now}::timestamptz - make_interval(mins => ${CHAT_IMAGE_EXPIRY_MINUTES})`
  return swept.count
}
