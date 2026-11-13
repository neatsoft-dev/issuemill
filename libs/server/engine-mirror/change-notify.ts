/**
 * The hint that the mirror or the transcript import changed the `engine_*` tables
 * (docs/engine-mirror.md, "Change notifications"). It carries how many rows changed and in which schema:
 * whoever hears it reads the tables again.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { listenJson } from "@spy4x/server/db/notify"

/** The Postgres channel a mirror pass that changed rows announces on, at its commit. */
export const ENGINE_CHANGE_CHANNEL = `engine_change`

/** What a payload on {@link ENGINE_CHANGE_CHANNEL} must look like; anything else is dropped. */
export const engineChangeSchema = type({
  "+": `reject`,
  changed: `number.integer & number.safe >= 1`,
  "schema?": `string <= 63`,
})

/**
 * A pass that inserted, updated or deleted `changed` rows in all, in the tables of `schema` (the
 * writer's `current_schema()`), so a listener on a database that other schemas share, such as
 * parallel integration tests, can tell its own hints apart.
 */
export type EngineChange = typeof engineChangeSchema.infer

/**
 * Announces `changed` rows on {@link ENGINE_CHANGE_CHANNEL}, with the schema it wrote. Inside a
 * transaction the hint goes out when it commits and never when it rolls back. A pass that changed
 * nothing sends nothing.
 */
export async function announceEngineChange(
  tx: postgres.Sql | postgres.TransactionSql,
  changed: number,
): Promise<void> {
  if (changed < 1) return
  await tx`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL},
    json_build_object('changed', ${changed}::int8, 'schema', current_schema())::text)`
}

/**
 * Calls `onChange` for every valid hint on {@link ENGINE_CHANGE_CHANNEL}, and `onListen` each time
 * the channel is subscribed (at start and after a reconnect, when hints may have been missed).
 * Returns a function that stops listening.
 */
export async function listenForEngineChanges(
  sql: postgres.Sql,
  options: { onChange: (change: EngineChange) => void; onListen?: () => void },
): Promise<() => Promise<void>> {
  return await listenJson(sql, ENGINE_CHANGE_CHANNEL, {
    schema: engineChangeSchema,
    onMessage: (change) => options.onChange(change),
    onListen: options.onListen,
  })
}
