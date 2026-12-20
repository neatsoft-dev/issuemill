import type postgres from "postgres"
import {
  type BannerRun,
  type EngineRun,
  MAX_NOW_NOTE,
  nowNote,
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
 * project with `codeProject`. `new_engine` tells the two apart. No id is in both tables.
 */
export function allRuns(sql: postgres.Sql): postgres.PendingQuery<postgres.Row[]> {
  return sql`(
    SELECT r.id, r.name, r.mode, r.model, r.cwd, r.project, r.parent, r.issue, r.started_at,
      r.ended_at, r.status, r.cost_micros, r.turns, r.result, q.title, FALSE AS new_engine
    FROM engine_runs r LEFT JOIN engine_queue q ON q.issue = r.issue
    UNION ALL
    SELECT r.id, r.name, r.mode, r.model, r.cwd, NULL::text, NULL::uuid, r.issue, r.started_at,
      r.ended_at, (${STATUS_LABELS}::text[])[array_position(${STATUS_CODES}::int2[], r.status)],
      COALESCE(r.cost_micros, r.estimate_micros), r.turns, r.result, q.title, TRUE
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
export function toEngineRun(row: RunRecord, stats: RunStats | undefined): EngineRun {
  return {
    id: row.id,
    name: row.name,
    project: codeProject(row.issue, row.cwd),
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
 * project. The project comes from the issue and the folder, so a project's runs are picked here,
 * not in SQL.
 */
export async function readRunFacts(
  sql: postgres.Sql,
  since: Date | null = null,
): Promise<RunFact[]> {
  const rows = await sql<
    Pick<RunRecord, `id` | `issue` | `cwd` | `status` | `startedAt` | `costMicros`>[]
  >`
    SELECT id, issue, cwd, status, started_at AS "startedAt", cost_micros AS "costMicros"
    FROM engine_runs WHERE ${since === null ? sql`TRUE` : sql`started_at >= ${since}`}
    ORDER BY started_at DESC, id DESC`
  return rows.map((row) => ({
    id: row.id,
    issue: row.issue,
    project: codeProject(row.issue, row.cwd),
    status: row.status,
    startedAt: row.startedAt.toISOString(),
    costMicros: Number(row.costMicros ?? 0),
  }))
}

/**
 * Every run of the new engine that started at or after `since` (all of them without it) as a
 * {@link RunFact}, at its cost or, without one, at its estimate. Apart from {@link readRunFacts},
 * so a caller that wants both engines adds the two.
 */
export async function readNewRunFacts(
  sql: postgres.Sql,
  since: Date | null = null,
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
    FROM runs WHERE ${since === null ? sql`TRUE` : sql`started_at >= ${since}`}`
  return rows.map((row) => ({
    id: row.id,
    issue: row.issue,
    project: codeProject(row.issue, row.cwd),
    status: STATUS_NAMES[row.status],
    startedAt: row.startedAt.toISOString(),
    costMicros: Number(row.costMicros),
  }))
}

/**
 * The last {@link RUNS_SHOWN} runs of both engines ({@link allRuns}), of `project` when given,
 * newest first, with their queue title and parent's issue.
 */
export async function readRuns(
  sql: postgres.Sql,
  project: string | null = null,
): Promise<EngineRun[]> {
  // A project is picked from the issue and the folder, in code, so its runs are read whole first.
  const rows = (await sql<RunRecord[]>`
    SELECT r.id, r.name, r.mode, r.cwd, r.parent, p.issue AS "parentIssue", r.issue,
      r.started_at AS "startedAt", r.ended_at AS "endedAt", r.status,
      r.cost_micros AS "costMicros", r.title
    FROM ${allRuns(sql)} LEFT JOIN engine_runs p ON p.id = r.parent
    ORDER BY r.started_at DESC, r.id DESC
    ${project === null ? sql`LIMIT ${RUNS_SHOWN}` : sql``}`)
    .filter((row) => project === null || codeProject(row.issue, row.cwd) === project)
    .slice(0, RUNS_SHOWN)
  if (rows.length === 0) return []
  const byId = await readRunStats(sql, rows.map((row) => row.id))
  return rows.map((row) => toEngineRun(row, byId.get(row.id)))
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
 * Every run of both engines ({@link allRuns}), newest first, as the Runs page lists it, with its
 * queue title. One query over the run rows and the queues, nothing per row, so its memory grows with the run count only (about 300
 * bytes per run); {@link readRunPage} answers one page of them.
 */
export async function readRunList(sql: postgres.Sql): Promise<RunListRow[]> {
  const rows = await sql<
    Pick<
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
    >[]
  >`
    SELECT r.id, r.name, r.mode, r.cwd, r.issue, r.started_at AS "startedAt",
      r.ended_at AS "endedAt", r.status, r.cost_micros AS "costMicros", r.title
    FROM ${allRuns(sql)}
    ORDER BY r.started_at DESC, r.id DESC`
  return rows.map((row) => ({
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
  }))
}

/**
 * One page of the Runs list ({@link runListPage}): every run's slim row is read as
 * {@link readRunList} reads it, then filtered, searched, counted, ordered and cut to the page in
 * memory, because the search forgives a typo and the other keyboard layout, which SQL cannot. The
 * answer holds one page; the read and the work still grow with the run count (docs/runs-page.md,
 * "How it reads").
 *
 * @param format The reader's region format, time zone and clock, for the "Lead run, 12 Nov 14:32"
 * title line the search matches; what is missing is `en-GB`, UTC and the region's clock.
 * @param language The page's interface language: the search matches its title line, status and
 * kind words besides the English ones.
 */
export async function readRunPage(
  sql: postgres.Sql,
  request: RunPageRequest,
  format: FormatSettings,
  language: Language = `en`,
): Promise<RunListPage> {
  return runPage(await readRunList(sql), request, format, language)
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
 * given, newest first, each with its newest progress note ({@link nowNote}). The note's detail is
 * cut in the query, so a huge note costs no memory. A run of the new engine shows its estimate
 * until it ends.
 */
export async function readRunning(
  sql: postgres.Sql,
  project: string | null = null,
): Promise<RunningRun[]> {
  const rows = await sql<(RunRecord & { note: string | null })[]>`
    SELECT r.id, r.name, r.mode, r.cwd, r.parent, p.issue AS "parentIssue", r.issue,
      r.started_at AS "startedAt", r.ended_at AS "endedAt", r.status,
      r.cost_micros AS "costMicros", q.title,
      (SELECT left(e.detail, ${MAX_NOW_NOTE * 4}) FROM engine_events e
        WHERE e.run_id = r.id AND e.kind = 'note'
        ORDER BY e.at DESC, e.source_rowid DESC LIMIT 1) AS note
    FROM engine_runs r LEFT JOIN engine_queue q ON q.issue = r.issue
      LEFT JOIN engine_runs p ON p.id = r.parent
    WHERE r.status = 'running'
    UNION ALL
    SELECT r.id, r.name, r.mode, r.cwd, NULL::uuid, NULL::text, r.issue, r.started_at, r.ended_at,
      ${STATUS_NAMES[RunStatus.Running]}::text, COALESCE(r.cost_micros, r.estimate_micros), q.title,
      (SELECT left(e.detail, ${MAX_NOW_NOTE * 4}) FROM run_events e
        WHERE e.run_id = r.id AND e.kind = ${RunEventKind.Note}
        ORDER BY e.at DESC, e.id DESC LIMIT 1)
    FROM runs r LEFT JOIN queue_items q ON q.issue = r.issue
    WHERE r.status = ${RunStatus.Running}
    ORDER BY "startedAt" DESC, id DESC LIMIT ${RUNNING_MAX}`
  return rows
    .filter((row) => project === null || codeProject(row.issue, row.cwd) === project)
    .map((row) => ({ ...toEngineRun(row, undefined), note: nowNote(row.note) }))
}

/**
 * Both engines' runs that started in the last 24 hours, of `project` when given, newest first, for
 * the banner.
 */
export async function readRecentRuns(
  sql: postgres.Sql,
  now: Date,
  project: string | null = null,
): Promise<BannerRun[]> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  return [...await readRunFacts(sql, since), ...await readNewRunFacts(sql, since)]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))
    .filter((run) => project === null || run.project === project)
    .map(({ id, issue, project, status, startedAt, costMicros }) => ({
      id,
      issue,
      project,
      status,
      startedAt,
      costMicros,
    }))
}
