/**
 * Fixtures of the shadow report's integration tests, shared with the parity report's: a schema of
 * its own with the engine migrations, and tick decisions on one day. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than
 * skipping.
 *
 * @module
 */
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type Decision, DecisionKind } from "@server/engine-queue/queue.ts"
import { insertDecisions } from "@server/engine-queue/store.ts"
import { applyMigrations } from "./migrations.ts"

/** The migrations the shadow report reads: the mirror's tables and the tick's. */
export const SHADOW_MIGRATIONS = [
  `2026_12_16_0004_engine_tables.sql`,
  `2026_12_16_0021_engine_load_hold_signals.sql`,
  `2026_12_16_0007_engine_queue.sql`,
  `2026_12_16_0008_tick_decision_kinds.sql`,
  `2026_12_16_0024_engine_wakes_red_mains_releases.sql`,
  `2026_12_16_0026_tick_red_mains.sql`,
  `2026_12_16_0028_tick_releases.sql`,
]

/** The day the fixtures live on, and a time of it. */
export const DAY = `2026-11-12`
export const at = (time: string) => new Date(`${DAY}T${time}:00.000Z`)

/** Runs `body` on a schema of its own with `migrations` applied, dropped afterwards. */
export async function withEngineSchema(
  migrations: readonly string[],
  body: (sql: postgres.Sql) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_shadow_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 2,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql, [...migrations])
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A decision on `issue` of financy, a `would_start` at rank 2 unless `over` says otherwise. */
export const pick = (issue: string, over: Partial<Decision> = {}): Decision => ({
  kind: DecisionKind.WouldStart,
  reason: `next in the queue: backlog`,
  project: `financy`,
  issue,
  rank: 2,
  waitsOn: [],
  ...over,
})

/** Records one tick at `time` of {@link DAY} with `decisions`. */
export const tickAt = (sql: postgres.Sql, time: string, decisions: Decision[]) =>
  sql.begin((tx) => insertDecisions(tx, uuidV7(), decisions, at(time)))
