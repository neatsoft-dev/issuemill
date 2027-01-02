import { Hono } from "hono"
import type { Context, MiddlewareHandler } from "hono"
import { type } from "arktype"
import { PayloadTooLargeError, readBoundedBody, readContentLength } from "@spy4x/net/bounded-body"
import { matchesContentType, SNIFF_BYTES } from "@spy4x/server/storage"
import {
  CHAT_DICTATION_MAX_BYTES,
  CHAT_DICTATION_MESSAGES,
  CHAT_DICTATION_TYPES,
  CHAT_IMAGE_MAX_BYTES,
  CHAT_IMAGE_MESSAGES,
  CHAT_IMAGE_TYPES,
  type ChatDictationErrorCode,
  type ChatImage,
  type ChatImageErrorCode,
  ChatsQuery,
  DailyDigestDateParam,
  type DailyDigestList,
  DailyDigestListQuery,
  type DailyDigestPage,
  DailyDigestPageQuery,
  type DigestList,
  DigestListQuery,
  type DigestPage,
  ENGINE_ERROR_MESSAGES,
  type EngineChat,
  type EngineChatList,
  type EngineOverview,
  type EngineProjectList,
  type EnginePushStatus,
  type EngineRunList,
  type EngineRunPage,
  type EngineSpend,
  type ProjectCheck,
  ProjectName,
  type QuotaPools,
  RepositoryName,
  RUN_SEARCH_MAX,
  type RunListPage,
  RunListQuery,
  type RunPageRequest,
  runPageRequest,
  SPEND_RANGE_DAYS_MAX,
  SpendQuery,
  spendRange,
  WeeklyListQuery,
  type WeeklyMessageList,
  type WeeklyMessagePage,
} from "@domain/engine"
import { canOpenAdmin, canSteerEngine, type Language, type UserRole } from "@domain/identity"
import type { RunListCursor } from "@server/engine-overview/run-list-cursor.ts"
import type { ChatImageRefusal } from "@server/engine-runs/+lib.ts"
import type { DateRange } from "@spy4x/time/date"
import type { FormatSettings } from "@spy4x/time/format"
import type { SignIn } from "@api/services/sign-in.ts"
import type { APIContext } from "../_types.ts"
import type { DictationOutcome } from "../features/engine/dictation.ts"
import type { MutationGuards } from "../middlewares/mutation-guards.ts"
import { errorResponse } from "../services/error-response.ts"

/** The answer to a name that is not a `RepositoryName`, in the screen's words. */
export const PROJECT_NAME_INVALID = ENGINE_ERROR_MESSAGES.PROJECT_NAME_INVALID

/** The answer to a Spend query that is not a range the page can ask for. */
export const SPEND_RANGE_INVALID =
  `Ask for real days as from and to, from not after to, at most ${SPEND_RANGE_DAYS_MAX} days.`

/** The answer to a Runs query that is not a {@link RunListQuery}. */
export const RUNS_QUERY_INVALID =
  `Ask for runs with a search of at most ${RUN_SEARCH_MAX} characters, an ISO time as since, a known time zone, region format and clock, and a whole number as limit.`

/** The answer to a Runs cursor that was altered, or issued to someone else or for another list. */
export const RUNS_CURSOR_INVALID = `This list's next page can't be read. Reload the page.`

/** The answer to anyone below operator: the engine's pages do not exist for them. */
export const ENGINE_NOT_FOUND = `Not found`

/** The answer to an operator or supervisor asking for the push state, which names the topic. */
export const PUSHES_ADMIN_ONLY = `Only an administrator can see the push settings.`

/**
 * The answer to an operator or supervisor checking a name to add. Only an administrator may add a
 * project, and the check would tell anyone else which names the projects of other groups take.
 */
export const CHECK_ADMIN_ONLY = `Only an administrator can add a project.`

/** The answer to a project name that is not valid, or that no project with a page has. */
export const PROJECT_NOT_FOUND = ENGINE_ERROR_MESSAGES.PROJECT_NOT_FOUND

/** The answer to a run id that is no UUID, or that names no run. */
export const RUN_NOT_FOUND = ENGINE_ERROR_MESSAGES.RUN_NOT_FOUND

/** The answer to a days list or day page query with a bad date or group id. */
export const DAYS_QUERY_INVALID = `Ask for days with a valid YYYY-MM-DD date and optional group id.`

/** The answer to a digest id that is no UUID, or that names no digest. */
export const DIGEST_NOT_FOUND = `Digest not found`

/** The answer to a digest list query whose `before` is no UUID or names no digest. */
export const DIGESTS_QUERY_INVALID = `Ask for digests before the id of a digest that exists.`

