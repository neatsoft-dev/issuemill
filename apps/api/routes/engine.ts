import { Hono } from "hono"
import type { MiddlewareHandler } from "hono"
import { type EngineOverview, ProjectName } from "@domain/engine"
import { canOpenAdmin } from "@domain/identity"
import type { SignIn } from "@api/services/sign-in.ts"
import type { APIContext } from "../_types.ts"
import { errorResponse } from "../services/error-response.ts"

/** The answer to anyone below operator: the engine's pages do not exist for them. */
export const ENGINE_NOT_FOUND = `Not found`

/** The answer to a project name that is not valid, or that no project with a page has. */
export const PROJECT_NOT_FOUND = `Project not found`

/** What the engine routes call. `index.ts` passes the app's singletons. */
export interface EngineRouteDependencies {
  auth: Pick<SignIn["auth"], "isAuthenticated2FA">
  /** The normal per-user budget the session routes spend too. */
  limit: MiddlewareHandler<APIContext>
  /** Reads the overview of all projects as of `now`. */
  overview(now: Date): Promise<EngineOverview>
  /** Reads one project's page as of `now`; `null` when no project of that name has a page. */
  project(now: Date, name: string): Promise<EngineOverview | null>
  now?: () => Date
}

/**
 * The old engine's state for the SPA's dashboard, mounted at `/api/engine`. Only a signed-in
 * operator with their second factor reaches it; below operator every path answers 404, as the
 * operator area does. It reads only. Its one input is a project's name in the path; a query string
 * is ignored.
 *
 * - `GET /overview` answers the {@link EngineOverview} of all projects.
 * - `GET /projects/:name` answers one project's {@link EngineOverview}. A name that is not a
 *   {@link ProjectName} answers 404 and reads nothing; a valid name that no project with a page has
 *   answers 404 too, as the old dashboard's missing project page did. The name reaches SQL only as
 *   a value compared in code, never as SQL text.
 *
 * A failed read is the API's 500.
 */
export function createEngineRoute(dependencies: EngineRouteDependencies): Hono<APIContext> {
  const now = dependencies.now ?? (() => new Date())
  return new Hono<APIContext>()
    .use(dependencies.auth.isAuthenticated2FA)
    .use(async (c, next) => {
      if (!canOpenAdmin(c.get("auth")!.user.role)) {
        return errorResponse(c, `not_found`, { message: ENGINE_NOT_FOUND })
      }
      await next()
    })
    .use(dependencies.limit)
    .get(`/overview`, async (c) => c.json(await dependencies.overview(now())))
    .get(`/projects/:name`, async (c) => {
      const name = ProjectName(c.req.param(`name`))
      const page = typeof name === `string` ? await dependencies.project(now(), name) : null
      return page ? c.json(page) : errorResponse(c, `not_found`, { message: PROJECT_NOT_FOUND })
    })
}
