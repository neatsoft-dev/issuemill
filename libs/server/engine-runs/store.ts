/**
 * The engine's runs in Postgres: the `runs` and `run_events` tables
 * (`2026_12_16_0006_engine_runs.sql`), and the `issue_links` a run writes
 * (`2026_12_16_0035_issue_links.sql`). Plain queries, one per need; the lifecycle decides.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { waitsOnOwner } from "@server/engine-asks/ask.ts"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { readable } from "@server/engine-import/+lib.ts"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import type { RunOutcome } from "./answer.ts"
import type { Estimate } from "./cost.ts"
import { DEFAULT_ACCOUNT, isRepo, OLD_REPO, Provider, type RunMode, RunPlace } from "@domain/engine"
import { runProject } from "./harness.ts"
import { type Run, RunEventKind, RunStatus } from "./run.ts"
import { ACTIVITY_MAX, type StreamState, toStreamState } from "./stream.ts"
import { QuotaSource } from "./quota-history.ts"
import { saveUsage, type UsageReading } from "./usage.ts"

/** The longest event detail kept: a brief's start or an error, never a whole file. */
export const DETAIL_MAX = 500

/** Event rows per insert, well under Postgres's 65,535 parameters a statement. */
const EVENT_ROWS = 1000

const nullableNumber = (value: unknown) => value === null ? null : Number(value)

function toRun(row: postgres.Row): Run {
  return {
    id: row.id,
    name: row.name,
    mode: row.mode as RunMode,
    model: row.model,
    effort: row.effort,
    cwd: row.cwd,
    deadlineSec: row.deadline_sec,
    budgetMicros: Number(row.budget_micros),
    maxTurns: row.max_turns,
    allow: row.allow,
    issue: row.issue,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    status: row.status as RunStatus,
    activity: row.activity,
    costMicros: nullableNumber(row.cost_micros),
    turns: row.turns,
    result: row.result,
    account: row.account,
    resumeId: row.resume_id ?? null,
    provider: (row.provider ?? Provider.Claude) as Provider,
    workerNode: row.worker_node ?? null,
    place: (row.place ?? RunPlace.Local) as RunPlace,
    cloudBranch: row.cloud_branch ?? null,
    cloudSession: row.cloud_session ?? null,
  }
}

/** A competing launch took the room this lead expected. */
export class NoLeadRoom extends Error {}

/** The run's account is no longer the one its group's pool gives it. */
export class PlacedElsewhere extends Error {}

export interface RunAdmission {
  /** It finishes work already begun (`runs.finishing`). */
  finishing?: boolean
  /** Trusted callers only. Read only through the supplied tx. The launch lock covers the check
   * and the insert through commit. */
  hasRoom?: (tx: postgres.TransactionSql, account: string) => Promise<boolean>
}

/**
 * Adds a run, `running` from `run.startedAt`. Answers false, adding nothing, when it is a lead run
 * on an issue another running lead holds (`runs_one_lead_per_issue`); any other error throws.
 * The load hold counts finishing and red-main slots separately until the run ends. An added
 * run announces the change (`announceEngineChange`) at its commit. `stillPlaced` checks the
 * run's account in the same transaction, after the lead room: false adds nothing and throws
 * {@link PlacedElsewhere}.
 */