/** The answer to a weekly message's id that is no UUID, or that names no message. */
export const WEEKLY_NOT_FOUND = `Weekly message not found`

/** The answer to a weekly list query whose `before` is no UUID or names no message. */
export const WEEKLY_QUERY_INVALID =
  `Ask for weekly messages before the id of a message that exists.`

/** The answer to a chat id that is no UUID, or that names no chat. */
export const CHAT_NOT_FOUND = ENGINE_ERROR_MESSAGES.CHAT_NOT_FOUND

/** The answer to a chats query that is no {@link ChatsQuery}. */
export const CHATS_QUERY_INVALID = `Ask for chats with a run's id as run, or with no query.`

const RunId = type(`string.uuid`)

/** The dashboards accept a selected group UUID of any version. */
const ProjectsQuery = type({ "group?": `string.uuid` })

/** The answer to a `group` that is no UUID. */
export const PROJECTS_QUERY_INVALID = `Ask for a group by its id.`

/**
 * The answer to a group the person is no member of, or that is deleted or unknown: the same words
 * the groups' own reads give (`Reason.GROUP_NOT_FOUND`), since nothing was written.
 */
export const GROUP_NOT_FOUND = `This group doesn't exist, or you're no longer in it.`

/**
 * A run's or a chat's id from the address: a UUID of any version, as the old engine's are; else
 * `null`.
 */
export function runId(value: string): string | null {
  const id = RunId(value)
  return id instanceof type.errors ? null : id
}

/** Who reads: the signed-in person, whose groups decide which projects and accounts they see. */
export interface EngineViewer {
  id: number
  role: UserRole | null
}

