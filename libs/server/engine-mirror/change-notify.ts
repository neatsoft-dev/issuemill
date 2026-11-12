/**
 * The hint that the mirror or the transcript import changed the `engine_*` tables
 * (docs/engine-mirror.md, "Change notifications"). It carries only how many rows changed:
 * whoever hears it reads the tables again.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { announceJson, listenJson } from "@spy4x/server/db/notify"

/** The Postgres channel a mirror pass that changed rows announces on, at its commit. */
export const ENGINE_CHANGE_CHANNEL = `engine_change`

/** What a payload on {@link ENGINE_CHANGE_CHANNEL} must look like; anything else is dropped. */
export const engineChangeSchema = type({
  "+": `reject`,
  changed: `number.integer & number.safe >= 1`,
})

/** A pass that inserted, updated or deleted `changed` rows in all. */
export type EngineChange = typeof engineChangeSchema.infer

/**
 * Announces `changed` rows on {@link ENGINE_CHANGE_CHANNEL}. Inside a transaction the hint goes
 * out when it commits and never when it rolls back. A pass that changed nothing sends nothing.
 */
export async function announceEngineChange(
  tx: postgres.Sql | postgres.TransactionSql,
  changed: number,
): Promise<void> {
  if (changed < 1) return
  await announceJson(tx, ENGINE_CHANGE_CHANNEL, { changed } satisfies EngineChange)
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
    onMessage: ({ changed }) => options.onChange({ changed }),
    onListen: options.onListen,
  })
}