export async function insertRun(
  sql: postgres.Sql,
  run: Run,
  { finishing = false, hasRoom }: RunAdmission = {},
  stillPlaced?: (tx: postgres.TransactionSql) => Promise<boolean>,
): Promise<boolean> {
  return await sql.begin(`isolation level read committed`, async (tx) => {
    const account = run.account ?? DEFAULT_ACCOUNT
    if (hasRoom) {
      // A separate statement after the wait sees the previous launch's committed insert.
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('engine-lead-room', 0))`
      if (!await hasRoom(tx, account)) throw new NoLeadRoom()
    }
    if (stillPlaced && !await stillPlaced(tx)) throw new PlacedElsewhere()
    const added = await tx`
    INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros, max_turns,
      allow, issue, started_at, status, cause, account, finishing, resume_id, provider,
      worker_node, place, cloud_branch, cloud_session)
    VALUES (${run.id}, ${run.name}, ${run.mode}, ${run.model}, ${run.effort}, ${run.cwd},
      ${run.deadlineSec}, ${run.budgetMicros}, ${run.maxTurns}, ${run.allow}::text[],
      ${run.issue}, ${run.startedAt}, ${RunStatus.Running}, ${run.cause ?? null},
      ${account}, ${finishing}, ${run.resumeId},
      ${run.provider ?? Provider.Claude}, ${run.workerNode ?? null},
      ${run.place ?? RunPlace.Local}, ${run.cloudBranch ?? null}, ${run.cloudSession ?? null})
    ON CONFLICT (issue) WHERE status = 1 AND mode = 3 AND issue IS NOT NULL DO NOTHING`
    await announceEngineChange(tx, added.count)
    return added.count === 1
  })
}

/** One run, or null. */
export async function getRun(
  sql: postgres.Sql | postgres.TransactionSql,
  id: string,
): Promise<Run | null> {
  const [row] = await sql`SELECT * FROM runs WHERE id = ${id}`
  return row ? toRun(row) : null
}

/** The runs marked running, oldest first. */
export async function runningRuns(sql: postgres.Sql): Promise<Run[]> {
  const rows = await sql`SELECT * FROM runs WHERE status = ${RunStatus.Running} ORDER BY started_at`
  return rows.map(toRun)
}

/** Records one event of run `id`; `detail` is cut to {@link DETAIL_MAX}. */
export async function addEvent(
  sql: postgres.Sql | postgres.TransactionSql,
  id: string,
  kind: RunEventKind,
  detail: string,
  at: Date,
): Promise<void> {
  await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
    VALUES (${uuidV7()}, ${id}, ${at}, ${kind}, ${detail.slice(0, DETAIL_MAX)})`
}

/** The first key of the per-project file reservation lock; the second hashes the project name. */
const RESERVE_LOCK = 4_900_229

/** How long one file reservation stays active without renewal (2 hours). */
export const RESERVE_TTL_MS = 2 * 60 * 60 * 1000

/** An active reservation held by another running run on the same path. */
export interface ReservationWarning {
  path: string
  runId: string
  issue: string | null
  branch: string
}

/** What {@link reserveFiles} came to. */
export type ReserveFilesOutcome =
  | { outcome: `no_running_run` }
  | { outcome: `off`; project: string }
  | { outcome: `reserved`; expiresAt: Date; warnings: ReservationWarning[] }

/**
 * Reserves `paths` for running run `runId` on `branch` for {@link RESERVE_TTL_MS}. When the
 * run's project has `reserve_files` off (or no row), saves nothing and answers `off`. Otherwise
 * takes a per-project advisory lock, inserts or renews each path's open row, and returns advisory
 * warnings for other running runs holding active reservations on the same paths.
 */
export async function reserveFiles(
  sql: postgres.Sql,
  runId: string,
  branch: string,
  paths: readonly string[],
  now: Date,
): Promise<ReserveFilesOutcome> {
  return await sql.begin(async (tx) => {
    const [run] = await tx<
      { id: string; status: number; issue: string | null; cwd: string }[]
    >`SELECT id, status, issue, cwd FROM runs WHERE id = ${runId}`
    if (!run || run.status !== RunStatus.Running) return { outcome: `no_running_run` }
    const slug = run.issue?.split(`#`)[0] ?? runProject(null, run.cwd)
    const shortName = (isRepo(slug) ? OLD_REPO : slug).split(`/`).at(-1)!.toLowerCase()
    const [project] = await tx<{ project: string; reserve_files: boolean }[]>`
      SELECT project, reserve_files FROM queue_projects WHERE lower(project) = ${shortName}`
    if (!project || !project.reserve_files) {
      return { outcome: `off`, project: project?.project ?? shortName }
    }
    await tx`SELECT pg_advisory_xact_lock(${RESERVE_LOCK}, hashtext(${project.project}))`
    const expiresAt = new Date(now.getTime() + RESERVE_TTL_MS)
    const warnings: ReservationWarning[] = []
    for (const path of paths) {
      const others = await tx<
        { run_id: string; branch: string; reserved_at: Date; issue: string | null }[]
      >`SELECT fr.run_id, fr.branch, fr.reserved_at, r.issue
          FROM file_reservations fr
          JOIN runs r ON r.id = fr.run_id
         WHERE fr.project = ${project.project} AND fr.path = ${path}
           AND fr.run_id <> ${runId}
           AND fr.landed_commit IS NULL
           AND fr.expires_at > ${now}
           AND r.status = ${RunStatus.Running}
         ORDER BY fr.reserved_at ASC, fr.id ASC`
      const [existing] = await tx<
        { id: string; reserved_at: Date | null; expires_at: Date | null }[]
      >`SELECT id, reserved_at, expires_at FROM file_reservations
         WHERE run_id = ${runId} AND path = ${path} AND landed_commit IS NULL`
      let warned: readonly {
        run_id: string
        branch: string
        reserved_at: Date
        issue: string | null
      }[] = []
      if (!existing) {
        await tx`
          INSERT INTO file_reservations
            (id, run_id, project, branch, path, reserved_at, expires_at, warned_of)
          VALUES (${uuidV7()}, ${runId}, ${project.project}, ${branch}, ${path}, ${now},
                  ${expiresAt}, ${others[0]?.run_id ?? null})`
        warned = others
      } else if (existing.expires_at !== null && existing.expires_at > now) {
        await tx`
          UPDATE file_reservations
             SET branch = ${branch}, expires_at = ${expiresAt}
           WHERE id = ${existing.id}`
        warned = existing.reserved_at === null
          ? others
          : others.filter((other) => other.reserved_at < existing.reserved_at!)
      } else if (others.length > 0) {
        await tx`
          UPDATE file_reservations
             SET branch = ${branch}, reserved_at = ${now}, expires_at = ${expiresAt},
                 warned_of = ${others[0].run_id}
           WHERE id = ${existing.id}`
        warned = others
      } else {
        await tx`
          UPDATE file_reservations
             SET branch = ${branch}, expires_at = ${expiresAt}
           WHERE id = ${existing.id}`
      }
      for (const other of warned) {
        warnings.push({ path, runId: other.run_id, issue: other.issue, branch: other.branch })
      }
    }
    return { outcome: `reserved`, expiresAt, warnings }
  })
}

/**
 * Records in `issue_links` that `from` is blocked by `to` (or, with `kind` `related`, only related
 * to it), with `to`'s state and title as GitHub gave them at `at`. A link already recorded, in any
 * letter case, takes the new state.
 */
export async function saveIssueLink(
  sql: postgres.Sql,
  from: string,
  to: string,
  blocker: { open: boolean; title: string | null },
  at: Date,
  kind: `blocked_by` | `related` = `blocked_by`,
): Promise<void> {
  await sql`
    INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
    VALUES (${from}, ${to}, ${kind}, ${blocker.open}, ${blocker.title}, ${at})
    ON CONFLICT (lower(from_issue), lower(to_issue), kind) DO UPDATE
    SET open = EXCLUDED.open, title = EXCLUDED.title, at = EXCLUDED.at`
}

/**
 * Records that run `runId` found the blocked item `issue` done (docs/queue-review.md, "Recorded
 * evidence"), against the item's current `reason`, in the item's own spelling. A second record of
 * the same block before the tick applies the first keeps the first. Answers `no run` or
 * `not blocked`, and stores nothing, when no run has that id or the issue has no blocked item, and
 * `waits on owner` while the item's run owes an ask write or has an open decision or injection.
 */
export async function saveEvidence(
  sql: postgres.Sql,
  runId: string,
  issue: string,
  evidence: string,
  at: Date,
): Promise<`recorded` | `no run` | `not blocked` | `waits on owner`> {
  return await sql.begin(async (tx) => {
    const [run] = await tx`SELECT 1 FROM runs WHERE id = ${runId}`
    if (!run) return `no run`
    const [item] = await tx<{ issue: string; reason: string | null; waits: boolean }[]>`
      SELECT q.issue, q.reason, ${waitsOnOwner(tx)} AS waits FROM queue_items q
      WHERE lower(q.issue) = lower(${issue}) AND q.status = ${QueueStatus.Blocked}`
    if (!item) return `not blocked`
    if (item.waits) return `waits on owner`
    await tx`INSERT INTO queue_evidence (id, issue, run_id, reason, evidence, created_at)
      VALUES (${uuidV7()}, ${item.issue}, ${runId}, ${item.reason}, ${evidence}, ${at})
      ON CONFLICT (lower(issue), COALESCE(reason, '')) WHERE applied_at IS NULL DO NOTHING`
    return `recorded`
  })
}

/**
 * Records the note `text` of run `id` as an event and as the run's activity, each cut to its limit.
 * A saved note announces the change (`announceEngineChange`) at its commit. Answers false, and
 * saves and announces nothing, when no run has that id.
 */
export async function saveNote(
  sql: postgres.Sql,
  id: string,
  text: string,
  at: Date,
): Promise<boolean> {
  return await sql.begin(async (tx) => {
    const run = await tx`UPDATE runs SET activity = ${text.slice(0, ACTIVITY_MAX)} WHERE id = ${id}`
    if (run.count !== 1) return false
    await tx`INSERT INTO run_events (id, run_id, at, kind, detail)
      VALUES (${uuidV7()}, ${id}, ${at}, ${RunEventKind.Note}, ${text.slice(0, DETAIL_MAX)})`
    await announceEngineChange(tx, run.count)
    return true
  })
}

/** The latest event of `kind` of run `id`, or null. */
export async function lastEvent(
  sql: postgres.Sql,
  id: string,
  kind: RunEventKind,
): Promise<{ at: Date; detail: string } | null> {
  const [row] = await sql`SELECT at, detail FROM run_events
    WHERE run_id = ${id} AND kind = ${kind} ORDER BY id DESC LIMIT 1`
  return row ? { at: row.at, detail: row.detail } : null
}

/** Run `id`'s events, oldest first. */
export async function runEvents(
  sql: postgres.Sql,
  id: string,
): Promise<{ at: Date; kind: RunEventKind; detail: string }[]> {
  const rows = await sql`SELECT at, kind, detail FROM run_events WHERE run_id = ${id} ORDER BY id`
  return rows.map((row) => ({ at: row.at, kind: row.kind, detail: row.detail }))
}

/** Where the engine stands in a run's `events.jsonl`. */
export interface IngestState {
  offset: number
  estimate: Estimate
  /** What the reader's last batch left; null at the start or when the saved value is malformed. */
  stream: StreamState | null
}

/**
 * The read position, cost estimate and reader state of run `id`, or null when there is no such run.
 */
export async function ingestState(sql: postgres.Sql, id: string): Promise<IngestState | null> {
  const [row] = await sql`SELECT events_offset, estimate_micros, estimate_recent, stream_state
    FROM runs WHERE id = ${id}`
  if (!row) return null
  return {
    offset: Number(row.events_offset),
    estimate: { micros: Number(row.estimate_micros), recent: row.estimate_recent },
    stream: toStreamState(row.stream_state),
  }
}

/** What one read of `events.jsonl` adds. */
export interface IngestStep {
  /** The offset the read started at; the step is dropped when another read moved it. */
  from: number
  to: number
  estimate: Estimate
  tools: string[]
  activity: string | null
  outcome: RunOutcome | null
  /** The run's account's usage in the chosen `rate_limit_event`, and its event time if dated. */
  limits: UsageReading | null
  limitsAt?: Date | null
  /** The reader's state after the read, for the next one. */
  stream: StreamState | null
  at: Date
}

/**
 * Saves one read in one transaction: its tool events, the activity, the result event, the new
 * offset, estimate and reader state, and its usage reading as the run's account's (`saveUsage`).
 * The activity, tool details, result, call ids and reader state come from the run's own output, so
 * they are saved through `readable`: Postgres refuses the whole save over one NUL or, in JSON, half
 * a surrogate pair. A saved read announces the change (`announceEngineChange`) at its commit.
 * Answers false, and saves and announces nothing, when the offset is no longer `step.from`.
 */
export async function saveIngest(
  sql: postgres.Sql,
  id: string,
  step: IngestStep,
): Promise<boolean> {
  return await sql.begin(async (tx) => {
    const moved = await tx`
      UPDATE runs SET events_offset = ${step.to}, estimate_micros = ${step.estimate.micros},
        estimate_recent = ${tx.json(readable(step.estimate.recent))},
        activity = COALESCE(${readable(step.activity)}, activity),
        stream_state = ${step.stream ? tx.json(readable({ ...step.stream })) : null}
      WHERE id = ${id} AND events_offset = ${step.from}
      RETURNING account`
    if (moved.count !== 1) return false
    await announceEngineChange(tx, moved.count)
    if (step.limits) {
      const limitsAt = step.limitsAt instanceof Date && Number.isFinite(step.limitsAt.getTime())
        ? step.limitsAt
        : null
      await saveUsage(
        tx,
        moved[0].account,
        step.limits,
        limitsAt ?? step.at,
        QuotaSource.RunStream,
        undefined,
        undefined,
        limitsAt !== null,
      )
    }
    if (step.outcome) {
      await tx`UPDATE runs SET cost_micros = ${step.outcome.costMicros},
        turns = ${step.outcome.turns}, result = ${
        tx.json(readable(step.outcome.result) as postgres.JSONValue)
      }
        WHERE id = ${id}`
    }
    for (let start = 0; start < step.tools.length; start += EVENT_ROWS) {
      const rows = step.tools.slice(start, start + EVENT_ROWS).map((detail) => ({
        id: uuidV7(),
        run_id: id,
        at: step.at,
        kind: RunEventKind.Tool,
        detail: readable(detail.slice(0, DETAIL_MAX)),
      }))
      await tx`INSERT INTO run_events ${tx(rows)}`
    }
    return true
  })
}

/**
 * Ends run `id` with `status` and, when given, its cost (`null` included); without one, the cost
 * stored already stays, else the stored estimate becomes it. Only a running run changes, so a
 * second call leaves the first one's answer; answers whether this call ended it. The call that ends
 * it announces the change (`announceEngineChange`), so an open page shows the run's end and its
 * answer, which the final ingest saved just before, without a reload. `more` adds the call's own
 * writes to the same transaction, only when this call ended the run.
 */
export async function closeRun(
  sql: postgres.Sql,
  id: string,
  status: RunStatus,
  at: Date,
  costMicros?: number | null,
  more?: (tx: postgres.TransactionSql) => Promise<void>,
): Promise<boolean> {
  const cost = costMicros === undefined
    ? sql`COALESCE(cost_micros, NULLIF(estimate_micros, 0))`
    : sql`${costMicros}`
  return await sql.begin(async (tx) => {
    const done = await tx`UPDATE runs SET status = ${status}, ended_at = ${at},
      cost_micros = ${cost} WHERE id = ${id} AND status = ${RunStatus.Running}`
    if (done.count === 1) await more?.(tx)
    await announceEngineChange(tx, done.count)
    return done.count === 1
  })
}

/**
 * The newest runs first that `keep` keeps, at most `limit`. Runs are read `page` at a time, newest
 * first, until `limit` are kept or the table ends, so the runs `keep` drops never crowd out older
 * ones it keeps. At worst, when it keeps fewer than `limit`, it reads the whole table, a page at a
 * time.
 */
export async function recentRunsWhere(
  sql: postgres.Sql,
  limit: number,
  keep: (run: Run) => boolean,
  page = 200,
): Promise<Run[]> {
  const kept: Run[] = []
  let last: Run | null = null
  while (kept.length < limit) {
    const after = last === null
      ? sql``
      : sql`WHERE (started_at, id) < (${last.startedAt}, ${last.id})`
    const rows: Run[] = (await sql`SELECT * FROM runs ${after}
      ORDER BY started_at DESC, id DESC LIMIT ${page}`).map(toRun)
    kept.push(...rows.filter(keep))
    if (rows.length < page) break
    last = rows[rows.length - 1]
  }
  return kept.slice(0, limit)
}
