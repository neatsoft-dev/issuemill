import { type } from "arktype"
import { createKeysetCursorCodec, KeysetCursorError } from "@spy4x/platform/keyset-cursor"
import type { RunKey } from "@domain/engine"

/** Signs and verifies the paging cursors of the Runs page. */
export interface RunListCursor {
  encode(userId: number, key: RunKey): Promise<string>
  /** The key a cursor carries, or `null` for every cursor it refuses. */
  decode(cursor: string, userId: number): Promise<RunKey | null>
}

/** The page key: the last run of a page, as the list orders it. */
const pageKeySchema = type({
  running: `boolean`,
  startedAt: `string.date.iso`,
  id: `string.uuid`,
  "+": `reject`,
})

/**
 * The Runs page's cursor: a keyset cursor under the purpose `engine.runs`, bound to the user, so a
 * cursor copied to another account is refused. A cursor is a position only: it carries no filter,
 * so one read under other filters just starts after that run.
 *
 * @throws {TokenError} When the cookie secret is shorter than 32 printable characters.
 */
export async function createRunListCursor(cookieSecret: string): Promise<RunListCursor> {
  const codec = await createKeysetCursorCodec({
    secret: cookieSecret,
    purpose: `engine.runs`,
    scope: [`userId`],
    pageKey: pageKeySchema,
  })
  return {
    encode: (userId, key) => codec.encode(key, { userId }),
    async decode(cursor, userId) {
      try {
        return await codec.decode(cursor, { userId })
      } catch (error) {
        if (error instanceof KeysetCursorError) return null
        throw error
      }
    },
  }
}