/** What the engine routes call. `index.ts` passes the app's singletons. */
export interface EngineRouteDependencies {
  auth: Pick<SignIn["auth"], "isAuthenticated2FA">
  /** Refuses a chat image's upload or delete that comes from another site. */
  mutationGuards: MutationGuards
  /** The normal per-user budget the session routes spend too. */
  limit: MiddlewareHandler<APIContext>
  /** Reads chat `id` as of `now`; `null` when there is no such chat or `viewer` may not see it. */
  chat(id: string, now: Date, viewer: EngineViewer): Promise<EngineChat | null>
  /**
   * Reads the chats list as of `now` that `viewer` may see: those about run `run` only, or every
   * chat for `null`.
   */
  chats(now: Date, run: string | null, viewer: EngineViewer): Promise<EngineChatList>
  /** Whether the person has reached the cap on unexpired, unattached images. */
  chatImagesFull(userId: number, now: Date): Promise<boolean>
  /**
   * Turns an upload into the image to store, or says why it cannot be; a throw means try again
   * later. The bytes are an image of one of the accepted types already.
   */
  stripChatImage(bytes: Uint8Array): Promise<ChatImage | ChatImageRefusal>
  /**
   * Dictates one clip for person `userId` (budget, speech-to-text, cleanup); `null` when no
   * provider key is set. Never stores the audio and never makes a chat turn.
   */
  dictate: ((userId: number, audio: Blob) => Promise<DictationOutcome>) | null
  /** Keeps `image` as person `userId`'s as of `now` and answers its id; `null` at the cap. */
  keepChatImage(userId: number, image: ChatImage, now: Date): Promise<string | null>
  /** Reads person `userId`'s chat image `id`; `null` when it is not theirs or not there. */
  chatImage(id: string, userId: number): Promise<ChatImage | null>
  /** Deletes person `userId`'s unattached chat image `id`; whether it was there. */
  deleteChatImage(id: string, userId: number): Promise<boolean>
  /**
   * Reads the overview of all projects as of `now`, cut to the projects of the groups `viewer` sees,
   * or of `group` when given (docs/engine-overview.md, "Who sees what"); `null` when `viewer` is
   * no member of `group`.
   */
  overview(now: Date, viewer: EngineViewer, group: string | null): Promise<EngineOverview | null>
  /** Reads the recorded push state and the latest test push request. */
  pushes(): Promise<EnginePushStatus>
  /** The person's role read live, never from the session; `null` when they are gone or blocked. */
  roleOf(userId: number): Promise<UserRole | null>
  /**
   * Reads one project's page as of `now`; `null` when no project of that name has a page, or when
   * `viewer` is not a member of its group (docs/engine-projects.md, "Groups").
   */
  project(now: Date, name: string, viewer: EngineViewer): Promise<EngineOverview | null>
  /**
   * Reads the rows of the projects `viewer` sees as of `now`, for the Projects and Limits pages:
   * those of `group` only (`null`: every group they see). `null` when `viewer` is no member of
   * `group`, or it is deleted or unknown.
   */
  projects(now: Date, viewer: EngineViewer, group: string | null): Promise<EngineProjectList | null>
  /**
   * Reads the weekly allowances behind the accounts `viewer` sees as of `now`, one per subscription
   * and model pool, with their last seven days: the accounts {@link projects} shows for `group`.
   * `null` as there.
   */
  quota(now: Date, viewer: EngineViewer, group: string | null): Promise<QuotaPools | null>
  /**
   * Reads one page of the Runs page's list: the runs of the groups `viewer` sees that `request`
   * keeps, after its position, with the menus' counts and choices over those runs only
   * (docs/engine-projects.md, "Groups"). `format` writes the title line the search matches, and the
   * search matches the words of `language` besides the English ones.
   */
  runs(
    request: RunPageRequest,
    format: FormatSettings,
    language: Language,
    viewer: EngineViewer,
    group: string | null,
  ): Promise<RunListPage | null>
  /** Signs and verifies the Runs list's cursors. */
  runCursor: RunListCursor
  /**
   * Reads the Spend page as of `now`, its range sections over `range` (`null`: this month), cut to
   * the groups `viewer` sees (docs/spend-page.md, "Who sees what").
   */
  spend(
    now: Date,
    range: DateRange | null,
    viewer: EngineViewer,
    group: string | null,
  ): Promise<EngineSpend | null>
  /**
   * Reads one run's page as of `now`, its previous and next run among those `viewer` sees; `null`
   * when there is no such run, or `viewer` does not see its group (docs/engine-projects.md,
   * "Groups").
   */
  run(id: string, now: Date, viewer: EngineViewer): Promise<EngineRunPage | null>
  /** What adding a valid repository name would come to now. */
  checkProject(name: string): Promise<ProjectCheck>
  /**
   * Reads one page of stored daily digest calendar days for `viewer`'s scope (narrowed to `group`
   * when given); `null` when `group` is outside `viewer`'s scope.
   */
  days?(
    opts: { group: string | null; before: string | null },
    viewer: EngineViewer,
  ): Promise<DailyDigestList | null>
  /**
   * Reads one calendar day's structured digest page for `viewer`'s scope (narrowed to `group`
   * when given); `null` when `group` is outside `viewer`'s scope.
   */
  day?(date: string, group: string | null, viewer: EngineViewer): Promise<DailyDigestPage | null>
  /**
   * Reads one page of the stored digests, newest first, after the digest `before` (`null`: from
   * the newest); `null` when `before` names no digest. A `viewer` who does not see every group
   * gets no digests (docs/digest-pages.md, "Who may read them").
   */
  digests(before: string | null, viewer: EngineViewer): Promise<DigestList | null>
  /**
   * Reads one stored digest with its neighbours; `null` when there is no such digest, or `viewer`
   * does not see every group.
   */
  digest(id: string, viewer: EngineViewer): Promise<DigestPage | null>
  /**
   * Reads one page of the weekly messages, newest first, after the message `before` (`null`: from
   * the newest), as {@link digests} does (docs/weekly-message.md, "Who may read and answer").
   */
  weeklyList(before: string | null, viewer: EngineViewer): Promise<WeeklyMessageList | null>
  /** Reads one weekly message with its neighbours, as {@link digest} does. */
  weekly(id: string, viewer: EngineViewer): Promise<WeeklyMessagePage | null>
  now?: () => Date
}

