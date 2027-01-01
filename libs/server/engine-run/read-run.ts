/**
 * One run's page, read from the mirrored `engine_*` tables and `v_sessions`, or for a run of the
 * new engine from `runs`, `run_events` and `lessons` (docs/engine-run-page.md).
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import {
  type EngineRunPage,
  failedJob,
  type RunEvent,
  type RunLesson,
  type RunLink,
  type RunMessage,
  type RunMode,
  TIMELINE_KINDS,
} from "@domain/engine"
import { codeProject, ownerRepo } from "@server/engine-settings/install.ts"
import { type GroupScope, readProjectGroups } from "@server/engine-settings/groups.ts"
import { isoTime } from "@server/engine-overview/days.ts"
import { allRuns, readRunStats, signInAccount } from "@server/engine-overview/runs.ts"
import { type ProjectAliases, readProjectAliases } from "@server/engine-overview/project-aliases.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { readWaiting } from "@server/engine-overview/waiting.ts"
import { readRelations } from "@server/engine-queue/+lib.ts"
import { parseJson, StoredPush } from "@server/engine-runs/push-request.ts"
import { DEADLINE_STOP, RunEventKind, RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { readRunTextScope, type RunTextOwner } from "@server/engine-runs/run-text.ts"
import { readRunStop } from "@server/engine-runs/stop-request.ts"
import { MAX_TEXT, parseReport } from "./report.ts"
import { scopedRun } from "./scoped-run.ts"

/** The timeline keeps at most the newest this many events, and {@link MAX_EVENTS_TEXT} of text. */
export const MAX_EVENTS = 500

/** The events' details are at most this long together. */
export const MAX_EVENTS_TEXT = 200_000

/**
 * The leading `events` whose details are together at most {@link MAX_EVENTS_TEXT} long: the first
 * that does not fit and all after it are dropped. The first is always kept.
 */
export function leadingEvents<T extends { detail: string }>(events: readonly T[]): T[] {
  let total = 0
  const over = events.findIndex((event, i) =>
    (total += event.detail.length) > MAX_EVENTS_TEXT && i > 0
  )
  return over === -1 ? [...events] : events.slice(0, over)
}

/** The page's timeline: the newest of `events` (oldest first) that {@link leadingEvents} keeps. */
const newestEvents = (events: RunEvent[]) => leadingEvents(events.toReversed()).reverse()

/** At most this many lessons and this many relations are read. */
export const MAX_LESSONS = 100
export const MAX_LINKS = 100

/** The run's row as the query reads it, every snake_case column under a camelCase alias. */
export interface RunPageRow {
  id: string
  name: string
  mode: RunMode
  model: string | null
  cwd: string
  parent: string | null
  issue: string | null
  startedAt: Date
  endedAt: Date | null
  status: string
  activity: string | null
  costMicros: string | number | null
  turns: number | null
  resultJson: string | null
  title: string | null
  parentIssue: string | null
  parentStartedAt: Date | null
  parentMode: number | null
}

/** Review rounds and CI wait of a run, from its transcript; absent while it has none. */
export interface RunPageStats {
  reviewRounds: number | string | null
  ciWaitSec: number | string | null
}

/** What the page's lists read beside the row. */
export interface RunPageLists {
  events: RunEvent[]
  lessons: RunLesson[]
  links: RunLink[]
}

const numberOrNull = (value: number | string | null | undefined) =>
  value === null || value === undefined ? null : Number(value)

/** A run's row, its transcript numbers and its lists as the run page shows them. */
export function toRunPage(
  row: RunPageRow,
  stats: RunPageStats | undefined,
  lists: RunPageLists,
  now: Date,
): EngineRunPage {
  const startedAt = row.startedAt.toISOString()
  const project = codeProject(row.issue, row.cwd)
  return {
    now: now.toISOString(),
    id: row.id,
    name: row.name,
    mode: row.mode,
    model: row.model,
    issue: row.issue,
    title: row.title,
    project,
    repo: ownerRepo(project),
    status: row.status,
    activity: row.activity,
    startedAt,
    endedAt: isoTime(row.endedAt),
    costMicros: row.costMicros === null ? null : Number(row.costMicros),
    turns: row.turns,
    report: parseReport(row.resultJson),
    parent: row.parent === null ? null : {
      id: row.parent,
      issue: row.parentIssue,
      startedAt: isoTime(row.parentStartedAt) ?? startedAt,
      mode: row.parentMode,
    },
    reviewRounds: numberOrNull(stats?.reviewRounds),
    ciWaitSec: numberOrNull(stats?.ciWaitSec),
    ...lists,
    // Failed jobs' end details can include raw provider text. Their status already says how they ended.
    events: failedJob(row) ? lists.events.filter((event) => event.kind !== `end`) : lists.events,
    stop: null,
    stoppable: false,
    needsYou: [],
    previousId: null,
    nextId: null,
    messages: [],
  }
}

