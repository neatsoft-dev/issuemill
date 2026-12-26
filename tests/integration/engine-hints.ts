import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"

const MARKER = 999_999

/**
 * The `changed` counts of the `engine_change` hints that `act` sends in `schema`, in order. Hints
 * of other schemas are left out (integration files in parallel announce on one channel). A marker
 * sent after `act` is awaited, so a hint still on its way would show before it.
 */
export async function hintsDuring(
  sql: postgres.Sql,
  schema: string,
  act: () => Promise<unknown>,
): Promise<number[]> {
  const listener = postgres({
    ...buildPostgresOptions(requireDbConnection()),
    database: schema,
    max: 1,
    onnotice: () => {},
  })
  const counts: number[] = []
  try {
    await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      const hint = JSON.parse(payload)
      if (hint.schema === schema) counts.push(hint.changed)
    })
    await act()
    await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL},
      json_build_object('changed', ${MARKER}::int8, 'schema', current_schema())::text)`
    const deadline = Date.now() + 5000
    while (!counts.includes(MARKER) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    if (!counts.includes(MARKER)) throw new Error(`the marker hint never arrived`)
  } finally {
    await listener.end({ timeout: 5 })
  }
  return counts.filter((changed) => changed !== MARKER)
}
