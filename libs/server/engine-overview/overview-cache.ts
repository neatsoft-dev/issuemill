/**
 * The overviews kept in memory: one per scope and project-to-group mapping, in one
 * {@link createFreshCache} (docs/engine-overview.md, "Who sees what").
 *
 * @module
 */
import type { EngineOverview } from "@domain/engine"
import type { GroupScope } from "@server/engine-settings/groups.ts"
import { createFreshCache, type FreshCacheOptions } from "./fresh-cache.ts"
import type { ProjectGroupIds } from "./project-scope.ts"

/** The kept overviews' calls. */
export interface OverviewCache {
  /** The overview for `scope` (`null`: the host's), whose totals are counted by `groups`. */
  get(scope: GroupScope | null, groups: ProjectGroupIds): Promise<EngineOverview>
  /** Outdates every overview: the next `get` waits for a read that started after this call. */
  invalidate(): void
}

/** The host's key: its totals count every project, whatever group each is in. */
const HOST = `all`

/** A scoped read's key: its group ids, `unassigned`, and every project with its group. */
type ScopedKey = [string[], boolean, [string, string][]]

function overviewKey(scope: GroupScope | null, groups: ProjectGroupIds): string {
  if (scope === null) return HOST
  const key: ScopedKey = [
    [...scope.groups].sort(),
    scope.unassigned,
    [...groups].map(([project, { group }]): [string, string] => [project, group.id])
      .sort(([a], [b]) => a < b ? -1 : 1),
  ]
  return JSON.stringify(key)
}

/**
 * Keeps `read`'s answers. `read` gets the scope and mapping back out of the key, so an answer is
 * computed from exactly what it is kept under, whatever changes while it is read.
 */
export function createOverviewCache(
  read: (scope: GroupScope | null, groups?: ProjectGroupIds) => Promise<EngineOverview>,
  options: FreshCacheOptions,
): OverviewCache {
  const cache = createFreshCache((key) => {
    if (key === HOST) return read(null)
    const [ids, unassigned, pairs] = JSON.parse(key) as ScopedKey
    return read(
      { groups: new Set(ids), unassigned },
      new Map(pairs.map(([project, id]) => [project, { group: { id } }])),
    )
  }, options)
  return {
    get: (scope, groups) => cache.get(overviewKey(scope, groups)),
    invalidate: cache.invalidate,
  }
}
