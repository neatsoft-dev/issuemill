/**
 * The kept Now and project pages. A module of its own, so `index.ts`, which serves and discards
 * them, and `realtimeHub.ts`, which discards them after a command, share one set.
 *
 * @module
 */
import { createFreshCache } from "@server/engine-overview/fresh-cache.ts"
import { createOverviewCache } from "@server/engine-overview/overview-cache.ts"
import { readEngineOverview, readEngineProject } from "@server/engine-overview/read-overview.ts"
import { sql } from "./db.ts"
import { log } from "./log.ts"

// Now and the project pages take seconds to read, so their last answers wait in memory
// (docs/engine-overview.md, "Live updates").
const overviewCacheOptions = {
  maxAgeMs: 15_000,
  maxServedAgeMs: 5 * 60_000,
  maxEntries: 200,
  onError: (error: unknown) => log(`error: cannot refresh the engine overview`, error),
}
export const overviews = createOverviewCache(
  (scope, groups) => readEngineOverview(sql, new Date(), scope, groups),
  overviewCacheOptions,
)
export const projectOverviews = createFreshCache(
  (name) => readEngineProject(sql, new Date(), name),
  overviewCacheOptions,
)

export const keptPages = { overview: overviews, projects: projectOverviews }
