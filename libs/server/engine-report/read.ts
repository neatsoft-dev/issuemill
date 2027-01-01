/**
 * The report's facts, read from the mirror's `engine_*` tables and `v_slow_steps`
 * (docs/engine-mirror.md), the sum of the group limits (`readLimitsSum`), and the
 * pause a pass obeys (`readPassPause`), read only, in one snapshot: the old `report` command's
 * queries rewritten for Postgres. Text is ordered by bytes (`COLLATE "C"`), as SQLite orders it.
 *
 * The new engine's own runs (`runs`, `run_events`) join the mirrored ones, and the queue items of
 * its projects live in the window (`queue_items`, `issue_links`) join the mirrored queue. A
 * project is live in the window when it is live now or the tick started, continued or planned
 * work in it then (`tick_decisions`). A run or an issue in both counts once, as the new engine's
 * row. So do the load holds (`tick_load_holds` with a project live in the window,
 * `engine_load_holds`), a hold both engines saw counted once. The open lessons are the new engine's
 * only (`lessons`). The merged issues are the ones the dashboard counts (`v_goal_merged_issues`),
 * and what waits on the owner is what the Now page lists (`readWaiting`).
 *
 * Every row is checked with arktype. A JSON column the report cannot read (a run's `result`, a
 * queue item's `waits_on`) reads as empty, a run's `result` field by field, so one bad row never
 * stops the report; any other row that differs from its table throws, naming the table.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { readRunResult, RunMode } from "@domain/engine"
import { DecisionKind, QueueStatus, readPassPause, spentToday } from "@server/engine-queue/+lib.ts"
import { readWaiting } from "@server/engine-overview/waiting.ts"
import { RunEventKind, RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { readLimitsSum } from "@server/engine-settings/groups.ts"
import type { Digest, LessonKind, ReportRun, RunAnswer, SlowStep } from "./digest.ts"
import { isHanded } from "./outcomes.ts"

/** Lesson kinds the report shows, most minutes first, as in the old engine's brief. */
export const LESSON_KINDS = 5
/** Slow steps the report shows, the slowest first. */
export const SLOW_STEPS = 5
/** How far apart both engines' holds of the same load can be: the usual spacing of passes. */
const HOLD_MOMENT_MS = 5 * 60_000
/** How the supervisor's deadline request starts, as the old engine words it. */
const DEADLINE_ASK = `deadline in`

/** How a blocker the report knows is closed reads in a waiting item's list. */
export const CLOSED_MARK = ` (closed)`

/**
 * The status names of the new engine's `runs.status`, as a Postgres array: its element `n` (from 1)
 * is the name of status `n`, as the mirror's text `status` holds it.
 */
const STATUS_ARRAY = Object.values(RunStatus)
  .filter((code): code is RunStatus => typeof code === `number`)
  .sort((a, b) => a - b).map((code) => STATUS_NAMES[code])

const Refs = type(`string[]`)

const ClosedRows = type({ ref: `string` }).array()

const RunRows = type({
  id: `string`,
  name: `string`,
  issue: `string | null`,
  status: `string`,
  lead: `boolean`,
  activity: `string | null`,
  cost_micros: `number | null`,
  result: `unknown`,
}).array()

const FollowUpRows = type({
  cause: `string`,
  cost_micros: `number | null`,
  wait_minutes: `number | null`,
}).array()

const IdRows = type({ id: `string` }).array()

const NoteRows = type({ run_id: `string`, detail: `string` }).array()

const DoneRows = type({
  issue: `string`,
  title: `string`,
  result: `unknown`,
  dependents: `string[]`,
}).array()

const QueueRows = type({
  issue: `string`,
  reason: `string | null`,
  run_id: `string | null`,
  waits_on: `unknown`,
  result: `unknown`,
}).array()

const LessonRows = type({
  kind: `string`,
  open: `number`,
  minutes: `number`,
  tokens: `number`,
  detail: `string`,
  run_id: `string | null`,
}).array()

const SlowRows = type({ tool: `string`, summary: `string | null`, sec: `number` }).array()

const IdleRows = type({ repo: `string | null`, reason: `string`, hours: `number` }).array()