/**
 * The run `id` as of `now`: the mirror's run, else the new engine's ({@link readNewRun}), else
 * `null`, with its "Needs you" rows and its neighbours ({@link readAround}). `null` too when
 * person `viewerId`, who sees `scope`, may not read the run's text ({@link readRunTextScope});
 * `scope` `null` is the host, who sees every run, whole. For any other reader the page is cut to
 * what `scope` sees ({@link scopedRun}): it names no issue of a group outside it. Every part, that
 * check included, is read in one read-only snapshot, so the facts, the timeline and the asks agree
 * while a mirror pass commits; a failed read fails the whole page. `id` must be a UUID: the route
 * checks it before it calls this.
 * Texts the run wrote are cut to {@link MAX_TEXT} characters in the query.
 */
export async function readEngineRun(
  sql: postgres.Sql,
  id: string,
  now: Date,
  scope: GroupScope | null,
  viewerId?: number,
): Promise<EngineRunPage | null> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const aliases = await readProjectAliases(db)
    const sees = scope && await readRunTextScope(db, scope, viewerId, aliases.ownerOf)
    if (sees !== null) {
      const [run] = await db<RunTextOwner[]>`
        SELECT r.id, r.name, r.issue, r.cwd, r.account FROM ${allRuns(db)} WHERE r.id = ${id}`
      if (!run || !sees(run)) return null
    }
    const page = await readMirrorRun(db, id, now) ?? await readNewRun(db, id, now, scope)
    if (page === null) return null
    const full = { ...page, ...await readAround(db, page, sees, aliases) }
    if (scope === null) return full
    return scopedRun(
      full,
      scope,
      await readProjectGroups(db),
      aliases.knownNames(await readProjectNames(db, aliases)),
      aliases.ownerOf,
    )
  })
}

/** How many runs a further read takes once the nearest run is one the reader may not open. */
const NEIGHBOUR_BATCH = 200

/**
 * The id of the nearest run on `side` of run `from` that `sees` keeps (any run for `null`), or
 * `null` when there is none. Reads the two run tables and not `allRuns`, whose joins and casts keep
 * Postgres from using the index on `runs.started_at`.
 */
async function nearestRun(
  sql: postgres.Sql,
  from: { id: string; startedAt: string },
  side: `previous` | `next`,
  sees: ((run: RunTextOwner) => boolean) | null,
): Promise<string | null> {
  const [beyond, direction] = side === `previous` ? [sql`<`, sql`DESC`] : [sql`>`, sql`ASC`]
  let after = from
  for (let limit = 1;; limit = NEIGHBOUR_BATCH) {
    const runs = await sql<(RunTextOwner & { startedAt: string })[]>`
      SELECT r.id, r.name, r.issue, r.cwd, r.account, r.started_at::text AS "startedAt" FROM (
        SELECT id, name, issue, cwd, NULL::text AS account, started_at FROM engine_runs
        UNION ALL
        SELECT id, name, issue, cwd, account, started_at FROM runs) AS r
      WHERE (r.started_at, r.id) ${beyond} (${after.startedAt}::timestamptz, ${after.id}::uuid)
      ORDER BY r.started_at ${direction}, r.id ${direction} LIMIT ${limit}`
    const found = sees === null ? runs[0] : runs.find(sees)
    if (found) return found.id
    if (runs.length < limit) return null
    after = runs[runs.length - 1]
  }
}

/**
 * What the page shows around run `page`: its rows of Now's "Needs you", the very rows Now lists
 * (so an answer the page offers is one the API takes), and the runs that started just before and
 * just after it among both engines' runs `sees` keeps (every run for `null`), in the Runs page's
 * order (`started_at`, then `id`). A run's group is worked out in code, so each side is read from
 * the nearest run outwards until `sees` keeps one ({@link nearestRun}).
 */
export async function readAround(
  sql: postgres.Sql,
  page: Pick<EngineRunPage, `id` | `startedAt`>,
  sees: ((run: RunTextOwner) => boolean) | null,
  aliases?: ProjectAliases,
): Promise<Pick<EngineRunPage, `needsYou` | `previousId` | `nextId`>> {
  const { rows } = await readWaiting(sql, null, undefined, aliases)
  const previousId = await nearestRun(sql, page, `previous`, sees)
  const nextId = await nearestRun(sql, page, `next`, sees)
  return { needsYou: rows.filter((row) => row.runId === page.id), previousId, nextId }
}

