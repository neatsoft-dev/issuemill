/**
 * The overview of all projects, read from the mirrored `engine_*` tables and `v_*` views
 * (docs/engine-overview.md).
 *
 * @module
 */
import type postgres from "postgres"
import type { EngineOverview } from "@domain/engine"
import { readBanner } from "./banner.ts"
import { readDaily } from "./daily.ts"
import { readKpis, readTodayUsd } from "./kpis.ts"
import { readQueue } from "./queue.ts"
import { readRuns } from "./runs.ts"
import { readWaiting } from "./waiting.ts"

/**
 * Reads every card in one read-only snapshot, so the cards agree with each other even while a
 * mirror pass commits. Any failed read fails the whole overview.
 * Every column with an underscore is read under a camelCase alias, so the rows look the same
 * through the API's `postgres.camel` client and through a plain one.
 */
export async function readEngineOverview(sql: postgres.Sql, now: Date): Promise<EngineOverview> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const todayUsd = await readTodayUsd(db, now)
    const banner = await readBanner(db, now, todayUsd)
    const runs = await readRuns(db)
    return {
      now: now.toISOString(),
      empty: runs.length === 0 && banner.lastImport === null,
      banner,
      todayUsd,
      kpis: await readKpis(db, now),
      daily: await readDaily(db, now),
      runs,
      waiting: await readWaiting(db),
      queue: await readQueue(db),
    }
  })
}
