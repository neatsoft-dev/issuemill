import { Hono } from "hono"
import type { Context, MiddlewareHandler } from "hono"
import { type } from "arktype"
import {
  ENGINE_ERROR_MESSAGES,
  type EngineOverview,
  type EngineProjectList,
  type EngineRunList,
  type EngineRunPage,
  type EngineSpend,
  type ProjectCheck,
  ProjectName,
  RepositoryName,
  SPEND_RANGE_DAYS_MAX,
  SpendQuery,
  spendRange,
} from "@domain/engine"
import { canOpenAdmin } from "@domain/identity"
import type { DateRange } from "@spy4x/time/date"
import type { SignIn } from "@api/services/sign-in.ts"
import type { APIContext } from "../_types.ts"
import { errorResponse } from "../services/error-response.ts"

/** The answer to a name that is not a `RepositoryName`, in the screen's words. */
export const PROJECT_NAME_INVALID = ENGINE_ERROR_MESSAGES.PROJECT_NAME_INVALID

/** The answer to a Spend query that is not a range the page can ask for. */
export const SPEND_RANGE_INVALID =
  `Ask for real days as from and to, from not after to, at most ${SPEND_RANGE_DAYS_MAX} days.`

/** The answer to anyone below operator: the engine's pages do not exist for them. */
export const ENGINE_NOT_FOUND = `Not found`

/** The answer to a project name that is not valid, or that no project with a page has. */
export const PROJECT_NOT_FOUND = ENGINE_ERROR_MESSAGES.PROJECT_NOT_FOUND

/** The answer to a run id that is no UUID, or that names no run. */
export const RUN_NOT_FOUND = ENGINE_ERROR_MESSAGES.RUN_NOT_FOUND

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
  /** Reads every project's row as of `now`, for the Projects page. */
  projects(now: Date): Promise<EngineProjectList>
  /** Reads every run, newest first, for the Runs page. */
  runs(): Promise<EngineRunList>
  /** Reads the Spend page as of `now`, its range sections over `range` (`null`: this month). */
  spend(now: Date, range: DateRange | null): Promise<EngineSpend>
  /** Reads one run's page as of `now`; `null` when there is no such run. */
  run(id: string, now: Date): Promise<EngineRunPage | null>
  /** What adding a valid repository name would come to now. */
  checkProject(name: string): Promise<ProjectCheck>
  now?: () => Date
}

/**
 * The old engine's state for the SPA's dashboard, mounted at `/api/engine`. Only a signed-in
 * operator with their second factor reaches it; below operator every path answers 404, as the
 * operator area does. Its reads take a project's name or a run's id in the path, and the Spend
 * page's range in its query; any other query string is ignored. It holds reads only: the engine's
 * writes are operations (`features/engine/operations.ts`).
 *
 * - `GET /overview` answers the {@link EngineOverview} of all projects.
 * - `GET /projects` answers the {@link EngineProjectList}: one row per project with a page, with its
 *   runs going now, lead limit, queued items, "Needs you" rows and 7-day spend. It takes no input;
 *   its read is a fixed number of queries whatever the number of projects, and each row is about
 *   100 bytes of JSON.
 * - `GET /projects/:name` answers one project's {@link EngineOverview}. A name that is not a
 *   {@link ProjectName} answers 404 and reads nothing; a valid name that no project with a page has
 *   answers 404 too, as the old dashboard's missing project page did. The name reaches SQL only as
 *   a value compared in code, never as SQL text.
 * - `GET /runs` answers the {@link EngineRunList}: every run, newest first, one slim row each. It
 *   takes no input; at 10,000 runs with 70-character titles the answer is about 3.1 MB of JSON
 *   before compression.
 * - `GET /spend?from=YYYY-MM-DD&to=YYYY-MM-DD` answers the {@link EngineSpend}: today, the budget
 *   and the key figures as of now, and the range sections over those inclusive engine days, or
 *   over the current month without either. A query that is no {@link SpendQuery} (one end only, a
 *   day the calendar lacks, `from` after `to`, more than {@link SPEND_RANGE_DAYS_MAX} days) is 400
 *   `SPEND_RANGE_INVALID` without a read. Other keys are ignored.
 * - `GET /runs/:id` answers the {@link EngineRunPage}. An id that is no UUID answers 404 without a
 *   read, and so does a run the mirror does not hold.
 * - `GET /projects/:name/check` answers `{ name, state }`, the {@link ProjectCheck} of a
 *   {@link RepositoryName}, for the "Add project" page's check as you type; any other name is 400
 *   `PROJECT_NAME_INVALID` without a read.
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
    .get(`/projects`, async (c) => c.json(await dependencies.projects(now())))
    .get(`/projects/:name`, async (c) => {
      const name = ProjectName(c.req.param(`name`))
      const page = typeof name === `string` ? await dependencies.project(now(), name) : null
      return page ? c.json(page) : projectNotFound(c)
    })
    .get(`/runs`, async (c) => c.json(await dependencies.runs()))
    .get(`/spend`, async (c) => {
      const query = SpendQuery(c.req.query())
      if (query instanceof type.errors) {
        return errorResponse(c, `bad_request`, {
          message: SPEND_RANGE_INVALID,
          reason: `SPEND_RANGE_INVALID`,
        })
      }
      return c.json(await dependencies.spend(now(), spendRange(query)))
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
}

const projectNotFound = (c: Context) =>
  errorResponse(c, `not_found`, { message: PROJECT_NOT_FOUND })

const invalidName = (c: Context) =>
  errorResponse(c, `bad_request`, { message: PROJECT_NAME_INVALID, reason: `PROJECT_NAME_INVALID` })