const LoadRows = type({
  signal: `string`,
  value: `number`,
  limit: `number | null`,
  letThrough: `number`,
}).array()

/** The rows `table` gave, checked against `schema`; throws naming the table when they differ. */
function checked<T>(table: string, schema: (rows: unknown) => T | type.errors, rows: unknown): T {
  const out = schema(rows)
  if (out instanceof type.errors) throw new Error(`${table} rows are unreadable: ${out.summary}`)
  return out
}

/**
 * A run's answer from its `result` column; `null` for none, or for one that is no JSON object.
 * A field of another shape reads as missing, and the rest of the answer is kept.
 */
export function answerOf(result: unknown): RunAnswer | null {
  const answer = readRunResult(result)
  if (answer === null) return null
  return {
    summary: answer.summary ?? null,
    prs: answer.prs ?? [],
    goodNews: answer.good_news ?? null,
    needsOwner: answer.needs_owner ?? null,
    injection: answer.injection ?? null,
  }
}

/** A queue item's `waits_on` column as a list; `[]` for none, or for anything but strings. */
export function waitsOnOf(value: unknown): string[] {
  const refs = Refs(value)
  return refs instanceof type.errors ? [] : refs
}

/**
 * `refs` with each one in `closed` (lowercase, as GitHub ignores letter case) marked
 * {@link CLOSED_MARK}, so a waiting item never reads as waiting on an issue that has closed.
 */
export function markClosed(refs: readonly string[], closed: ReadonlySet<string>): string[] {
  return refs.map((ref) => closed.has(ref.toLowerCase()) ? `${ref}${CLOSED_MARK}` : ref)
}

/**
 * Every fact of the window from `since` until `now`, but the obstacles, which come from `gh`.
 * The window's runs are those that started or ended in it, and every run still running that
 * started before `now`. A fact at or after `now` is left out, so a past `now` reads the window as
 * it was then, but for open lessons, what waits on the owner, the live projects, the paused flag,
 * the group limits and run statuses, which are read as they are now.
 */
