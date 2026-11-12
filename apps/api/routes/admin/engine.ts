import { Hono } from "hono"
import type { MiddlewareHandler } from "hono"
import type { EngineOverview } from "@domain/engine"
import { readEngineOverview } from "@server/engine-overview/read-overview.ts"
import type { APIContext } from "../../_types.ts"
import type { AdminApiModule } from "./module.ts"

/** What the engine module's route calls. */
export interface AdminEngineRouteDependencies {
  limit: MiddlewareHandler<APIContext>
  /** Reads the overview of all projects now. */
  overview(): Promise<EngineOverview>
}

/** `GET /engine/overview` answers the same {@link EngineOverview} the SPA's dashboard reads. */
export function createAdminEngineRoutes(
  dependencies: AdminEngineRouteDependencies,
): Hono<APIContext> {
  return new Hono<APIContext>()
    .get(`/engine/overview`, dependencies.limit, async (c) => c.json(await dependencies.overview()))
}

/** The engine module: the old engine's overview of all projects, read-only. */
export const engineAdminModule: AdminApiModule = {
  id: `engine`,
  routes: ({ sql, limit, now }) =>
    createAdminEngineRoutes({ limit, overview: () => readEngineOverview(sql, now()) }),
}
