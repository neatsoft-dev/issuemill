import { Hono } from "hono"
import type { Context, MiddlewareHandler } from "hono"
import { type } from "arktype"
import {
  AddProjectBody,
  AnswerBody,
  type AnswerInput,
  BudgetBody,
  type BudgetChange,
  type EngineOverview,
  type EngineProjectList,
  type EngineRunList,
  type EngineRunPage,
  type EngineSpend,
  LeadLimitBody,
  type LeadLimitChange,
  MAX_DAILY_BUDGET_USD,
  MAX_PROJECT_LEADS,
  type ProjectCheck,
  ProjectName,
  projectRepo,
  RepositoryName,
  type RunStop,
  SPEND_RANGE_DAYS_MAX,
  SpendQuery,
  spendRange,
  StopRunBody,
  type WaitingAnswer,
} from "@domain/engine"
import { canOpenAdmin, canSteerEngine } from "@domain/identity"
import type { DateRange } from "@spy4x/time/date"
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

/** The answer to a body that is no answer to one "Needs you" row. */
export const ANSWER_INVALID =
  `This answer can't be read. Pick one of the options or write a note of up to 2,000 characters.`

/** The answer to a decision answered with neither an option nor a note. */
export const ANSWER_EMPTY = `Pick an option or write a note. Nothing changed.`

/** The answer to an option the row does not have, or any option on a row that is no decision. */
export const ANSWER_OPTION_INVALID = `This option isn't one of the choices here. Nothing changed.`

/** The answer to a row that does not wait on the owner now. */
export const ASK_NOT_WAITING = `This no longer needs you. Nothing changed.`

/** The answer to a row answered already. */
export const ASK_ANSWERED = `This is answered already. Nothing changed.`

/** The answer to an Undo of an answer that does not exist. */
export const ANSWER_NOT_FOUND = `There's no such answer.`

/** The answer to an Undo of an answer undone already. */
export const ANSWER_UNDONE = `This answer is undone already. Nothing changed.`

/** The answer to a Spend query that is not a range the page can ask for. */
export const SPEND_RANGE_INVALID =
  `Ask for real days as from and to, from not after to, at most ${SPEND_RANGE_DAYS_MAX} days.`

/** The answer to anyone below operator: the engine's pages do not exist for them. */
export const ENGINE_NOT_FOUND = `Not found`

/** The answer to anyone below administrator who asks for an engine write. */
export const ENGINE_ADMIN_ONLY = `Only an administrator can change this. Nothing changed.`

/** The answer to a project name that is not valid, or that no project with a page has. */
export const PROJECT_NOT_FOUND = `Project not found`

/** The answer to a lead limit body that is not a whole number from 0 to the maximum. */
export const LEAD_LIMIT_INVALID =
  `Choose a whole number from 0 to ${MAX_PROJECT_LEADS}. Nothing was saved.`

/** The answer to a lead limit set from a page that showed a limit that is not the one now. */
export const leadLimitChanged = (current: number) =>
  `The lead limit changed since you opened this page. It's now ${current}. Nothing was saved.`

/** The answer to a budget body that is not a whole number of dollars from 0 to the maximum. */
export const BUDGET_INVALID =
  `Choose a whole number of dollars from 0 to ${MAX_DAILY_BUDGET_USD}. Nothing was saved.`

/** The answer to a budget set from a page that showed a budget that is not the one now. */
export const budgetChanged = (current: number) =>
  `The daily budget changed since you opened this page. It's now $${current}. Nothing was saved.`

/** The answer to a run id that is no UUID, or that names no run. */
export const RUN_NOT_FOUND = `No such run`

/** The answer to a stop whose body is not `{ "now": true }` or `{ "now": false }`. */
export const STOP_INVALID = `This stop can't be read. Choose to wrap up and stop, or to stop now.`

