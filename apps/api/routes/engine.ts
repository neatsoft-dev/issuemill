import { Hono } from "hono"
import type { Context, MiddlewareHandler } from "hono"
import { type } from "arktype"
import {
  AddProjectBody,
  type EngineOverview,
  type EngineRunPage,
  type ProjectCheck,
  ProjectName,
  projectRepo,
  RepositoryName,
} from "@domain/engine"
import { canOpenAdmin } from "@domain/identity"
import type { SignIn } from "@api/services/sign-in.ts"
import type { APIContext } from "../_types.ts"
import { errorResponse } from "../services/error-response.ts"
import { readApiJson } from "../services/json-body.ts"

/** The answer to a name that is not a `RepositoryName`, in the screen's words. */
export const PROJECT_NAME_INVALID =
  `Use the repository name only: letters, digits, dots, dashes and underscores, up to 100 characters.`

/** The answer to a name registered already. */
export const PROJECT_EXISTS = `This project is registered already. Nothing changed.`

/** The answer to a name with no checkout on the host. */
export const PROJECT_NO_CHECKOUT = `There's no checkout of this repository on this machine.`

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
  /** Same-origin and session-cookie check for the writes (`MutationGuards.signedIn`). */
  mutationGuard: MiddlewareHandler<APIContext>
  /** What adding a valid repository name would come to now. */
  checkProject(name: string): Promise<ProjectCheck>
  /** Adds a valid repository name as `spy4x/<name>` for the operator, with its audit row. */
  addProject(
    name: string,
    actor: { userId: number; requestId: string | null },
  ): Promise<`added` | `exists` | `no_checkout`>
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
 * - `GET /projects/:name/check` answers `{ name, state }`, the {@link ProjectCheck} of a
 *   {@link RepositoryName}, for the "Add project" page's check as you type; any other name is 400
 *   `PROJECT_NAME_INVALID` without a read.
 * - `POST /projects` with `{ name }` (docs/engine-projects.md) adds `spy4x/<name>` at lead limit 0
 *   and answers 201 `{ name, repo }`. Behind the same-origin guard. A body that is not exactly a
 *   {@link RepositoryName} under `name` is 400 `PROJECT_NAME_INVALID`; a name registered already
 *   is 409 `PROJECT_EXISTS`; a name with no checkout on the host is 400 `PROJECT_NO_CHECKOUT`.
 *   Each refusal writes nothing.
 *
 * A failed read or write is the API's 500.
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
    .get(`/projects/:name/check`, async (c) => {
      const name = RepositoryName(c.req.param(`name`))
      if (typeof name !== `string`) return invalidName(c)
      return c.json({ name, state: await dependencies.checkProject(name) })
    })
    .post(`/projects`, dependencies.mutationGuard, async (c) => {
      // A body that is not JSON, or larger than the API's cap, is not one repository name either.
      const body = AddProjectBody(await readApiJson(c).catch(() => null))
      if (body instanceof type.errors) return invalidName(c)
      const outcome = await dependencies.addProject(body.name, {
        userId: c.get(`auth`)!.user.id,
        requestId: c.get(`requestId`) ?? null,
      })
      if (outcome === `exists`) {
        return errorResponse(c, `conflict`, { message: PROJECT_EXISTS, reason: `PROJECT_EXISTS` })
      }
      if (outcome === `no_checkout`) {
        return errorResponse(c, `bad_request`, {
          message: PROJECT_NO_CHECKOUT,
          reason: `PROJECT_NO_CHECKOUT`,
        })
      }
      return c.json({ name: body.name, repo: projectRepo(body.name) }, 201)
    })
}

const invalidName = (c: Context) =>
  errorResponse(c, `bad_request`, { message: PROJECT_NAME_INVALID, reason: `PROJECT_NAME_INVALID` })