/**
 * The old engine's state for the SPA's dashboard, mounted at `/api/engine`. Only a signed-in
 * operator with their second factor reaches it; below operator every path answers 404, as the
 * operator area does. Its reads take a project's name or a run's, chat's or digest's id in the path,
 * and the Spend page's range, the Runs page's filters, the digest list's `before` and the chats
 * list's run in their query; any other query string is ignored, except by the chats list, which refuses it. It
 * holds reads only, besides the chat images' upload and delete and the chat dictation: the engine's
 * writes are operations (`features/engine/operations.ts`).
 *
 * - `GET /overview` answers the {@link EngineOverview} of all projects the viewer's groups see.
 *   `?group=<uuid>` keeps that group's projects, plus those of no group for an administrator, and
 *   cuts its totals to them. A `group` that is no UUID is 400 without a read, and one the person is
 *   no member of (deleted or unknown too) is 404 `GROUP_NOT_FOUND`. Other keys are ignored.
 * - `GET /projects` answers the {@link EngineProjectList}: one row per project with a page, with its
 *   runs going now, lead limit, queued items, "Needs you" rows, 7-day spend and whether it is live,
 *   the engine's own pause and lead ceiling, which the Limits page sets, and who changed each
 *   of those settings last (`changes`). `?group=<uuid>` keeps the rows and accounts of that
 *   group, plus those of no group for an administrator; the `groups` choices stay every group the
 *   person sees. A `group` that is no UUID is 400 without a read, and one the person is no member
 *   of (deleted or unknown too) is 404 `GROUP_NOT_FOUND`. Other keys are ignored. Its read is a
 *   fixed number of queries whatever the number of projects, and a row with a 100-character name
 *   and its group is about 272 bytes of JSON.
 * - `GET /projects/:name` answers one project's {@link EngineOverview}. A name that is not a
 *   {@link ProjectName} answers 404 and reads nothing; a valid name that no project with a page has
 *   answers 404 too, as the old dashboard's missing project page did. The name reaches SQL only as
 *   a value compared in code, never as SQL text.
 * - `GET /quota` answers the {@link QuotaPools}: one weekly allowance per subscription and model
 *   pool behind the accounts `/projects` shows for the same `?group=`, with the same 400 and 404,
 *   compared with the week as the dispatcher does, and its last seven days of readings. It names no
 *   account outside the viewer's groups, not even one that shares the allowance. Apart from
 *   `/projects` because the history can be far larger than the rest of the page. It asks no
 *   provider.
 * - Both `/runs` and `/spend` accept `group` as above, with the same 400 and 404 responses.
 *   Selecting one group excludes unassigned work even for administrators.
 * - `GET /runs?q=&status=&project=&kind=&since=&tz=&locale=&hour=&cursor=&limit=` answers the
 *   {@link EngineRunList}: one page of the runs of the viewer's groups the search and filters keep (running ones first,
 *   then the newest), how many there are in all, and each menu's counts and choices
 *   (docs/runs-page.md). `limit` defaults to 50 and is cut to 500; `next` is the cursor of the next
 *   page, signed and bound to the user, `null` on the last one. A query that is no
 *   {@link RunListQuery} (a search over {@link RUN_SEARCH_MAX} characters, a `since` that is no
 *   ISO time, an unknown time zone, a malformed region format, a clock other than `h12` or `h23`,
 *   a `limit` that is no whole number from 1) answers 400 with the message `RUNS_QUERY_INVALID`, and a cursor it refuses
 *   with `RUNS_CURSOR_INVALID`, both without a read. The read holds every run's slim row in
 *   memory (about 300 bytes each) and answers one page: about 16 KB at 50 rows.
 * - `GET /spend?from=YYYY-MM-DD&to=YYYY-MM-DD` answers the {@link EngineSpend}: today, the sum of
 *   the group limits and the key figures as of now, and the range sections over those inclusive engine days, or
 *   over the current month without either. A query that is no {@link SpendQuery} (one end only, a
 *   day the calendar lacks, `from` after `to`, more than {@link SPEND_RANGE_DAYS_MAX} days) is 400
 *   `SPEND_RANGE_INVALID` without a read. Other keys are ignored.
 * - `GET /runs/:id` answers the {@link EngineRunPage}. An id that is no UUID answers 404 without a
 *   read, and so does a run the mirror does not hold or the viewer's groups do not see.
 * - `GET /chats?run=<uuid>` returns the {@link EngineChatList} with up to 50 visible chats and
 *   a flag indicating whether more match the optional run filter. An invalid query returns 400
 *   `CHATS_QUERY_INVALID` without a read.
 * - `GET /chats/:id` answers the {@link EngineChat}: its run, its turns and their answers. An id
 *   that is no UUID answers 404 `CHAT_NOT_FOUND` without a read, and so does a chat that does not
 *   exist.
 * - `POST /chat-images` requires a live administrator role (403 `ENGINE_ADMIN_ONLY` for operators
 *   and supervisors). It keeps the raw image body (`image/png`, `image/jpeg` or `image/webp`, up to
 *   10 MiB, 40 million pixels) as an upright WebP with no metadata and answers 201
 *   `{ id, width, height }`; `GET /chat-images/:id` answers its bytes and `DELETE` removes it while
 *   no question has attached it, both to the uploader only. Refusals are 415, 413, 422 and 429
 *   with a `CHAT_IMAGE_*` reason, a failed conversion 503, and any other person's, unknown or
 *   non-UUID id the same 404 `CHAT_IMAGE_NOT_FOUND` (docs/engine-runs.md, "Chat questions").
 * - `POST /chat-dictation` requires a live administrator role too. It takes a raw audio clip and
 *   answers `{ text, raw }`, the cleaned and the raw transcript; it makes no chat turn and keeps no
 *   audio (docs/engine-runs.md, "Dictation").
 * - `GET /projects/:name/check` answers `{ name, state }`, the {@link ProjectCheck} of a
 *   {@link RepositoryName}, for the "Add project" page's check as you type; any other name is 400
 *   `PROJECT_NAME_INVALID` without a read. Only an administrator, their role read live as for
 *   `/pushes`, gets it, since only they may add; an operator or supervisor gets 403
 *   `ENGINE_ADMIN_ONLY` without a read. A name registered in any group answers `exists`, as the
 *   add answers `PROJECT_EXISTS` for it: neither names its group.
 * - `GET /pushes` answers the {@link EnginePushStatus} (docs/engine-pushes.md, "Push state and test
 *   pushes"): whether pushes are on as the dispatcher last recorded it, with the server's host and
 *   the topic, never the token, and the latest test push request with its outcome. Only an
 *   administrator, their role read live as `engine.pause.set` reads it, gets it; an operator or
 *   supervisor gets 403 `ENGINE_ADMIN_ONLY` without a read, since the topic is all anyone needs to
 *   subscribe to it on a public ntfy server.
 * - `GET /digests?before=<id>` answers a {@link DigestList}: 30 stored daily digests, newest first,
 *   each without its text or facts, and `next`, the id to pass as `before` for the next page
 *   (`null` on the last). A `before` that is no UUID answers 400 `DIGESTS_QUERY_INVALID` without a
 *   read, and so does one that names no digest after one indexed lookup. A page is about 3 KB.
 *   A viewer who does not see every live group and the projects of no group gets an empty list
 *   (400 for a `before`): a digest's text holds every group's work.
 * - `GET /digests/:id` answers the {@link DigestPage}: the digest's whole text and the ids and times
 *   of its older and newer neighbours. An id that is no UUID answers 404 `DIGEST_NOT_FOUND` without a
 *   read, and so does a digest that does not exist or that the viewer may not read. The text is
 *   agent text that never went through the push's secret scan: these two paths are the only ones
 *   that answer it.
 * - `GET /weekly?before=<id>` answers a {@link WeeklyMessageList}: 30 stored weekly messages, newest
 *   first, each with its counts only, and `next`, as `/digests` pages and for the same viewers. A
 *   `before` that is no UUID or names no message is 400 `WEEKLY_QUERY_INVALID`.
 * - `GET /weekly/:id` answers the {@link WeeklyMessagePage}: what shipped, the ideas with their
 *   answers, and the neighbours. An id that is no UUID answers 404 `WEEKLY_NOT_FOUND` without a
 *   read, and so does a message that does not exist or that the viewer may not read.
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
    .use(dependencies.mutationGuards.signedIn)
    .use(dependencies.limit)
    .get(`/overview`, async (c) => {
      const query = ProjectsQuery(c.req.query())
      if (query instanceof type.errors) {
        return errorResponse(c, `bad_request`, { message: PROJECTS_QUERY_INVALID })
      }
      const overview = await dependencies.overview(now(), viewerOf(c), query.group ?? null)
      return overview
        ? c.json(overview)
        : errorResponse(c, `not_found`, { message: GROUP_NOT_FOUND, reason: `GROUP_NOT_FOUND` })
    })
    .get(`/projects`, async (c) => {
      const query = ProjectsQuery(c.req.query())
      if (query instanceof type.errors) {
        return errorResponse(c, `bad_request`, { message: PROJECTS_QUERY_INVALID })
      }
      const list = await dependencies.projects(now(), viewerOf(c), query.group ?? null)
      return list
        ? c.json(list)
        : errorResponse(c, `not_found`, { message: GROUP_NOT_FOUND, reason: `GROUP_NOT_FOUND` })
    })
    .get(`/quota`, async (c) => {
      const query = ProjectsQuery(c.req.query())
      if (query instanceof type.errors) {
        return errorResponse(c, `bad_request`, { message: PROJECTS_QUERY_INVALID })
      }
      const quota = await dependencies.quota(now(), viewerOf(c), query.group ?? null)
      return quota
        ? c.json(quota)
        : errorResponse(c, `not_found`, { message: GROUP_NOT_FOUND, reason: `GROUP_NOT_FOUND` })
    })
    .get(`/projects/:name`, async (c) => {
      const name = ProjectName(c.req.param(`name`))
      const page = typeof name === `string`
        ? await dependencies.project(now(), name, viewerOf(c))
        : null
      return page ? c.json(page) : projectNotFound(c)
    })
    .get(`/runs`, async (c) => {
      const params = c.req.query()
      const scope = ProjectsQuery(params)
      if (scope instanceof type.errors) {
        return errorResponse(c, `bad_request`, { message: PROJECTS_QUERY_INVALID })
      }
      const query = RunListQuery(params)
      if (query instanceof type.errors) {
        return errorResponse(c, `bad_request`, {
          message: RUNS_QUERY_INVALID,
        })
      }
      const userId = c.get(`auth`)!.user.id
      const after = query.cursor === undefined
        ? null
        : await dependencies.runCursor.decode(query.cursor, userId)
      if (after === null && query.cursor !== undefined) {
        return errorResponse(c, `bad_request`, {
          message: RUNS_CURSOR_INVALID,
        })
      }
      const result = await dependencies.runs(
        { ...runPageRequest(query), after },
        { timeZone: query.tz, locale: query.locale, hourCycle: query.hour },
        query.lang ?? `en`,
        viewerOf(c),
        scope.group ?? null,
      )
      if (!result) {
        return errorResponse(c, `not_found`, {
          message: GROUP_NOT_FOUND,
          reason: `GROUP_NOT_FOUND`,
        })
      }
      const { nextKey, ...page } = result
      const next = nextKey === null ? null : await dependencies.runCursor.encode(userId, nextKey)
      return c.json({ ...page, next } satisfies EngineRunList)
    })
    .get(`/spend`, async (c) => {
      const params = c.req.query()
      const scope = ProjectsQuery(params)
      if (scope instanceof type.errors) {
        return errorResponse(c, `bad_request`, { message: PROJECTS_QUERY_INVALID })
      }
      const query = SpendQuery(params)
      if (query instanceof type.errors) {
        return errorResponse(c, `bad_request`, {
          message: SPEND_RANGE_INVALID,
          reason: `SPEND_RANGE_INVALID`,
        })
      }
      const spend = await dependencies.spend(
        now(),
        spendRange(query),
        viewerOf(c),
        scope.group ?? null,
      )
      return spend
        ? c.json(spend)
        : errorResponse(c, `not_found`, { message: GROUP_NOT_FOUND, reason: `GROUP_NOT_FOUND` })
    })
    .get(`/runs/:id`, async (c) => {
      const id = runId(c.req.param(`id`))
      const run = id === null ? null : await dependencies.run(id, now(), viewerOf(c))
      return run ? c.json(run) : errorResponse(c, `not_found`, { message: RUN_NOT_FOUND })
    })
    .get(`/days`, async (c) => {
      const query = DailyDigestListQuery(c.req.query())
      if (query instanceof type.errors) {
        return errorResponse(c, `bad_request`, { message: DAYS_QUERY_INVALID })
      }
      if (!dependencies.days) {
        return errorResponse(c, `not_found`, { message: DIGEST_NOT_FOUND })
      }
      const list = await dependencies.days(
        { group: query.group ?? null, before: query.before ?? null },
        viewerOf(c),
      )
      return list
        ? c.json(list)
        : errorResponse(c, `not_found`, { message: GROUP_NOT_FOUND, reason: `GROUP_NOT_FOUND` })
    })
    .get(`/days/:date`, async (c) => {
      const date = DailyDigestDateParam(c.req.param(`date`))
      const query = DailyDigestPageQuery(c.req.query())
      if (date instanceof type.errors || query instanceof type.errors) {
        return errorResponse(c, `bad_request`, { message: DAYS_QUERY_INVALID })
      }
      if (!dependencies.day) {
        return errorResponse(c, `not_found`, { message: DIGEST_NOT_FOUND })
      }
      const page = await dependencies.day(date, query.group ?? null, viewerOf(c))
      return page
        ? c.json(page)
        : errorResponse(c, `not_found`, { message: GROUP_NOT_FOUND, reason: `GROUP_NOT_FOUND` })
    })
    .get(`/digests`, async (c) => {
      const query = DigestListQuery(c.req.query())
      const list = query instanceof type.errors
        ? null
        : await dependencies.digests(query.before ?? null, viewerOf(c))
      return list
        ? c.json(list)
        : errorResponse(c, `bad_request`, { message: DIGESTS_QUERY_INVALID })
    })
    .get(`/digests/:id`, async (c) => {
      const id = runId(c.req.param(`id`))
      const digest = id === null ? null : await dependencies.digest(id, viewerOf(c))
      return digest ? c.json(digest) : errorResponse(c, `not_found`, { message: DIGEST_NOT_FOUND })
    })
    .get(`/weekly`, async (c) => {
      const query = WeeklyListQuery(c.req.query())
      const list = query instanceof type.errors
        ? null
        : await dependencies.weeklyList(query.before ?? null, viewerOf(c))
      return list
        ? c.json(list)
        : errorResponse(c, `bad_request`, { message: WEEKLY_QUERY_INVALID })
    })
    .get(`/weekly/:id`, async (c) => {
      const id = runId(c.req.param(`id`))
      const page = id === null ? null : await dependencies.weekly(id, viewerOf(c))
      return page ? c.json(page) : errorResponse(c, `not_found`, { message: WEEKLY_NOT_FOUND })
    })
    .get(`/chats`, async (c) => {
      const query = ChatsQuery(c.req.query())
      if (query instanceof type.errors) {
        return errorResponse(c, `bad_request`, { message: CHATS_QUERY_INVALID })
      }
      return c.json(await dependencies.chats(now(), query.run ?? null, viewerOf(c)))
    })
    .get(`/chats/:id`, async (c) => {
      const id = runId(c.req.param(`id`))
      const chat = id === null ? null : await dependencies.chat(id, now(), viewerOf(c))
      return chat
        ? c.json(chat)
        : errorResponse(c, `not_found`, { message: CHAT_NOT_FOUND, reason: `CHAT_NOT_FOUND` })
    })
    .post(`/chat-images`, async (c) => {
      const userId = c.get(`auth`)!.user.id
      if (!canSteerEngine(await dependencies.roleOf(userId))) return chatAdminOnly(c)
      const type = (c.req.header(`content-type`) ?? ``).split(`;`)[0].trim().toLowerCase()
      if (!CHAT_IMAGE_TYPES.includes(type)) return chatImageError(c, `CHAT_IMAGE_TYPE`)
      if ((readContentLength(c.req.raw.headers) ?? 0) > CHAT_IMAGE_MAX_BYTES) {
        return chatImageError(c, `CHAT_IMAGE_TOO_LARGE`)
      }
      let bytes: Uint8Array
      try {
        bytes = await readBoundedBody(c.req.raw, { maxBytes: CHAT_IMAGE_MAX_BYTES })
      } catch (error) {
        if (error instanceof PayloadTooLargeError) return chatImageError(c, `CHAT_IMAGE_TOO_LARGE`)
        return errorResponse(c, `bad_request`, {
          message: `The image did not arrive whole. Try again.`,
        })
      }
      if (bytes.length === 0 || !matchesContentType(bytes.subarray(0, SNIFF_BYTES), type)) {
        return chatImageError(c, `CHAT_IMAGE_CONTENT`)
      }
      if (await dependencies.chatImagesFull(userId, now())) {
        return chatImageError(c, `CHAT_IMAGE_PENDING`)
      }
      let image: ChatImage | ChatImageRefusal
      try {
        image = await dependencies.stripChatImage(bytes)
      } catch {
        return errorResponse(c, `internal`, {
          message: `The image could not be processed right now. Try again.`,
          status: 503,
        })
      }
      if (typeof image === `string`) return chatImageError(c, image)
      const id = await dependencies.keepChatImage(userId, image, now())
      if (id === null) return chatImageError(c, `CHAT_IMAGE_PENDING`)
      return c.json({ id, width: image.width, height: image.height }, 201)
    })
    .post(`/chat-dictation`, async (c) => {
      const userId = c.get(`auth`)!.user.id
      if (!canSteerEngine(await dependencies.roleOf(userId))) return chatAdminOnly(c)
      const dictate = dependencies.dictate
      if (!dictate) return chatDictationError(c, `CHAT_DICTATION_OFF`)
      const header = c.req.header(`content-type`) ?? ``
      if (!CHAT_DICTATION_TYPES.includes(header.split(`;`)[0].trim().toLowerCase())) {
        return chatDictationError(c, `CHAT_DICTATION_TYPE`)
      }
      if ((readContentLength(c.req.raw.headers) ?? 0) > CHAT_DICTATION_MAX_BYTES) {
        return chatDictationError(c, `CHAT_DICTATION_TOO_LARGE`)
      }
      let bytes: Uint8Array
      try {
        bytes = await readBoundedBody(c.req.raw, { maxBytes: CHAT_DICTATION_MAX_BYTES })
      } catch (error) {
        if (error instanceof PayloadTooLargeError) {
          return chatDictationError(c, `CHAT_DICTATION_TOO_LARGE`)
        }
        return errorResponse(c, `bad_request`, {
          message: `The recording did not arrive whole. Try again.`,
        })
      }
      if (bytes.length === 0) return chatDictationError(c, `CHAT_DICTATION_EMPTY`)
      const outcome = await dictate(
        userId,
        new Blob([bytes as Uint8Array<ArrayBuffer>], { type: header }),
      )
      return outcome.success ? c.json(outcome.output) : chatDictationError(c, outcome.reason)
    })
    .get(`/chat-images/:id`, async (c) => {
      const id = runId(c.req.param(`id`))
      const image = id === null ? null : await dependencies.chatImage(id, c.get(`auth`)!.user.id)
      if (!image) return chatImageError(c, `CHAT_IMAGE_NOT_FOUND`)
      return new Response(image.bytes as Uint8Array<ArrayBuffer>, {
        headers: {
          "content-type": image.contentType,
          "x-content-type-options": `nosniff`,
          "content-security-policy": `sandbox; default-src 'none'`,
          "cache-control": `private, no-store`,
        },
      })
    })
    .delete(`/chat-images/:id`, async (c) => {
      const id = runId(c.req.param(`id`))
      const deleted = id !== null && await dependencies.deleteChatImage(id, c.get(`auth`)!.user.id)
      return deleted ? c.body(null, 204) : chatImageError(c, `CHAT_IMAGE_NOT_FOUND`)
    })
    .get(`/projects/:name/check`, async (c) => {
      if (!canSteerEngine(await dependencies.roleOf(c.get(`auth`)!.user.id))) {
        return errorResponse(c, `forbidden`, {
          message: CHECK_ADMIN_ONLY,
          reason: `ENGINE_ADMIN_ONLY`,
        })
      }
      const name = RepositoryName(c.req.param(`name`))
      if (typeof name !== `string`) return invalidName(c)
      return c.json({ name, state: await dependencies.checkProject(name) })
    })
    .get(`/pushes`, async (c) => {
      if (!canSteerEngine(await dependencies.roleOf(c.get(`auth`)!.user.id))) {
        return errorResponse(c, `forbidden`, {
          message: PUSHES_ADMIN_ONLY,
          reason: `ENGINE_ADMIN_ONLY`,
        })
      }
      return c.json(await dependencies.pushes())
    })
}

const projectNotFound = (c: Context) =>
  errorResponse(c, `not_found`, { message: PROJECT_NOT_FOUND })

/** The protocol code and HTTP status of each chat image refusal. */
const CHAT_IMAGE_ANSWERS: Record<
  ChatImageErrorCode,
  [`bad_request` | `rate_limited` | `not_found`, 404 | 413 | 415 | 422 | 429]