/** The answer to a stop of a run that is not running. */
export const RUN_ENDED = `This run had already ended. Nothing was stopped.`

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
  /** Same-origin and session-cookie check for the writes (`MutationGuards.signedIn`). */
  mutationGuard: MiddlewareHandler<APIContext>
  /** What adding a valid repository name would come to now. */
  checkProject(name: string): Promise<ProjectCheck>
  /** Adds a valid repository name as `spy4x/<name>` for the operator, with its audit row. */
  addProject(
    name: string,
    actor: { userId: number; requestId: string | null },
  ): Promise<`added` | `exists` | `no_checkout`>
  /** Stores an answer to one "Needs you" row for the operator, with its audit row. */
  answer(
    input: AnswerInput,
    actor: { userId: number; requestId: string | null },
  ): Promise<
    | { outcome: `answered`; answer: WaitingAnswer }
    | { outcome: `not_waiting` | `answered_already` | `empty` | `option_invalid` }
  >
  /** Undoes the live answer `id` for the operator, with its audit row. */
  undoAnswer(
    id: string,
    actor: { userId: number; requestId: string | null },
  ): Promise<`undone` | `not_found` | `undone_already`>
  /**
   * Asks run `id` of the new engine to stop at `at`, gracefully or now, for the operator, with its
   * audit row; `not_found` for an id its `runs` lack, `ended` for a run that is not running.
   */
  stopRun(
    id: string,
    now: boolean,
    actor: { userId: number; requestId: string | null },
    at: Date,
  ): Promise<{ outcome: `asked`; stop: RunStop } | { outcome: `not_found` | `ended` }>
  /**
   * Sets a project's lead limit to `value` for the operator when it is `expected` now, with its
   * audit row: `set`, `unchanged` when it is `value` already, `changed` with the limit now, or
   * `not_found` for a name no project with a page has.
   */
  setLeadLimit(
    name: string,
    value: number,
    expected: number,
    actor: { userId: number; requestId: string | null },
  ): Promise<
    | { outcome: `set` | `unchanged`; change: LeadLimitChange }
    | { outcome: `changed`; current: number }
    | { outcome: `not_found` }
  >
  /**
   * Sets the daily budget to `value` dollars for the operator when it is `expected` now, with its
   * audit row: `set`, `unchanged` when it is `value` already, or `changed` with the budget now.
   * `now` is the moment today's spend is read for.
   */
  setBudget(
    value: number,
    expected: number,
    actor: { userId: number; requestId: string | null },
    now: Date,
  ): Promise<
    | { outcome: `set` | `unchanged`; change: BudgetChange }
    | { outcome: `changed`; current: number }
  >
  now?: () => Date
}