export async function readDigest(
  sql: postgres.Sql,
  since: Date,
  now: Date,
): Promise<Omit<Digest, `obstacles`>> {
  return await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    // The runs of the window, as `r`: a new fragment for each query that uses it.
    const inWindow = () =>
      tx`((r.started_at >= ${since} AND r.started_at < ${now})
        OR (r.ended_at >= ${since} AND r.ended_at < ${now})
        OR (r.status = 'running' AND r.started_at < ${now}))`
    // The new engine's own runs of the window, as `o`; it has no child runs.
    const ownInWindow = () =>
      tx`((o.started_at >= ${since} AND o.started_at < ${now})
        OR (o.ended_at >= ${since} AND o.ended_at < ${now})
        OR (o.status = ${RunStatus.Running} AND o.started_at < ${now}))`
    // A mirrored run the new engine holds too is read from the new engine's row.
    const runs = checked(
      `engine_runs and runs`,
      RunRows,
      await tx`
        SELECT * FROM (SELECT r.id::text AS id, r.name, r.issue, r.status,
               (r.parent IS NULL AND r.mode = ${RunMode.Lead}) AS lead,
               r.activity, r.cost_micros::float8 AS cost_micros, r.result, r.started_at
          FROM engine_runs r
         WHERE ${inWindow()} AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.id = r.id)
        UNION ALL
        SELECT o.id::text, o.name, o.issue, (${STATUS_ARRAY}::text[])[o.status],
               o.mode = ${RunMode.Lead},
               -- A chat run answers a person's question: a digest is kept for good, so it never
               -- holds that run's words ('chat' is every chat run's name).
               CASE WHEN o.name <> 'chat' THEN o.activity END,
               -- A run with no cost yet costs its estimate, as today's spend counts it.
               COALESCE(o.cost_micros, o.estimate_micros)::float8,
               CASE WHEN o.name <> 'chat' THEN o.result END, o.started_at
          FROM runs o
         WHERE ${ownInWindow()}
         ) u ORDER BY started_at, id COLLATE "C"`,
    )
    // Both engines' follow-up runs, a mirrored one the new engine holds too read from its row. The
    // wait runs from the latest end of another top-level lead run of either engine on the same
    // issue that ended by this run's start.
    const followUps = checked(
      `engine_runs and runs`,
      FollowUpRows,
      await tx`
        WITH f AS (
          SELECT r.id, r.issue, r.cause, r.cost_micros::float8 AS cost_micros, r.started_at
            FROM engine_runs r
           WHERE r.cause IS NOT NULL AND ${inWindow()}
             AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.id = r.id)
          UNION ALL
          SELECT o.id, o.issue, o.cause, COALESCE(o.cost_micros, o.estimate_micros)::float8,
                 o.started_at
            FROM runs o
           WHERE o.cause IS NOT NULL AND ${ownInWindow()}
        ), leads AS (
          SELECT id, issue, ended_at FROM engine_runs
           WHERE parent IS NULL AND mode = ${RunMode.Lead}
          UNION ALL
          SELECT id, issue, ended_at FROM runs WHERE mode = ${RunMode.Lead}
        )
        SELECT f.cause, f.cost_micros,
               EXTRACT(EPOCH FROM f.started_at - (
                 SELECT MAX(p.ended_at) FROM leads p
                  WHERE p.issue = f.issue AND p.id <> f.id AND p.ended_at <= f.started_at
               ))::float8 / 60 AS wait_minutes
          FROM f
         ORDER BY f.started_at, f.id`,
    )
    // A parked run's latest stop request since its latest launch, as the old `sinceLaunch` reads
    // it; events at or after `now` had not happened yet in a past window. A run of the new engine is
    // launched once, so any deadline request before `now` counts.
    const parkedAtDeadline = checked(
      `engine_events and run_events`,
      IdRows,
      await tx`
        SELECT id::text FROM (SELECT r.id, r.started_at
          FROM engine_runs r
         CROSS JOIN LATERAL (
           SELECT e.detail FROM engine_events e
            WHERE e.run_id = r.id AND e.kind = 'stop-request' AND e.at < ${now}
              AND e.source_rowid > COALESCE((
                SELECT MAX(l.source_rowid) FROM engine_events l
                 WHERE l.run_id = r.id AND l.kind IN ('start', 'resume') AND l.at < ${now}
              ), 0)
            ORDER BY e.source_rowid DESC LIMIT 1
         ) asked
         WHERE r.status = 'parked' AND ${inWindow()}
           AND starts_with(asked.detail, ${DEADLINE_ASK})
           AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.id = r.id)
        UNION ALL
        SELECT o.id, o.started_at FROM runs o
         WHERE o.status = ${RunStatus.Parked} AND ${ownInWindow()}
           AND EXISTS (SELECT 1 FROM run_events e WHERE e.run_id = o.id
                         AND e.kind = ${RunEventKind.DeadlineWrap} AND e.at < ${now})
        ) u ORDER BY started_at, id`,
    )
    const notes = checked(
      `engine_events`,
      NoteRows,
      await tx`
        SELECT run_id::text, detail FROM engine_events e WHERE kind = 'note' AND at >= ${since}
           AND at < ${now} AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.id = e.run_id)
         ORDER BY at, source_rowid`,
    )
    const ownNotes = checked(
      `run_events`,
      NoteRows,
      await tx`
        SELECT run_id::text, detail FROM run_events WHERE kind = ${RunEventKind.Note}
           AND at >= ${since} AND at < ${now}
           AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.id = run_id AND o.name = 'chat')
         ORDER BY at, id`,
    )
    // The projects live in the window: live now, or with a start, continue or plan the tick records
    // only off shadow mode in the window, since `queue_projects` keeps no history of the flag.
    const liveProjects = () =>
      tx`SELECT p.project FROM queue_projects p WHERE NOT p.shadow
        UNION SELECT d.project FROM tick_decisions d
         WHERE d.kind IN (${DecisionKind.Start}, ${DecisionKind.Continue}, ${DecisionKind.Plan})
           AND d.project IS NOT NULL AND d.at >= ${since} AND d.at < ${now}`
    // The new engine's queue items of the window, as `q`, in projects live in it only: a project in
    // shadow mode started nothing, so its items are what the tick would have done.
    const ownLive = () =>
      tx`q.updated_at >= ${since} AND q.updated_at < ${now}
        AND q.project IN (${liveProjects()})`
    // Whether the new engine worked the mirrored item `q` in the window, so its row wins. A queued
    // or dropped row is only the tick's plan: the tick drops an issue the old engine closed.
    const heldHere = () =>
      tx`SELECT 1 FROM queue_items o WHERE lower(o.issue) = lower(q.issue)
        AND o.status NOT IN (${QueueStatus.Queued}, ${QueueStatus.Dropped})
        AND o.updated_at >= ${since} AND o.updated_at < ${now}
        AND o.project IN (${liveProjects()})`
    // The dashboard's merged issues of the window. What the new engine knows of one wins over the
    // mirror. A done item keeps no run: the lead run that settled it wrote its answer, the last one
    // on the issue ended by the item's last change, else the last one ended before now. A later
    // read-only or failed run does not hide its PRs. Both queues are unique by an issue's exact
    // letters only, so each gives one row, that spelling first.
    const done = checked(
      `v_goal_merged_issues`,
      DoneRows,
      await tx`
        SELECT m.issue, COALESCE(q.title, e.title) AS title,
          COALESCE((SELECT o.result FROM runs o WHERE lower(o.issue) = lower(m.issue)
             AND o.mode = ${RunMode.Lead} AND o.ended_at < ${now}
           ORDER BY (o.ended_at <= q.updated_at) DESC, o.ended_at DESC, o.id DESC LIMIT 1),
            r.result) AS result,
          COALESCE(NULLIF(ARRAY(SELECT l.from_issue FROM issue_links l
            JOIN queue_items d ON lower(d.issue) = lower(l.from_issue)
            WHERE lower(l.to_issue) = lower(m.issue) AND l.kind = 'blocked_by'
              AND d.status <> ${QueueStatus.Dropped}
            ORDER BY l.from_issue COLLATE "C"), '{}'),
          ARRAY(SELECT l.from_issue FROM engine_issue_links l
            JOIN engine_queue d ON lower(d.issue) = lower(l.from_issue)
            WHERE lower(l.to_issue) = lower(m.issue) AND l.kind = 'blocked_by'
              AND d.status <> 'dropped'
            ORDER BY l.from_issue COLLATE "C")) AS dependents
          FROM v_goal_merged_issues m
          LEFT JOIN LATERAL (SELECT title, updated_at FROM queue_items
            WHERE lower(issue) = lower(m.issue) ORDER BY issue = m.issue DESC LIMIT 1) q ON TRUE
          LEFT JOIN LATERAL (SELECT title, run_id FROM engine_queue
            WHERE lower(issue) = lower(m.issue) ORDER BY issue = m.issue DESC LIMIT 1) e ON TRUE
          LEFT JOIN engine_runs r ON r.id = e.run_id
         WHERE m.at >= ${since} AND m.at < ${now}
         ORDER BY m.at, m.issue COLLATE "C"`,
    )
    const held = (status: string, own: QueueStatus) =>
      tx`
        SELECT * FROM (SELECT q.issue, q.reason, q.run_id::text, q.waits_on, r.result, q.updated_at
          FROM engine_queue q LEFT JOIN engine_runs r ON r.id = q.run_id
         WHERE q.status = ${status} AND q.updated_at >= ${since}
           AND q.updated_at < ${now} AND NOT EXISTS (${heldHere()})
        UNION ALL
        SELECT q.issue, q.reason, q.run_id::text, to_jsonb(q.waits_on), o.result, q.updated_at
          FROM queue_items q LEFT JOIN runs o ON o.id = q.run_id
         WHERE q.status = ${own} AND ${ownLive()}
        ) u ORDER BY updated_at, issue COLLATE "C"`
    const blocked = checked(`engine_queue`, QueueRows, await held(`blocked`, QueueStatus.Blocked))
    const waiting = checked(`engine_queue`, QueueRows, await held(`waiting`, QueueStatus.Waiting))
    // A blocker is closed when its issue is done in either queue, or when a link recorded it closed:
    // the report asks GitHub nothing. This engine's link wins over the mirrored one, whatever their
    // times, as its `at` is when it last changed; within one table the newest wins.
    const refs = [...new Set(waiting.flatMap((row) => waitsOnOf(row.waits_on)))]
    const closed = new Set(
      checked(
        `issue_links`,
        ClosedRows,
        await tx`
          SELECT lower(ref) AS ref FROM unnest(${refs}::text[]) ref
           WHERE EXISTS (SELECT 1 FROM queue_items d
                          WHERE lower(d.issue) = lower(ref) AND d.status = ${QueueStatus.Done})
              OR EXISTS (SELECT 1 FROM engine_queue d
                          WHERE lower(d.issue) = lower(ref) AND d.status = 'done')
              OR NOT (SELECT s.open FROM (
                    SELECT l.open, l.at, 0 AS mirrored FROM issue_links l
                     WHERE lower(l.to_issue) = lower(ref) AND l.kind = 'blocked_by'
                       AND l.at < ${now}
                    UNION ALL
                    SELECT l.open, l.seen_at, 1 FROM engine_issue_links l
                     WHERE lower(l.to_issue) = lower(ref) AND l.kind = 'blocked_by'
                       AND l.open IS NOT NULL AND l.seen_at < ${now}
                  ) s ORDER BY s.mirrored, s.at DESC LIMIT 1)`,
      ).map((row) => row.ref),
    )
    const lessons = checked(
      `lessons`,
      LessonRows,
      await tx`
        WITH open_lessons AS (
          SELECT id, run_id, at, kind, minutes, tokens, detail FROM lessons WHERE status = 'open'
            AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.id = run_id AND o.name = 'chat')
        )
        SELECT g.kind, g.open, g.minutes, g.tokens, n.detail, n.run_id::text FROM (
          SELECT kind, COUNT(*)::int4 AS open, COALESCE(SUM(minutes), 0)::float8 AS minutes,
            COALESCE(SUM(tokens), 0)::float8 AS tokens
            FROM open_lessons GROUP BY kind
           ORDER BY 3 DESC, 2 DESC, kind COLLATE "C" LIMIT ${LESSON_KINDS}) g
        CROSS JOIN LATERAL (SELECT detail, run_id FROM open_lessons
          WHERE kind = g.kind ORDER BY at DESC, id DESC LIMIT 1) n
         ORDER BY g.minutes DESC, g.open DESC, g.kind COLLATE "C"`,
    )
    const slow = checked(
      `v_slow_steps`,
      SlowRows,
      await tx`
        SELECT tool, summary, sec::float8 AS sec FROM v_slow_steps
         WHERE at >= ${since} AND at < ${now}
           AND session_id NOT IN (SELECT s.id FROM engine_sessions s
             INNER JOIN runs o ON o.id::text = s.transcript_session WHERE o.name = 'chat')
         ORDER BY sec DESC, at DESC, session_id COLLATE "C" LIMIT ${SLOW_STEPS}`,
    )
    // The holds of both engines. A tick's hold counts only with a project live in the window, as
    // the shadow tick started nothing, and only with no mirrored hold within HOLD_MOMENT_MS: while
    // both engines ran, they held the same load.
    const loadHolds = checked(
      `engine_load_holds and tick_load_holds`,
      LoadRows,
      await tx`
        SELECT signal, value, "limit", "letThrough" FROM (
          SELECT signal, value, lim AS "limit",
                 COALESCE(jsonb_array_length(let_through), 0)::int4 AS "letThrough",
                 at, 0 AS src, source_rowid AS n, NULL::uuid AS tick
            FROM engine_load_holds WHERE at >= ${since} AND at < ${now}
          UNION ALL
          SELECT t.signal, t.value, t.lim,
                 COALESCE(jsonb_array_length(t.let_through), 0)::int4, t.at, 1, NULL, t.tick_id
            FROM tick_load_holds t
           WHERE t.at >= ${since} AND t.at < ${now}
             AND EXISTS (${liveProjects()})
             AND NOT EXISTS (SELECT 1 FROM engine_load_holds e
                              WHERE e.at BETWEEN t.at - ${HOLD_MOMENT_MS} * interval '1 millisecond'
                                AND t.at + ${HOLD_MOMENT_MS} * interval '1 millisecond')
        ) u ORDER BY at, src, n, tick`,
    )
    // As in tick-outage.ts, a gap over 30 minutes breaks the sequence. Include enough
    // history to clip a pass spanning the week boundary. Only a later pass closes a wait.
    const week = new Date(now.getTime() - 7 * 86_400_000)
    const weeklyIdle = checked(
      `tick_passes`,
      IdleRows,
      await tx`
        WITH passes AS (
          SELECT started_at, idle_reason, merge_waits,
                 lead(started_at) OVER (ORDER BY started_at, tick_id) AS until
            FROM tick_passes
           WHERE started_at >= ${week}::timestamptz - interval '30 minutes' AND started_at < ${now}
        )
        SELECT repo, reason,
               sum(extract(epoch FROM until - greatest(started_at, ${week})))::float8 / 3600 AS hours
          FROM passes
          CROSS JOIN LATERAL (
            SELECT NULL::text AS repo, idle_reason AS reason WHERE idle_reason IS NOT NULL
            UNION ALL
            SELECT key, value FROM jsonb_each_text(merge_waits)
          ) waits
         WHERE until > greatest(started_at, ${week}) AND until - started_at <= interval '30 minutes'
         GROUP BY repo, reason ORDER BY hours DESC, repo, reason`,
    )
    const db = tx as unknown as postgres.Sql
    const { rows: asked } = await readWaiting(db)
    // An unanswered request can quote a chat run even after it leaves this report's window.
    const unanswered = asked.filter((row) => row.answer === null)
    const runIds = unanswered.flatMap((row) => row.runId ? [row.runId] : [])
    const chats = new Set(
      (await db<{ id: string }[]>`
        SELECT id FROM runs WHERE name = 'chat' AND id = ANY(${runIds}::uuid[])`).map((r) => r.id),
    )
    const byRun = new Map<string, string[]>()
    for (const note of [...notes, ...ownNotes]) {
      byRun.set(note.run_id, [...byRun.get(note.run_id) ?? [], note.detail])
    }
    return {
      since,
      runs: runs.map((row): ReportRun => ({
        id: row.id,
        name: row.name,
        issue: row.issue,
        status: row.status,
        lead: row.lead,
        handed: isHanded(row.status, row.result),
        activity: row.activity,
        costMicros: row.cost_micros,
        answer: answerOf(row.result),
      })),
      notes: byRun,
      done: done.map((row) => ({
        issue: row.issue,
        title: row.title,
        prs: answerOf(row.result)?.prs ?? [],
        summary: answerOf(row.result)?.summary ?? null,
        dependents: row.dependents,
      })),
      blocked: blocked.map((row) => ({ issue: row.issue, reason: row.reason, runId: row.run_id })),
      waiting: waiting.map((row) => ({
        issue: row.issue,
        reason: row.reason,
        runId: row.run_id,
        waitsOn: markClosed(waitsOnOf(row.waits_on), closed),
        prs: answerOf(row.result)?.prs ?? [],
      })),
      needsYou: unanswered.filter((row) => row.runId === null || !chats.has(row.runId))
        .map(({ kind, issue, title, reason }) => ({ kind, issue, title, reason })),
      lessons: lessons.map((row): LessonKind => ({
        kind: row.kind,
        open: row.open,
        minutes: Math.round(row.minutes),
        tokens: row.tokens,
        detail: row.detail,
        runId: row.run_id,
      })),
      slow: slow.map((row): SlowStep => ({
        tool: row.tool,
        summary: row.summary ?? ``,
        sec: Math.round(row.sec),
      })),
      todayMicros: await spentToday(tx, now),
      limitsUsd: await readLimitsSum(db),
      // The pause a pass obeys: the own one with a live project, else the mirrored one.
      paused: await readPassPause(db),
      loadHolds,
      ...weeklyIdle.length ? { weeklyIdle } : {},
      followUps: followUps.map((row) => ({
        cause: row.cause,
        costMicros: row.cost_micros,
        waitMinutes: row.wait_minutes,
      })),
      parkedAtDeadline: parkedAtDeadline.map((row) => row.id),
    }
  })
}