/** The mirror's run `id` as of `now`, or `null`; `sql` is the caller's read-only transaction. */
async function readMirrorRun(
  db: postgres.Sql,
  id: string,
  now: Date,
): Promise<EngineRunPage | null> {
  const [row] = await db<RunPageRow[]>`
      SELECT r.id, left(r.name, ${MAX_TEXT}) AS name, r.mode, left(r.model, ${MAX_TEXT}) AS model,
        left(r.cwd, ${MAX_TEXT}) AS cwd, r.parent, r.issue,
        r.started_at AS "startedAt", r.ended_at AS "endedAt", r.status,
        left(r.activity, ${MAX_TEXT}) AS activity, r.cost_micros AS "costMicros", r.turns,
        r.result::text AS "resultJson", left(q.title, ${MAX_TEXT}) AS title,
        p.issue AS "parentIssue", p.started_at AS "parentStartedAt", p.mode AS "parentMode"
      FROM engine_runs r LEFT JOIN engine_queue q ON q.issue = r.issue
        LEFT JOIN engine_runs p ON p.id = r.parent
      WHERE r.id = ${id}`
  if (!row) return null
  const stats = (await readRunStats(db, [id])).get(id)
  const events = await db<{ at: Date; kind: string; detail: string }[]>`
      SELECT at, kind, detail FROM (
        SELECT at, kind, left(detail, ${MAX_TEXT}) AS detail, source_rowid FROM engine_events
        WHERE run_id = ${id} AND kind = ANY(${[...TIMELINE_KINDS]}::text[])
        ORDER BY at DESC, source_rowid DESC LIMIT ${MAX_EVENTS}
      ) newest ORDER BY at, source_rowid`
  return toRunPage(row, stats, {
    events: newestEvents(
      events.map((e) => ({ at: e.at.toISOString(), kind: e.kind, detail: e.detail })),
    ),
    lessons: await readLessons(db, `engine_lessons`, id),
    links: await readLinks(db, row.issue),
  }, now)
}

/**
 * The lessons of run `id` from `table`, the mirror's or the new engine's, open and closed: the
 * oldest {@link MAX_LESSONS}, each text cut to {@link MAX_TEXT} characters in the query.
 */
async function readLessons(
  sql: postgres.Sql,
  table: `engine_lessons` | `lessons`,
  id: string,
): Promise<RunLesson[]> {
  const rows = await sql<{ at: Date; kind: string; detail: string; minutes: number | null }[]>`
    SELECT at, left(kind, ${MAX_TEXT}) AS kind, left(detail, ${MAX_TEXT}) AS detail, minutes
    FROM ${sql(table)} WHERE run_id = ${id} ORDER BY at, id LIMIT ${MAX_LESSONS}`
  return rows.map((row) => ({
    at: row.at.toISOString(),
    kind: row.kind,
    detail: row.detail,
    minutes: row.minutes,
  }))
}

/**
 * The relations recorded from `issue`, at most {@link MAX_LINKS}: both engines' tables through
 * {@link readRelations}, so a relation only the new engine recorded shows too. They are ordered by
 * kind, then issue, by code unit: `issue` in another letter case must not move a relation.
 */
async function readLinks(sql: postgres.Sql, issue: string | null): Promise<RunLink[]> {
  if (issue === null) return []
  const byCodeUnit = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
  const links = (await readRelations(sql, [issue]))
    .map((relation) => ({ kind: relation.kind, issue: relation.to, open: relation.open }))
  links.sort((a, b) => byCodeUnit(a.kind, b.kind) || byCodeUnit(a.issue, b.issue))
  return links.slice(0, MAX_LINKS)
}

/** The new engine's event kinds the timeline shows, under the old engine's names. */
export const TIMELINE: Partial<Record<RunEventKind, string>> = {
  [RunEventKind.StopRequest]: `stop-request`,
  [RunEventKind.StopNowRequest]: `stop-request`,
  // The old engine recorded its deadline wrap-up as a stop request too.
  [RunEventKind.DeadlineWrap]: `stop-request`,
  [RunEventKind.Stop]: `stop`,
  [RunEventKind.End]: `end`,
  [RunEventKind.OverAlert]: `over100`,
  [RunEventKind.HandoffNudge]: `handoff-nudge`,
  [RunEventKind.Note]: `note`,
  [RunEventKind.PushRequest]: `push-request`,
  [RunEventKind.PushSent]: `push-sent`,
}