/**
 * The old engine's state for the SPA's dashboard, mounted at `/api/engine`. Only a signed-in
 * operator with their second factor reaches it; below operator every path answers 404, as the
 * operator area does. Its reads take a project's name or a run's id in the path, and the Spend
 * page's range in its query; any other query string is ignored. Its writes (add a project, answer
 * or undo a "Needs you" row, stop a run, set a lead limit or the daily budget) sit behind the
 * same-origin guard, then need the administrator role, and take a JSON body, each listed below.
 * An operator or supervisor who asks for a write gets 403 `ENGINE_ADMIN_ONLY`: the body is not
 * read and nothing is written, since these writes steer agent runs that act with full rights on
 * the owner's machine.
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
 * - `POST /projects` with `{ name }` (docs/engine-projects.md) adds `spy4x/<name>` at lead limit 0
 *   and answers 201 `{ name, repo }`. Behind the same-origin guard, administrators only. A body that is not exactly a
 *   {@link RepositoryName} under `name` is 400 `PROJECT_NAME_INVALID`; a name registered already
 *   is 409 `PROJECT_EXISTS`; a name with no checkout on the host is 400 `PROJECT_NO_CHECKOUT`.
 *   Each refusal writes nothing.
 * - `POST /answers` with an {@link AnswerBody} (docs/engine-asks.md) answers one "Needs you" row:
 *   a decision with an option, a note or both, any other row with Mark done and an optional note.
 *   It answers 201 with the stored {@link WaitingAnswer}. Behind the same-origin guard, administrators only. A body
 *   that is no `AnswerBody` is 400 `ANSWER_INVALID`; a decision with neither is 400
 *   `ANSWER_EMPTY`; an option the row has not is 400 `ANSWER_OPTION_INVALID`; a row that does not
 *   wait now is 409 `ASK_NOT_WAITING`; a row answered already is 409 `ASK_ANSWERED`.
 * - `DELETE /answers/:id` is Undo and answers 200 `{ id }`. Behind the same-origin guard, administrators only. An id
 *   that is no UUID or names no answer is 404 `ANSWER_NOT_FOUND`; one undone already is 409
 *   `ANSWER_UNDONE`.
 * - `POST /runs/:id/stop` with a {@link StopRunBody} (docs/engine-runs.md, "From the API") asks a
 *   run of the new engine to wrap up and stop (`now: false`) or to stop now, and answers 202
 *   `{ id, stop }`, the pending {@link RunStop}; the run's supervisor acts on it. Behind the
 *   same-origin guard, administrators only. Asking again what is pending answers the same stop and writes nothing. An id
 *   that is no UUID, or no run of the new engine (the mirror's runs included), is 404
 *   `RUN_NOT_FOUND`; a body that is no `StopRunBody` is 400 `STOP_INVALID`; a run that is not
 *   running is 409 `RUN_ENDED`.
 * - `PUT /projects/:name/lead-limit` with a {@link LeadLimitBody} `{ value, expected }`
 *   (docs/engine-projects.md, "Set the lead limit") sets the project's lead limit in this
 *   instance and answers 200 {@link LeadLimitChange} `{ name, leadLimit, previous, running }`.
 *   Behind the same-origin guard, administrators only. A name that is not a {@link ProjectName} or no project with a
 *   page has is 404 with the message `PROJECT_NOT_FOUND`; a body that is no `LeadLimitBody` is 400
 *   `LEAD_LIMIT_INVALID`; a limit that is not `expected` now is 409 `LEAD_LIMIT_CHANGED` with
 *   `details.current`. A `value` equal to the limit now answers 200 and writes nothing, whatever
 *   `expected` says, so a retry that landed already is no conflict; Undo is the same call with the
 *   two numbers swapped.
 * - `PUT /budget` with a {@link BudgetBody} `{ value, expected }` (docs/engine-overview.md, "Set the
 *   daily budget") sets the daily budget in this instance and answers 200 {@link BudgetChange}
 *   `{ budgetUsd, previous, todayUsd }`. Behind the same-origin guard, administrators only. A body that is no
 *   `BudgetBody` is 400 `BUDGET_INVALID`; a budget that is not `expected` now is 409
 *   `BUDGET_CHANGED` with `details.current`. A `value` equal to the budget now answers 200 and
 *   writes nothing; Undo is the same call with the two numbers swapped.
 *
 * Each refusal writes nothing.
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
    .post(`/projects`, dependencies.mutationGuard, adminOnly, async (c) => {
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
    .post(`/answers`, dependencies.mutationGuard, adminOnly, async (c) => {
      // A body that is not JSON, or larger than the API's cap, is no answer either.
      const body = AnswerBody(await readApiJson(c).catch(() => null))
      if (body instanceof type.errors) {
        return errorResponse(c, `bad_request`, {
          message: ANSWER_INVALID,
          reason: `ANSWER_INVALID`,
        })
      }
      const result = await dependencies.answer(body, actorOf(c))
      switch (result.outcome) {
        case `answered`:
          return c.json(result.answer, 201)
        case `empty`:
          return errorResponse(c, `bad_request`, { message: ANSWER_EMPTY, reason: `ANSWER_EMPTY` })
        case `option_invalid`:
          return errorResponse(c, `bad_request`, {
            message: ANSWER_OPTION_INVALID,
            reason: `ANSWER_OPTION_INVALID`,
          })
        case `not_waiting`:
          return errorResponse(c, `conflict`, {
            message: ASK_NOT_WAITING,
            reason: `ASK_NOT_WAITING`,
          })
        case `answered_already`:
          return errorResponse(c, `conflict`, { message: ASK_ANSWERED, reason: `ASK_ANSWERED` })
      }
    })
    .delete(`/answers/:id`, dependencies.mutationGuard, adminOnly, async (c) => {
      const id = runId(c.req.param(`id`))
      const outcome = id === null ? `not_found` : await dependencies.undoAnswer(id, actorOf(c))
      if (outcome === `not_found`) {
        return errorResponse(c, `not_found`, {
          message: ANSWER_NOT_FOUND,
          reason: `ANSWER_NOT_FOUND`,
        })
      }
      if (outcome === `undone_already`) {
        return errorResponse(c, `conflict`, { message: ANSWER_UNDONE, reason: `ANSWER_UNDONE` })
      }
      return c.json({ id })
    })
    .post(`/runs/:id/stop`, dependencies.mutationGuard, adminOnly, async (c) => {
      const id = runId(c.req.param(`id`))
      if (id === null) return runNotFound(c)
      // A body that is not JSON, or larger than the API's cap, is no stop either.
      const body = StopRunBody(await readApiJson(c).catch(() => null))
      if (body instanceof type.errors) {
        return errorResponse(c, `bad_request`, { message: STOP_INVALID, reason: `STOP_INVALID` })
      }
      const result = await dependencies.stopRun(id, body.now, actorOf(c), now())
      switch (result.outcome) {
        case `asked`:
          return c.json({ id, stop: result.stop }, 202)
        case `not_found`:
          return runNotFound(c)
        case `ended`:
          return errorResponse(c, `conflict`, { message: RUN_ENDED, reason: `RUN_ENDED` })
      }
    })
    .put(`/projects/:name/lead-limit`, dependencies.mutationGuard, adminOnly, async (c) => {
      const name = ProjectName(c.req.param(`name`))
      if (typeof name !== `string`) return projectNotFound(c)
      // A body that is not JSON, or larger than the API's cap, is no lead limit either.
      const body = LeadLimitBody(await readApiJson(c).catch(() => null))
      if (body instanceof type.errors) {
        return errorResponse(c, `bad_request`, {
          message: LEAD_LIMIT_INVALID,
          reason: `LEAD_LIMIT_INVALID`,
        })
      }
      const result = await dependencies.setLeadLimit(name, body.value, body.expected, actorOf(c))
      switch (result.outcome) {
        case `set`:
        case `unchanged`:
          return c.json(result.change)
        case `not_found`:
          return projectNotFound(c)
        case `changed`:
          return errorResponse(c, `conflict`, {
            message: leadLimitChanged(result.current),
            reason: `LEAD_LIMIT_CHANGED`,
            details: { current: result.current },
          })
      }
    })
    .put(`/budget`, dependencies.mutationGuard, adminOnly, async (c) => {
      // A body that is not JSON, or larger than the API's cap, is no budget either.
      const body = BudgetBody(await readApiJson(c).catch(() => null))
      if (body instanceof type.errors) {
        return errorResponse(c, `bad_request`, {
          message: BUDGET_INVALID,
          reason: `BUDGET_INVALID`,
        })
      }
      const result = await dependencies.setBudget(body.value, body.expected, actorOf(c), now())
      if (result.outcome === `changed`) {
        return errorResponse(c, `conflict`, {
          message: budgetChanged(result.current),
          reason: `BUDGET_CHANGED`,
          details: { current: result.current },
        })
      }
      return c.json(result.change)
    })
}

const projectNotFound = (c: Context) =>
  errorResponse(c, `not_found`, { message: PROJECT_NOT_FOUND })

/**
 * Refuses an engine write from anyone below administrator with 403 `ENGINE_ADMIN_ONLY`, before
 * the body is read or any dependency is called. It runs after the same-origin guard, so a forged
 * cross-site request is refused the same way whatever the victim's role.
 */
const adminOnly: MiddlewareHandler<APIContext> = async (c, next) => {
  if (!canSteerEngine(c.get("auth")!.user.role)) {
    return errorResponse(c, `forbidden`, {
      message: ENGINE_ADMIN_ONLY,
      reason: `ENGINE_ADMIN_ONLY`,
    })
  }
  await next()
}

const runNotFound = (c: Context) => errorResponse(c, `not_found`, { message: RUN_NOT_FOUND })

const actorOf = (c: Context<APIContext>) => ({
  userId: c.get(`auth`)!.user.id,
  requestId: c.get(`requestId`) ?? null,
})

const invalidName = (c: Context) =>
  errorResponse(c, `bad_request`, { message: PROJECT_NAME_INVALID, reason: `PROJECT_NAME_INVALID` })
