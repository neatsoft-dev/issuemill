import { Hono } from "hono"
import type { MiddlewareHandler } from "hono"
import { type } from "arktype"
import { type EngineOverview, type EngineRunPage, ProjectName } from "@domain/engine"
import { canOpenAdmin } from "@domain/identity"
import type { SignIn } from "@api/services/sign-in.ts"
import type { APIContext } from "../_types.ts"
import { errorResponse } from "../services/error-response.ts"

/** The answer to anyone below operator: the engine's pages do not exist for them. */
export const ENGINE_NOT_FOUND = `Not found`

/** The answer to a project name that is not valid, or that no project with a page has. */
export const PROJECT_NOT_FOUND = `Project not found`

/** The answer to a run id that is no UUID, or that names no run. */
export const RUN_NOT_FOUND = `No such run`

const RunId = type(`string.uuid`)

/** A run's id from the address: a UUID of any version, as the old engine's are; else `null`. */
export function runId(value: string): string | null {
  const id = RunId(value)
  return id instanceof type.errors ? null : id
}

/** What the engine routes call. `index.ts` passes the app's singletons. */
export interface EngineRouteDependencies {
  auth: Pick<SignIn["auth"], "isAuthenticated2FA">
  /** The normal per-user budget the session routes spend too. */
  limit: MiddlewareHandler<APIContext>
  /** Reads the overview of all projects as of `now`. */
  overview(now: Date): Promise<EngineOverview>
  /** Reads one project's page as of `now`; `null` when no project of that name has a page. */
  project(now: Date, name: string): Promise<EngineOverview | null>
  /** Reads one run's page as of `now`; `null` when there is no such run. */
  run(id: string, now: Date): Promise<EngineRunPage | null>
  now?: () => Date
}

/**
 * The old engine's state for the SPA's dashboard, mounted at `/api/engine`. Only a signed-in
 * operator with their second factor reaches it; below operator every path answers 404, as the
 * operator area does. It reads only. Its inputs are a project's name or a run's id in the path;
 * a query string is ignored.
 *
 * - `GET /overview` answers the {@link EngineOverview} of all projects.
 * - `GET /projects/:name` answers one project's {@link EngineOverview}. A name that is not a
 *   {@link ProjectName} answers 404 and reads nothing; a valid name that no project with a page has
 *   answers 404 too, as the old dashboard's missing project page did. The name reaches SQL only as
 *   a value compared in code, never as SQL text.
 * - `GET /runs/:id` answers the {@link EngineRunPage}. An id that is no UUID answers 404 without a
 *   read, and so does a run the mirror does not hold.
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
    .get(`/runs/:id`, async (c) => {
      const id = runId(c.req.param(`id`))
      const run = id === null ? null : await dependencies.run(id, now())
      return run ? c.json(run) : errorResponse(c, `not_found`, { message: RUN_NOT_FOUND })
    })
}
