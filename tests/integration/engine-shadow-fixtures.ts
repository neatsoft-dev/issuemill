/**
 * Fixtures of the shadow report's integration tests, shared with the parity report's: a schema of
 * its own with every migration, and tick decisions on one day. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than
 * skipping.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type Decision, DecisionKind } from "@server/engine-queue/queue.ts"
import { insertDecisions } from "@server/engine-queue/store.ts"
import { migratedSchema } from "./migrated-schema.ts"

/** The day the fixtures live on, and a time of it. */
export const DAY = `2026-11-12`
export const at = (time: string) => new Date(`${DAY}T${time}:00.000Z`)

export const { withSchema: withEngineSchema, withFreshSchema } = migratedSchema({ max: 2 })

/** A decision on `issue` of shop, a `would_start` at rank 2 unless `over` says otherwise. */
export const pick = (issue: string, over: Partial<Decision> = {}): Decision => ({
  kind: DecisionKind.WouldStart,
  reason: `next in the queue: backlog`,
  project: `shop`,
  issue,
  rank: 2,
  waitsOn: [],
  ...over,
})

/** Records one tick at `time` of {@link DAY} with `decisions`, every project in shadow mode. */
export const tickAt = (sql: postgres.Sql, time: string, decisions: Decision[]) =>
  sql.begin((tx) => insertDecisions(tx, uuidV7(), decisions, at(time), new Set()))