> = {
  CHAT_IMAGE_TYPE: [`bad_request`, 415],
  CHAT_IMAGE_TOO_LARGE: [`bad_request`, 413],
  CHAT_IMAGE_CONTENT: [`bad_request`, 422],
  CHAT_IMAGE_UNREADABLE: [`bad_request`, 422],
  CHAT_IMAGE_PIXELS: [`bad_request`, 422],
  CHAT_IMAGE_PENDING: [`rate_limited`, 429],
  CHAT_IMAGE_NOT_FOUND: [`not_found`, 404],
}

/** The refusal of a chat image or dictation below administrator: only they may ask a question. */
const chatAdminOnly = (c: Context) =>
  errorResponse(c, `forbidden`, {
    message: ENGINE_ERROR_MESSAGES.ENGINE_ADMIN_ONLY,
    reason: `ENGINE_ADMIN_ONLY`,
  })

const chatImageError = (c: Context, reason: ChatImageErrorCode) => {
  const [code, status] = CHAT_IMAGE_ANSWERS[reason]
  return errorResponse(c, code, { message: CHAT_IMAGE_MESSAGES[reason], reason, status })
}

/** The protocol code and HTTP status of each chat dictation refusal. */
const CHAT_DICTATION_ANSWERS: Record<
  ChatDictationErrorCode,
  [`bad_request` | `rate_limited` | `internal`, 400 | 413 | 415 | 429 | 502 | 503]
> = {
  CHAT_DICTATION_OFF: [`internal`, 503],
  CHAT_DICTATION_TYPE: [`bad_request`, 415],
  CHAT_DICTATION_TOO_LARGE: [`bad_request`, 413],
  CHAT_DICTATION_EMPTY: [`bad_request`, 400],
  CHAT_DICTATION_BUDGET: [`rate_limited`, 429],
  CHAT_DICTATION_FAILED: [`internal`, 502],
}

const chatDictationError = (c: Context, reason: ChatDictationErrorCode) => {
  const [code, status] = CHAT_DICTATION_ANSWERS[reason]
  return errorResponse(c, code, { message: CHAT_DICTATION_MESSAGES[reason], reason, status })
}

const invalidName = (c: Context) =>
  errorResponse(c, `bad_request`, { message: PROJECT_NAME_INVALID, reason: `PROJECT_NAME_INVALID` })

/** The signed-in person of `c`, as the reads scope by them. */
function viewerOf(c: Context<APIContext>): EngineViewer {
  const { user } = c.get(`auth`)!
  return { id: user.id, role: user.role }
}