/**
 * The timeline's line for a new-engine event's stored `detail`: a push request's title and body,
 * and a push result's outcome without the request's id in front. A push request that is no
 * `StoredPush`, such as one the query cut at `MAX_TEXT`, shows its stored text as it is.
 */
export function timelineDetail(kind: RunEventKind, detail: string): string {
  if (kind === RunEventKind.PushRequest) {
    const push = StoredPush(parseJson(detail))
    return push instanceof type.errors ? detail : `${push.title}\n${push.body}`
  }
  if (kind === RunEventKind.PushSent) return detail.slice(detail.indexOf(` `) + 1)
  return detail
}

/**
 * The run `id` of the new engine as of `now`, or `null` when `runs` has no such run. `sql` is the
 * caller's read-only transaction, so the facts and the timeline agree.
 */
export async function readNewRun(
  sql: postgres.Sql,
  id: string,
  now: Date,
  scope: GroupScope | null,
): Promise<EngineRunPage | null> {
  const [row] = await sql<
    (Omit<RunPageRow, `status`> & { status: RunStatus; signInAccount: string | null })[]
  >`
    SELECT r.id, left(r.name, ${MAX_TEXT}) AS name, r.mode, left(r.model, ${MAX_TEXT}) AS model,
      left(r.cwd, ${MAX_TEXT}) AS cwd, NULL::uuid AS parent,
      r.issue, r.started_at AS "startedAt", r.ended_at AS "endedAt", r.status,
      left(r.activity, ${MAX_TEXT}) AS activity, r.cost_micros AS "costMicros", r.turns,
      r.result::text AS "resultJson", left(q.title, ${MAX_TEXT}) AS title,
      NULL::text AS "parentIssue", NULL::timestamptz AS "parentStartedAt",
      NULL::int2 AS "parentMode", ${signInAccount(sql, scope)}
    FROM runs r LEFT JOIN queue_items q ON q.issue = r.issue WHERE r.id = ${id}`
  if (!row) return null
  const kinds = Object.keys(TIMELINE).map(Number)
  // A stop at the deadline is left out: nobody asked for it, and the end names the time limit.
  const events = await sql<{ at: Date; kind: RunEventKind; detail: string }[]>`
    SELECT at, kind, detail FROM (
      SELECT id, at, kind, left(detail, ${MAX_TEXT}) AS detail FROM run_events
      WHERE run_id = ${id} AND kind = ANY(${kinds}::int2[])
        AND NOT (kind = ${RunEventKind.Stop} AND starts_with(detail, ${DEADLINE_STOP}))
      ORDER BY id DESC LIMIT ${MAX_EVENTS}
    ) newest ORDER BY id`
  const page = toRunPage({ ...row, status: STATUS_NAMES[row.status] }, undefined, {
    events: newestEvents(events.map((e) => ({
      at: e.at.toISOString(),
      kind: TIMELINE[e.kind]!,
      detail: timelineDetail(e.kind, e.detail),
    }))),
    lessons: await readLessons(sql, `lessons`, id),
    links: await readLinks(sql, row.issue),
  }, now)
  return {
    ...page,
    ...(row.status === RunStatus.Limited && row.signInAccount
      ? { signInAccount: row.signInAccount }
      : {}),
    stop: await readRunStop(sql, id),
    stoppable: row.status === RunStatus.Running,
    messages: await readMessages(sql, id),
  }
}

/**
 * Every message the owner sent run `id`, oldest first, each delivered at its earliest
 * `MessageDelivered` event naming it (the supervisor and `finish` can both record one), else `null`.
 */
async function readMessages(sql: postgres.Sql, id: string): Promise<RunMessage[]> {
  const rows = await sql<{ id: string; at: Date; detail: string; deliveredAt: Date | null }[]>`
    SELECT m.id, m.at, left(m.detail, ${MAX_TEXT}) AS detail,
      (SELECT min(d.at) FROM run_events d WHERE d.run_id = ${id}
        AND d.kind = ${RunEventKind.MessageDelivered} AND d.detail = m.id::text) AS "deliveredAt"
    FROM run_events m WHERE m.run_id = ${id} AND m.kind = ${RunEventKind.MessageRequest}
    ORDER BY m.id`
  return rows.map((row) => ({
    id: row.id,
    text: row.detail,
    sentAt: row.at.toISOString(),
    deliveredAt: isoTime(row.deliveredAt),
  }))
}
