import { Hono } from "hono"
import type { MiddlewareHandler } from "hono"
import type { AdminOverview, EngineRunPage } from "@domain/engine"
import { readAdminOverview, viewerOverview } from "@server/engine-overview/read-overview.ts"
import { readEngineRun } from "@server/engine-run/read-run.ts"
import { errorResponse } from "../../services/error-response.ts"
import { type EngineViewer, RUN_NOT_FOUND, runId } from "../engine.ts"
import type { APIContext } from "../../_types.ts"
import type { AdminApiModule } from "./module.ts"

/** What the engine module's route calls. */
export interface AdminEngineRouteDependencies {
  limit: MiddlewareHandler<APIContext>
  /** Reads the overview now, cut to the projects of the groups `viewer` sees. */
  overview(viewer: EngineViewer): Promise<AdminOverview>
  /** Reads one run's page now; `null` when there is no such run. */
  run(id: string): Promise<EngineRunPage | null>
}

/**
 * `GET /engine/overview` answers an {@link AdminOverview}, read on each request, and
 * `GET /engine/runs/:id` the same {@link EngineRunPage} as its run page: 404 for an id that is no
 * UUID, without a read, and for a run the mirror does not hold.
 */
export function createAdminEngineRoutes(
  dependencies: AdminEngineRouteDependencies,
): Hono<APIContext> {
  return new Hono<APIContext>()
    .get(`/engine/overview`, dependencies.limit, async (c) => {
      const { id, role } = c.get(`auth`)!.user
      return c.json(await dependencies.overview({ id, role }))
    })
    .get(`/engine/runs/:id`, dependencies.limit, async (c) => {
      const id = runId(c.req.param(`id`))
      const run = id === null ? null : await dependencies.run(id)
      return run ? c.json(run) : errorResponse(c, `not_found`, { message: RUN_NOT_FOUND })
    })
}

/** The engine module: the overview, cut to the viewer's groups, read-only. */
export const engineAdminModule: AdminApiModule = {
  id: `engine`,
  routes: ({ sql, limit, now }) =>
    createAdminEngineRoutes({
      limit,
      // Read uncached: the page is read once when opened, and the route is rate limited. No group
      // is selected, so the answer is never `null`.
      overview: async (viewer) =>
        (await viewerOverview(
          sql,
          (scope, groups) => readAdminOverview(sql, now(), scope, groups),
          viewer,
          now(),
        ))!,
      // Every group's run, as the host sees it: the admin run page has no groups yet.
      run: (id) => readEngineRun(sql, id, now(), null),
    }),
}
