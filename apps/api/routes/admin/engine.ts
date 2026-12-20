import { Hono } from "hono"
import type { MiddlewareHandler } from "hono"
import type { EngineOverview, EngineRunPage } from "@domain/engine"
import { readEngineOverview } from "@server/engine-overview/read-overview.ts"
import { readEngineRun } from "@server/engine-run/read-run.ts"
import { errorResponse } from "../../services/error-response.ts"
import { RUN_NOT_FOUND, runId } from "../engine.ts"
import type { APIContext } from "../../_types.ts"
import type { AdminApiModule } from "./module.ts"

/** What the engine module's route calls. */
export interface AdminEngineRouteDependencies {
  limit: MiddlewareHandler<APIContext>
  /** Reads the overview of all projects now. */
  overview(): Promise<EngineOverview>
  /** Reads one run's page now; `null` when there is no such run. */
  run(id: string): Promise<EngineRunPage | null>
}

/**
 * `GET /engine/overview` answers the same {@link EngineOverview} the SPA's dashboard reads, and
 * `GET /engine/runs/:id` the same {@link EngineRunPage} as its run page: 404 for an id that is no
 * UUID, without a read, and for a run the mirror does not hold.
 */
export function createAdminEngineRoutes(
  dependencies: AdminEngineRouteDependencies,
): Hono<APIContext> {
  return new Hono<APIContext>()
    .get(`/engine/overview`, dependencies.limit, async (c) => c.json(await dependencies.overview()))
    .get(`/engine/runs/:id`, dependencies.limit, async (c) => {
      const id = runId(c.req.param(`id`))
      const run = id === null ? null : await dependencies.run(id)
      return run ? c.json(run) : errorResponse(c, `not_found`, { message: RUN_NOT_FOUND })
    })
}

/** The engine module: the old engine's overview of all projects, read-only. */
export const engineAdminModule: AdminApiModule = {
  id: `engine`,
  routes: ({ sql, limit, now }) =>
    createAdminEngineRoutes({
      limit,
      overview: () => readEngineOverview(sql, now()),
      // Every group's run, as the host sees it: the admin overview has no groups yet.
      run: (id) => readEngineRun(sql, id, now(), null),
    }),
}
