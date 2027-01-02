import type postgres from "postgres"
import {
  type BannerRun,
  type EngineRun,
  groupedMenus,
  KINDS,
  MAX_NOW_NOTE,
  nowNote,
  type RunGroup,
  runKey,
  type RunListPage,
  runListPage,
  type RunListRow,
  type RunMode,
  RUNNING_MAX,
  type RunningRun,
  type RunPageRequest,
  RUNS_SHOWN,
  runTitle,
} from "@domain/engine"
import type { Language } from "@domain/identity"
import { codeProject } from "@server/engine-settings/install.ts"
import { type GroupScope, readRunScope } from "@server/engine-settings/groups.ts"
import { translatorFor } from "@server/telegram/words.ts"
import { createFormatters, type FormatSettings } from "@spy4x/time/format"
import { RunEventKind, RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { isoTime } from "./days.ts"

interface RunRecord {
  id: string
  name: string
  mode: RunMode
  cwd: string
  parent: string | null
  parentIssue: string | null
  issue: string | null
  startedAt: Date
  endedAt: Date | null
  status: string
  costMicros: string | number | null
  title: string | null
}

const STATUS_CODES = Object.keys(STATUS_NAMES).map(Number)
const STATUS_LABELS = Object.values(STATUS_NAMES)

/**
 * Both engines' runs in one row shape, to read `FROM` as `r`: the old engine's mirrored
 * `engine_runs` and the new engine's `runs`, each with its queue item's `title`. A new run's
 * status is named as {@link STATUS_NAMES} names it, its cost is its estimate until it has one (as
 * {@link readNewRunFacts} counts it), and it has no `parent` and no `project` column, so read its
 * project with `codeProject`. `new_engine` tells the two apart. No id is in both tables. `account`
 * is the new run's account, and `NULL` for an old run, whose table names none.
 */
export function allRuns(sql: postgres.Sql): postgres.PendingQuery<postgres.Row[]> {
  return sql`(
    SELECT r.id, r.name, r.mode, r.model, r.cwd, r.project, r.parent, r.issue, r.started_at,
      r.ended_at, r.status, r.cost_micros, r.turns, r.result, q.title, FALSE AS new_engine,
      NULL::text AS account
    FROM engine_runs r LEFT JOIN engine_queue q ON q.issue = r.issue
    UNION ALL
    SELECT r.id, r.name, r.mode, r.model, r.cwd, NULL::text, NULL::uuid, r.issue, r.started_at,
      r.ended_at, (${STATUS_LABELS}::text[])[array_position(${STATUS_CODES}::int2[], r.status)],
      COALESCE(r.cost_micros, r.estimate_micros), r.turns, r.result, q.title, TRUE, r.account
    FROM runs r LEFT JOIN queue_items q ON q.issue = r.issue
  ) AS r`
}

/** Review rounds and CI wait of a run, from its transcript (`v_sessions`). */
export interface RunStats {
  id: string
  reviewRounds: number | null
  ciWaitSec: number | null
}

/** A run row and its transcript numbers as the runs card shows them. */
export function toEngineRun(
  row: RunRecord,
  stats: RunStats | undefined,
  ownerOf: (name: string) => string = (name) => name,
): EngineRun {
  return {
    id: row.id,
    name: row.name,
    project: ownerOf(codeProject(row.issue, row.cwd)),
    mode: row.mode,
    title: row.title,
    parent: row.parent,
    parentIssue: row.parentIssue,
    issue: row.issue,
    status: row.status,
    startedAt: row.startedAt.toISOString(),
    endedAt: isoTime(row.endedAt),
    costMicros: Number(row.costMicros ?? 0),
    reviewRounds: stats ? Number(stats.reviewRounds ?? 0) : null,
    ciWaitSec: stats ? Number(stats.ciWaitSec ?? 0) : null,
  }
}

/** The few columns of a run every card of a project's page filters by. */
export interface RunFact {
  id: string
  issue: string | null
  /** {@link projectOf} of the run's issue and folder. */
  project: string
  status: string
  startedAt: string
  /** Micros, millionths of a dollar; a run with none counts 0. */
  costMicros: number
}

/**
 * Every run that started at or after `since` (all of them without it), newest first, with its
 * project. With `includeRunning`, runs still running are included even when they started before
 * `since`. The project comes from the issue and the folder, so a project's runs are picked here,
 * not in SQL.
 */
export async function readRunFacts(
  sql: postgres.Sql,
  since: Date | null = null,
  ownerOf: (name: string) => string = (name) => name,
  includeRunning = false,
): Promise<RunFact[]> {
  const rows = await sql<
    Pick<RunRecord, `id` | `issue` | `cwd` | `status` | `startedAt` | `costMicros`>[]
  >`
    SELECT id, issue, cwd, status, started_at AS "startedAt", cost_micros AS "costMicros"
    FROM engine_runs
    WHERE ${
    since === null
      ? sql`TRUE`
      : includeRunning
      ? sql`started_at >= ${since} OR status = 'running'`
      : sql`started_at >= ${since}`
  }
    ORDER BY started_at DESC, id DESC`
  return rows.map((row) => ({
    id: row.id,
    issue: row.issue,
    project: ownerOf(codeProject(row.issue, row.cwd)),
    status: row.status,
    startedAt: row.startedAt.toISOString(),
    costMicros: Number(row.costMicros ?? 0),
  }))
}

/**
 * Every run of the new engine that started at or after `since` (all of them without it) as a
 * {@link RunFact}, at its cost or, without one, at its estimate. With `includeRunning`, runs still
 * running are included even when they started before `since`. Apart from {@link readRunFacts}, so
 * a caller that wants both engines adds the two.
 */
export async function readNewRunFacts(
  sql: postgres.Sql,
  since: Date | null = null,
  ownerOf: (name: string) => string = (name) => name,
  includeRunning = false,
): Promise<RunFact[]> {
  const rows = await sql<
    {
      id: string
      issue: string | null
      cwd: string
      status: RunStatus
      startedAt: Date
      costMicros: string
    }[]
  >`
    SELECT id, issue, cwd, status, started_at AS "startedAt",
      COALESCE(cost_micros, estimate_micros) AS "costMicros"
    FROM runs
    WHERE ${
    since === null
      ? sql`TRUE`
      : includeRunning
      ? sql`started_at >= ${since} OR status = ${RunStatus.Running}`
      : sql`started_at >= ${since}`
  }`
  return rows.map((row) => ({
    id: row.id,
    issue: row.issue,
    project: ownerOf(codeProject(row.issue, row.cwd)),
    status: STATUS_NAMES[row.status],
    startedAt: row.startedAt.toISOString(),
    costMicros: Number(row.costMicros),
  }))
}

/** How many runs {@link readRuns} fetches per cursor batch while filtering in code. */
const RUN_BATCH = 200

/**
 * The last {@link RUNS_SHOWN} runs of both engines ({@link allRuns}), of `project` when given and
 * of the projects `sees` lets through when given, newest first, with their queue title and
 * parent's issue. When filtering by project or `sees`, reads in bounded cursor batches so it stops
 * once {@link RUNS_SHOWN} matches are found.
 */
export async function readRuns(
  sql: postgres.Sql,
  project: string | null = null,
  sees?: (project: string) => boolean,
  ownerOf: (name: string) => string = (name) => name,
): Promise<EngineRun[]> {
  const target = project === null ? null : ownerOf(project)
  const limit = target === null && sees === undefined ? RUNS_SHOWN : Math.max(RUNS_SHOWN, RUN_BATCH)
  const kept: RunRecord[] = []
  let after: { cursorAt: string; id: string } | null = null
  while (kept.length < RUNS_SHOWN) {
    const batch: (RunRecord & { cursorAt: string })[] = await sql<
      (RunRecord & { cursorAt: string })[]
    >`
      SELECT r.id, r.name, r.mode, r.cwd, r.parent, p.issue AS "parentIssue", r.issue,
        r.started_at AS "startedAt", r.started_at::text AS "cursorAt",
        r.ended_at AS "endedAt", r.status, r.cost_micros AS "costMicros", r.title
      FROM ${allRuns(sql)} LEFT JOIN engine_runs p ON p.id = r.parent
      WHERE ${
      after === null
        ? sql`TRUE`
        : sql`(r.started_at, r.id) < (${after.cursorAt}::timestamptz, ${after.id}::uuid)`
    }
      ORDER BY r.started_at DESC, r.id DESC
      LIMIT ${limit}`
    for (const row of batch) {
      const of = ownerOf(codeProject(row.issue, row.cwd))
      if ((target === null || of === target) && (sees === undefined || sees(of))) {
        kept.push(row)
        if (kept.length === RUNS_SHOWN) break
      }
    }
    if (batch.length < limit) break
    const last = batch[batch.length - 1]
    after = { cursorAt: last.cursorAt, id: last.id }
  }
  if (kept.length === 0) return []
  const byId = await readRunStats(sql, kept.map((row) => row.id))
  return kept.map((row) => toEngineRun(row, byId.get(row.id), ownerOf))
}

/**
 * The review rounds and CI wait of the sessions `ids`, by id, worked out as `v_sessions` does:
 * reviewer and design-reviewer subagents spawned or resumed, and the time of Bash calls that wait
 * on CI. The view sums every session's tool calls and subagents before it filters; this reads
 * only those of `ids`, by index. An id with no session has no entry, as it has no view row.
 */
export async function readRunStats(
  sql: postgres.Sql,
  ids: string[],
): Promise<Map<string, RunStats>> {
  const rows = await sql<{ id: string; reviewRounds: string; ciWaitSec: number }[]>`
    WITH
    s AS (SELECT id, transcript_session FROM engine_sessions WHERE id = ANY(${ids}::text[])),
    tools AS (
      SELECT session_id,
        engine_round(SUM(CASE WHEN name = 'Bash' AND (input::json ->> 'command') ILIKE ANY (ARRAY[
          '%gh pr checks%', '%gh run watch%', '%--watch%', '%woodpecker%'])
          THEN COALESCE(duration_ms, 0) ELSE 0 END)::FLOAT8 / 1000, 1) AS ci_wait_sec
      FROM engine_tool_calls WHERE session_id = ANY(${ids}::text[]) GROUP BY session_id),
    resumed AS (
      SELECT t.session_id,
        SUM((a.agent_type IN ('reviewer', 'design-reviewer'))::INT4) AS reviewer_resumes
      FROM engine_tool_calls t
      JOIN s ON s.id = t.session_id
      JOIN engine_sessions a ON a.id = s.transcript_session || ':' || t.resumed_agent_id
      WHERE t.session_id = ANY(${ids}::text[]) AND t.name = 'SendMessage'
        AND t.resumed_agent_id IS NOT NULL
      GROUP BY t.session_id),
    spawned AS (
      SELECT parent_id AS session_id,
        SUM((agent_type IN ('reviewer', 'design-reviewer'))::INT4) AS reviewer_spawns
      FROM engine_sessions WHERE is_subagent AND parent_id = ANY(${ids}::text[])
      GROUP BY parent_id)
    SELECT s.id,
      COALESCE(sp.reviewer_spawns, 0) + COALESCE(r.reviewer_resumes, 0) AS "reviewRounds",
      COALESCE(t.ci_wait_sec, 0) AS "ciWaitSec"
    FROM s LEFT JOIN tools t ON t.session_id = s.id
      LEFT JOIN resumed r ON r.session_id = s.id
      LEFT JOIN spawned sp ON sp.session_id = s.id`
  return new Map(rows.map((row) => [row.id, {
    id: row.id,
    reviewRounds: Number(row.reviewRounds),
    ciWaitSec: Number(row.ciWaitSec),
  }]))
}

/**
 * Every run of both engines ({@link allRuns}) that `scope` sees ({@link readRunScope}; every run
 * for `null`, the host), newest first, as the Runs page lists it, with its queue title. One query
 * over the run rows and the queues, nothing per row, so its memory grows with the run count only
 * (about 300 bytes per run); {@link readRunPage} answers one page of them.
 */
export async function readRunList(
  sql: postgres.Sql,
  scope: GroupScope | null,
): Promise<RunListRow[]> {
  const sees = scope && await readRunScope(sql, scope)
  const rows = await sql<ListRecord[]>`
    SELECT ${LIST_COLUMNS(sql, scope)}
    FROM ${allRuns(sql)}
    ORDER BY r.started_at DESC, r.id DESC`
  return rows.filter((row) => sees === null || sees(row)).map(listRow)
}

type ListRecord =
  & Pick<
    RunRecord,
    | `id`
    | `name`
    | `mode`
    | `cwd`
    | `issue`
    | `startedAt`
    | `endedAt`
    | `status`
    | `costMicros`
    | `title`
  >
  & { account: string | null; signInAccount: string | null }

/** A linked sign-in hold names the account only when the viewer sees its group too. */
export function signInAccount(sql: postgres.Sql, scope: GroupScope | null) {
  const groups = [...scope?.groups ?? []]
  return sql`(SELECT h.account FROM engine_account_holds h
    LEFT JOIN account_groups a ON a.account = h.account
    LEFT JOIN groups g ON g.id = a.group_id AND g.deleted_at IS NULL
    WHERE h.run_id = r.id AND h.account = r.account AND h.sign_in AND r.issue IS NULL
      AND (${scope === null} OR (g.id IS NULL AND ${scope?.unassigned ?? false})
        OR g.id = ANY(${groups}::uuid[]))) AS "signInAccount"`
}

/** The columns {@link listRow} reads, of {@link allRuns}. */
const LIST_COLUMNS = (sql: postgres.Sql, scope: GroupScope | null) =>
  sql`r.id, r.name, r.mode, r.cwd, r.issue, r.account, r.started_at AS "startedAt",
      r.ended_at AS "endedAt", r.status, r.cost_micros AS "costMicros", r.title,
      ${signInAccount(sql, scope)}`

/** A run as the Runs list shows it. */
function listRow(row: ListRecord): RunListRow {
  return {
    ...(row.status === `limited` && row.signInAccount ? { signInAccount: row.signInAccount } : {}),
    id: row.id,
    name: row.name,
    mode: row.mode,
    issue: row.issue,
    title: row.title,
    project: codeProject(row.issue, row.cwd),
    status: row.status,
    startedAt: row.startedAt.toISOString(),
    endedAt: isoTime(row.endedAt),
    costMicros: Number(row.costMicros ?? 0),
  }
}

/** The repository part of an issue, as `projectOf` reads it, with explicit ASCII classes. */
const ISSUE_REPO = `^[A-Za-z0-9_.-]+/([A-Za-z0-9_.-]+)#[0-9]+$`

/**
 * The runs that share a project, account, status and kind, counted. A run with an issue naming a
 * repository is grouped by that repository; any other by its folder (`cwd`), so `project` is the
 * same for every run of a group, and so is its group ({@link readRunScope} reads the project and
 * the account only, never the issue's owner).
 */
export interface ProjectGroup extends RunGroup {
  /** The issue's repository name, or `null` when the issue names none. */
  repo: string | null
  /** The run folder of a group with no `repo`; `null` with one. */
  cwd: string | null
  /** The account of the new engine's runs; `null` for the old engine's. */
  account: string | null
}

/**
 * Every {@link ProjectGroup} of both engines that `scope` sees (all for `null`), in one grouped
 * query: a few rows per project, never one per run. `since` counts, as `sinceCount`, the runs that
 * started at or after it.
 */
export async function readRunGroups(
  sql: postgres.Sql,
  scope: GroupScope | null,
  since: number | null,
): Promise<ProjectGroup[]> {
  const sees = scope && await readRunScope(sql, scope)
  const rows = await sql<
    {
      repo: string | null
      cwd: string | null
      account: string | null
      issue: string | null
      status: string
      mode: RunMode
      count: number
      sinceCount: number
    }[]
  >`
    SELECT substring(r.issue FROM ${ISSUE_REPO}::text) AS repo,
      CASE WHEN substring(r.issue FROM ${ISSUE_REPO}::text) IS NULL THEN r.cwd END AS cwd,
      r.account, min(r.issue) AS issue, r.status, r.mode, count(*)::int4 AS count,
      ${
    since === null
      ? sql`count(*)::int4`
      : sql`(count(*) FILTER (WHERE r.started_at >= ${new Date(since)}))::int4`
  } AS "sinceCount"
    FROM ${allRuns(sql)}
    GROUP BY 1, 2, r.account, r.status, r.mode`
  return rows
    .filter((row) => sees === null || sees({ ...row, cwd: row.cwd ?? `` }))
    .map((row) => ({ ...row, project: codeProject(row.issue, row.cwd ?? ``) }))
}

/**
 * One more than a page of runs, from {@link allRuns}, in the list's order: those `request` keeps
 * after its position, the page's runs and then one more when a next page exists. `keys` are the
 * groups whose runs may show (repository or folder, and account), matched without regard to a
 * `NULL`; `null` lets every run show.
 */
export async function readRunPageRows(
  sql: postgres.Sql,
  request: RunPageRequest,
  keys: readonly ProjectGroup[] | null,
  scope: GroupScope | null,
): Promise<RunListRow[]> {
  const { filters, since, limit, after } = request
  const kind = KINDS.find((candidate) => candidate.value === filters.kind)
  const rows = await sql<ListRecord[]>`
    SELECT ${LIST_COLUMNS(sql, scope)}
    FROM ${allRuns(sql)}
    WHERE ${filters.status.length > 0 ? sql`r.status = ANY(${filters.status}::text[])` : sql`TRUE`}
      AND ${filters.kind === null ? sql`TRUE` : kind ? sql`r.mode = ${kind.mode}` : sql`FALSE`}
      AND ${
    keys === null ? sql`TRUE` : sql`EXISTS (
        SELECT 1 FROM unnest(
          ${keys.map((key) => key.repo)}::text[], ${keys.map((key) => key.cwd)}::text[],
          ${keys.map((key) => key.account)}::text[]) AS k(repo, cwd, account)
        WHERE k.repo IS NOT DISTINCT FROM substring(r.issue FROM ${ISSUE_REPO}::text)
          AND k.cwd IS NOT DISTINCT FROM
            CASE WHEN substring(r.issue FROM ${ISSUE_REPO}::text) IS NULL THEN r.cwd END
          AND k.account IS NOT DISTINCT FROM r.account)`
  }
      AND ${since === null ? sql`TRUE` : sql`r.started_at >= ${new Date(since)}`}
      AND ${
    after === null ? sql`TRUE` : sql`(r.status = 'running', r.started_at, r.id) <
        (${after.running}::boolean, ${after.startedAt}::timestamptz, ${after.id}::uuid)`
  }
    ORDER BY (r.status = 'running') DESC, r.started_at DESC, r.id DESC
    LIMIT ${limit + 1}`
  return rows.map(listRow)
}

/**
 * One page of the Runs list ({@link runListPage}) of the runs `scope` sees. Without a search, SQL
 * answers: the menus' counts and choices from {@link readRunGroups}, the page from
 * {@link readRunPageRows}, so a request reads one page of rows and a few group rows, however many
 * runs there are. With a search, every run's slim row is read as {@link readRunList} reads it, then
 * filtered, searched, counted, ordered and cut to the page in memory, because the search forgives a
 * typo and the other keyboard layout, which SQL cannot; that read and work grow with the run count
 * (docs/runs-page.md, "How it reads").
 *
 * @param scope The groups the reader sees; `null` for the host, who sees every run.
 * @param format The reader's region format, time zone and clock, for the "Lead run, 12 Nov 14:32"
 * title line the search matches; what is missing is `en-GB`, UTC and the region's clock.
 * @param language The page's interface language: the search matches its title line, status and
 * kind words besides the English ones.
 */
export async function readRunPage(
  sql: postgres.Sql,
  scope: GroupScope | null,
  request: RunPageRequest,
  format: FormatSettings,
  language: Language = `en`,
): Promise<RunListPage> {
  if (request.filters.q.trim() !== ``) {
    return runPage(await readRunList(sql, scope), request, format, language)
  }
  const { project } = request.filters
  const groups = await readRunGroups(sql, scope, request.since)
  const keys = scope === null && project === null
    ? null
    : groups.filter((group) => project === null || group.project === project)
  const rows = await readRunPageRows(sql, request, keys, scope)
  const runs = rows.slice(0, request.limit)
  return {
    runs,
    nextKey: rows.length > runs.length ? runKey(runs[runs.length - 1]) : null,
    ...groupedMenus(groups, request.filters, request.since),
  }
}

/** {@link readRunPage} over runs already read. */
export function runPage(
  runs: readonly RunListRow[],
  request: RunPageRequest,
  format: FormatSettings,
  language: Language = `en`,
): RunListPage {
  const formatters = createFormatters(format, { device: { locale: `en-GB`, timeZone: `UTC` } })
  const when = (at: string) => `${formatters.dayMonth(at)} ${formatters.time(at)}`
  const t = translatorFor(language)
  const english = translatorFor(`en`)
  // The English title line is searched too, so an English phrase finds the run in every language.
  const title = (run: RunListRow) => {
    const at = when(run.startedAt)
    const own = runTitle(run, at, t)
    return language === `en` ? own : `${own} ${runTitle(run, at, english)}`
  }
  return runListPage(runs, request, title, t)
}

/**
 * The newest {@link RUNNING_MAX} runs going now in either engine, then those of `project` when
 * given, newest first, each with its newest progress note ({@link nowNote}) and timestamp only
 * when the same run has at least one earlier note. With `sees`, every run going now is read and
 * the newest {@link RUNNING_MAX} of the projects it lets through are kept, so other groups' runs
 * never push a viewer's own out. The note's detail is cut in the query, so a huge note costs no
 * memory. A run of the new engine shows its estimate until it ends.
 */
export async function readRunning(
  sql: postgres.Sql,
  project: string | null = null,
  sees?: (project: string) => boolean,
  ownerOf: (name: string) => string = (name) => name,
): Promise<RunningRun[]> {
  const target = project === null ? null : ownerOf(project)
  const rows = await sql<(RunRecord & { note: string | null; noteAt: Date | null })[]>`
    SELECT r.id, r.name, r.mode, r.cwd, r.parent, p.issue AS "parentIssue", r.issue,
      r.started_at AS "startedAt", r.ended_at AS "endedAt", r.status,
      r.cost_micros AS "costMicros", q.title, n.detail AS note, n.at AS "noteAt"
    FROM engine_runs r LEFT JOIN engine_queue q ON q.issue = r.issue
      LEFT JOIN engine_runs p ON p.id = r.parent
      LEFT JOIN LATERAL (
        SELECT left(e.detail, ${MAX_NOW_NOTE * 4}) AS detail, e.at
        FROM engine_events e
        WHERE e.run_id = r.id AND e.kind = 'note'
          AND EXISTS (
            SELECT 1 FROM engine_events prev
            WHERE prev.run_id = r.id AND prev.kind = 'note'
              AND (prev.at < e.at OR (prev.at = e.at AND prev.source_rowid < e.source_rowid))
          )
        ORDER BY e.at DESC, e.source_rowid DESC LIMIT 1
      ) n ON TRUE
    WHERE r.status = 'running'
    UNION ALL
    SELECT r.id, r.name, r.mode, r.cwd, NULL::uuid, NULL::text, r.issue, r.started_at, r.ended_at,
      ${STATUS_NAMES[RunStatus.Running]}::text, COALESCE(r.cost_micros, r.estimate_micros), q.title,
      n.detail, n.at
    FROM runs r LEFT JOIN queue_items q ON q.issue = r.issue
      LEFT JOIN LATERAL (
        SELECT left(e.detail, ${MAX_NOW_NOTE * 4}) AS detail, e.at
        FROM run_events e
        WHERE e.run_id = r.id AND e.kind = ${RunEventKind.Note}
          AND EXISTS (
            SELECT 1 FROM run_events prev
            WHERE prev.run_id = r.id AND prev.kind = ${RunEventKind.Note}
              AND (prev.at < e.at OR (prev.at = e.at AND prev.id < e.id))
          )
        ORDER BY e.at DESC, e.id DESC LIMIT 1
      ) n ON TRUE
    WHERE r.status = ${RunStatus.Running}
    ORDER BY "startedAt" DESC, id DESC LIMIT ${sees === undefined ? RUNNING_MAX : null}`
  return rows
    .filter((row) => {
      const of = ownerOf(codeProject(row.issue, row.cwd))
      return (target === null || of === target) && (sees === undefined || sees(of))
    })
    .slice(0, RUNNING_MAX)
    .map((row) => {
      const note = nowNote(row.note)
      return {
        ...toEngineRun(row, undefined, ownerOf),
        note,
        noteAt: note === null ? null : isoTime(row.noteAt),
      }
    })
}

/**
 * Both engines' runs that started in the last 24 hours, newest first, for the admin app's banner.
 */
export async function readRecentRuns(sql: postgres.Sql, now: Date): Promise<BannerRun[]> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  return [...await readRunFacts(sql, since), ...await readNewRunFacts(sql, since)]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))
    .map(({ id, issue, project, status, startedAt, costMicros }) => ({
      id,
      issue,
      project,
      status,
      startedAt,
      costMicros,
    }))
}
