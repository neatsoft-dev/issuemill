/**
 * The shadow queue in Postgres: `queue_items`, `tick_decisions`, `queue_projects` and `queue_plan`
 * (`2026_12_16_0007_engine_queue.sql`), `tick_red_mains`,
 * `tick_parked_events`, `tick_plan_inputs` and `ci_red_heads`, and the blocker states of
 * `issue_links` (`2026_12_16_0035_issue_links.sql`). Plain queries, one per need; the tick
 * decides. Never writes an `engine_*` table: those belong to the mirror.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { RunMode } from "@domain/engine"
import { RunStatus } from "@server/engine-runs/run.ts"
import { STOP_TIMEOUT_SEC } from "@server/engine-runs/systemd-runner.ts"
import type { HeldPass } from "./load-hold.ts"
import {
  type CheckRule,
  type Diagnosis,
  LeadState,
  RedAct,
  type RedHeads,
  type Restarts,
} from "./merge-green.ts"
import type { PlanInput } from "./mirror.ts"
import { PLAN_MIN_GAP_MS, type PlanHashes, type PlanState } from "./plan.ts"
import {
  type Decision,
  DecisionKind,
  MAX_ATTEMPTS,
  type ParkedEvent,
  ParkedEventKind,
  type QueueItem,
  QueueStatus,
} from "./queue.ts"
import type { RedMain, StreakStep } from "./red-main.ts"
import type { BriefItem } from "./starter.ts"

/** Active rows and the last 30 days of terminal rows, lowest rank first. */
export async function readItems(
  tx: postgres.Sql | postgres.TransactionSql,
  now: Date,
): Promise<QueueItem[]> {
  const rows = await tx`SELECT * FROM queue_items
    WHERE status NOT IN (${QueueStatus.Done}, ${QueueStatus.Dropped})
       OR updated_at >= ${new Date(now.getTime() - TICK_KEEP_MS)}
    ORDER BY rank, issue`
  return rows.map(queueItem)
}

/**
 * Settlement clears run_id on success. A merge or release instead keeps its parked lead.
 * Take the latest lead across all names before checking its end, using runs_lead_by_issue.
 */
export async function completedLeads(sql: postgres.Sql, names: ReadonlyMap<string, string>) {
  return await sql<{ issue: string; ended: Date }[]>`
    SELECT issue, ended_at AS ended FROM (
      SELECT DISTINCT ON (ref) ref AS issue, lead.*
      FROM unnest(${[...names.keys()]}::text[], ${[...names.values()]}::text[]) AS names(alias, ref)
      CROSS JOIN LATERAL (
        SELECT id, status, started_at, ended_at FROM runs
        WHERE mode = ${RunMode.Lead} AND lower(issue) = lower(alias)
        ORDER BY started_at DESC, id DESC LIMIT 1
      ) lead
      ORDER BY ref, started_at DESC, id DESC
    ) latest
    WHERE ended_at IS NOT NULL AND (status = ${RunStatus.Done} OR
      (status = ${RunStatus.Parked} AND EXISTS (
        SELECT 1 FROM queue_items WHERE run_id = latest.id AND status = ${QueueStatus.Done}
      )))`
}

/**
 * A fresh assignment outlives the reopen pass. Its planned_at is later than the completed
 * lead, including one parked for a merge or release. An unfinished park keeps its run_id.
 */
export async function supersededHandoffs(sql: postgres.Sql, names: ReadonlyMap<string, string>) {
  return await sql<{ issue: string }[]>`
    SELECT DISTINCT ref AS issue
    FROM unnest(${[...names.keys()]}::text[], ${[...names.values()]}::text[]) AS names(alias, ref)
    JOIN queue_items q ON q.issue = ref
    WHERE EXISTS (
      SELECT 1 FROM runs r WHERE r.mode = ${RunMode.Lead} AND lower(r.issue) = lower(alias)
        AND r.status IN (${RunStatus.Done}, ${RunStatus.Parked})
        AND r.ended_at < q.planned_at AND r.id IS DISTINCT FROM q.run_id
    )`
}

/** A `queue_items` row, every column selected, as a {@link QueueItem}. */
export function queueItem(row: postgres.Row): QueueItem {
  return {
    id: row.id,
    issue: row.issue,
    project: row.project,
    title: row.title,
    source: row.source,
    rank: row.rank,
    status: row.status as QueueStatus,
    reason: row.reason,
    waitsOn: row.waits_on,
    waitingSince: row.waiting_since,
    exclusive: row.exclusive,
    updatedAt: row.updated_at,
    retryAt: row.status === QueueStatus.Queued ? row.lease_until ?? undefined : undefined,
    handoff: row.handoff,
    attempts: row.attempts,
    merges: row.merges,
    runId: row.run_id,
  }
}

/** The fields of `issue`'s queue row a lead run's brief names, or `null` when it has no row. */
export async function readBriefItem(sql: postgres.Sql, issue: string): Promise<BriefItem | null> {
  const [row] = await sql<BriefItem[]>`
    SELECT issue, title, source, reason, handoff FROM queue_items WHERE issue = ${issue}`
  return row ?? null
}

/**
 * Writes `item`, new or changed, as of `now`. A claim's `run_id` and `lease_until` stay out: only
 * {@link claimItem}, {@link giveBackItem}, {@link expireClaims} and `settle.ts` write them. So do
 * `attempts`, `merges` and `last_run_status`, which a run's end owns, and `handoff` and `watches`,
 * with one exception: a row saved as dropped, or queued again from dropped (`clearHandoff`), loses
 * both, as in the old engine for the handoff. A claimed row takes a plain update, because Postgres checks an upsert's proposed
 * row before it finds the conflict, and a claimed row without those two columns fails
 * `queue_items_claim_check`.
 */
export async function saveItem(
  tx: postgres.TransactionSql,
  item: QueueItem,
  now: Date,
  clearHandoff = false,
): Promise<void> {
  if (item.status === QueueStatus.Claimed) {
    await tx`
      UPDATE queue_items SET title = ${item.title}, source = ${item.source}, rank = ${item.rank},
        reason = ${item.reason}, waits_on = ${item.waitsOn}::text[], exclusive = ${item.exclusive},
        updated_at = ${now}
      WHERE issue = ${item.issue}`
    return
  }
  await tx`
    INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason, waits_on,
      exclusive, planned_at, updated_at)
    VALUES (${item.id}, ${item.issue}, ${item.project}, ${item.title}, ${item.source},
      ${item.rank}, ${item.status}, ${item.reason}, ${item.waitsOn}::text[], ${item.exclusive},
      ${now}, ${now})
    ON CONFLICT (issue) DO UPDATE SET title = excluded.title, source = excluded.source,
      rank = excluded.rank, status = excluded.status, reason = excluded.reason,
      waits_on = excluded.waits_on, exclusive = excluded.exclusive,
      handoff = CASE WHEN excluded.status = ${QueueStatus.Dropped}::int2 OR ${clearHandoff}::boolean
        THEN NULL ELSE queue_items.handoff END,
      watches = CASE WHEN excluded.status = ${QueueStatus.Dropped}::int2 OR ${clearHandoff}::boolean
        THEN NULL ELSE queue_items.watches END,
      updated_at = excluded.updated_at`
}

/** The line of a pass that left `issue`'s row as a later writer changed it. */
export const keptLine = (issue: string) => `kept ${issue} as it changed during the pass`

/**
 * The save step's write of `item`, as of `now`, the pass's start, for a carried hold and for each
 * changed row: the columns of {@link saveItem}, written only while the row is the version the pass
 * read. A row the pass read is updated only when its `updated_at` is still `item.updatedAt`, or
 * `now`, which every earlier write of the save step stamps (carried holds, alias moves and
 * landings; carry-over may also replace `item.updatedAt` with the old queue's time, so its save
 * passes the time read). A row another writer changed or deleted since stays
 * as that writer left it, and is never inserted again. An item new to the pass (`updatedAt` is
 * `null`) updates the row the pass itself inserted at `now`, else inserts one; a row another writer
 * made for that issue wins. Only a terminal row omitted by readItems can be reused, with the
 * new item's clean run state. Answers whether the row was saved.
 */
export async function saveUnlessChanged(
  tx: postgres.TransactionSql,
  item: QueueItem,
  now: Date,
  clearHandoff = false,
  reopened = false,
): Promise<boolean> {
  const claimed = item.status === QueueStatus.Claimed
  const clear = !claimed && (item.status === QueueStatus.Dropped || clearHandoff || reopened)
  const keepRetry = item.status === QueueStatus.Queued && !clearHandoff
  const updated = await tx`
    UPDATE queue_items SET title = ${item.title}, source = ${item.source}, rank = ${item.rank},
      status = CASE WHEN ${claimed}::boolean THEN status ELSE ${item.status}::int2 END,
      reason = ${item.reason}, waits_on = ${item.waitsOn}::text[],
      exclusive = ${item.exclusive},
      lease_until = CASE WHEN ${claimed}::boolean
        OR (${keepRetry}::boolean AND status = ${QueueStatus.Queued}::int2) THEN lease_until END,
      handoff = CASE WHEN ${clear}::boolean THEN NULL ELSE handoff END,
      watches = CASE WHEN ${clear}::boolean THEN NULL ELSE watches END, updated_at = ${now}
      ${
    reopened
      ? tx`, planned_at = ${now}, attempts = 0, run_id = NULL,
        last_run_status = NULL, merges = NULL, releases = NULL`
      : tx``
  }
    WHERE id = ${item.id} AND updated_at IN (${item.updatedAt ?? now}, ${now})
      AND (NOT ${reopened}::boolean OR status = ${QueueStatus.Done})`
  if (updated.count > 0) return true
  if (item.updatedAt !== null) return false
  const inserted = await tx`
    INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason, waits_on,
      exclusive, planned_at, updated_at)
    VALUES (${item.id}, ${item.issue}, ${item.project}, ${item.title}, ${item.source},
      ${item.rank}, ${item.status}, ${item.reason}, ${item.waitsOn}::text[],
      ${item.exclusive}, ${now}, ${now})
    ON CONFLICT (issue) DO UPDATE SET title = excluded.title, source = excluded.source,
      rank = excluded.rank, status = excluded.status, reason = excluded.reason,
      waits_on = excluded.waits_on, exclusive = excluded.exclusive, planned_at = excluded.planned_at,
      updated_at = excluded.updated_at, handoff = NULL, watches = NULL, merges = NULL,
      attempts = 0, run_id = NULL, lease_until = NULL, last_run_status = NULL
    WHERE queue_items.status IN (${QueueStatus.Done}, ${QueueStatus.Dropped})
      AND queue_items.updated_at < ${new Date(now.getTime() - TICK_KEEP_MS)}`
  return inserted.count > 0
}

/**
 * Claims `issue`'s queued row for the run `runId` until `leaseUntil`. One conditional update, so of
 * two starters only one wins. Answers whether this call claimed it.
 */
export async function claimItem(
  sql: postgres.Sql,
  issue: string,
  runId: string,
  leaseUntil: Date,
  now: Date,
): Promise<boolean> {
  const { count } = await sql`
    UPDATE queue_items SET status = ${QueueStatus.Claimed}, run_id = ${runId},
      lease_until = ${leaseUntil}, updated_at = ${now}
    WHERE issue = ${issue} AND status = ${QueueStatus.Queued}`
  return count === 1
}

/**
 * Queues again the row the run `runId` claimed, after that run failed to start. The row keeps its
 * `run_id`, so the tick still reads a lead's `in-progress` label on the issue as this item's own
 * claim; the next {@link claimItem} replaces it.
 */
export async function giveBackItem(sql: postgres.Sql, runId: string, now: Date): Promise<void> {
  await sql`
    UPDATE queue_items SET status = ${QueueStatus.Queued}, lease_until = NULL, updated_at = ${now}
    WHERE run_id = ${runId} AND status = ${QueueStatus.Claimed}`
}

/**
 * Records that the run `runId` continues the parked run `parkedId`; answers false when that run
 * was continued or ended already, so two starters never continue one run twice.
 */
export async function claimParked(
  sql: postgres.Sql,
  parkedId: string,
  runId: string,
  now: Date,
  pending = false,
): Promise<boolean> {
  const rows = await sql`
    INSERT INTO tick_parked_events (id, parked_id, kind, detail, at, pending_run_id)
    VALUES (${uuidV7()}, ${parkedId}, ${ParkedEventKind.Continued}, ${runId}, ${now},
      ${pending ? runId : null})
    ON CONFLICT (parked_id) WHERE kind IN (1, 3) DO NOTHING RETURNING id`
  return rows.length === 1
}

/**
 * Records `refs` as the planning input of `repo` at `now`, for the planning run about to start;
 * answers false when a start of `repo` was claimed less than {@link PLAN_MIN_GAP_MS} ago, so two
 * starters never start two planning runs on one input. The tick plans only after that gap anyway.
 */
export async function claimPlan(
  sql: postgres.Sql,
  repo: string,
  refs: readonly string[],
  now: Date,
): Promise<boolean> {
  const before = new Date(now.getTime() - PLAN_MIN_GAP_MS)
  const rows = await sql`
    INSERT INTO tick_plan_inputs (repo, refs, at) VALUES (${repo}, ${[...refs]}::text[], ${now})
    ON CONFLICT (repo) DO UPDATE SET refs = EXCLUDED.refs, at = EXCLUDED.at
     WHERE tick_plan_inputs.at <= ${before} RETURNING repo`
  return rows.length === 1
}

/** The planning input the starter last claimed for each repository (`tick_plan_inputs`). */
export async function readPlanInputs(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Map<string, PlanInput & { order: string[] | null }>> {
  const rows = await sql<{ repo: string; refs: string[]; at: Date; order: string[] | null }[]>`
    SELECT repo, refs, at, order_refs AS "order" FROM tick_plan_inputs`
  return new Map(
    rows.map(({ repo, refs, at, order }) => [repo, { at: at.toISOString(), refs, order }]),
  )
}

/** Records the refusals and closed issues the tick found on parked runs. */
export async function recordParked(
  tx: postgres.TransactionSql,
  events: readonly ParkedEvent[],
  now: Date,
): Promise<void> {
  for (const event of events) {
    await tx`
      INSERT INTO tick_parked_events (id, parked_id, kind, detail, at)
      VALUES (${uuidV7()}, ${event.parked}, ${event.kind}, ${event.detail}, ${now})
      ON CONFLICT (parked_id) WHERE kind IN (1, 3) DO NOTHING`
  }
}

/**
 * Counts one failed attempt on each claimed row whose lease has passed at `now` and whose run is
 * not running: the dispatcher died before the unit started, or the run ended and nothing took the
 * item further. The row is queued again, or blocked at {@link MAX_ATTEMPTS}. Either way it keeps
 * its `run_id`, so the tick still reads a lead's `in-progress` label on the issue as this item's own
 * claim, and its handoff. A claim with no row in `runs` counts as not running. A run that ended
 * less than {@link STOP_TIMEOUT_SEC} before `now` keeps its claim, so `settle-ended.ts` can settle
 * the item first. A claim another writer changes meanwhile is read again once that writer commits,
 * and left when it no longer matches. Answers the issues, sorted.
 */
export async function expireClaims(
  tx: postgres.TransactionSql,
  now: Date,
): Promise<string[]> {
  const endedBy = new Date(now.getTime() - STOP_TIMEOUT_SEC * 1000)
  const rows = await tx<{ issue: string }[]>`
    UPDATE queue_items q SET
      status = CASE WHEN q.attempts + 1 >= ${MAX_ATTEMPTS}::int2 THEN ${QueueStatus.Blocked}::int2
        ELSE ${QueueStatus.Queued}::int2 END,
      attempts = q.attempts + 1, reason = 'lease expired', lease_until = NULL, updated_at = ${now}
    WHERE q.status = ${QueueStatus.Claimed} AND q.lease_until <= ${now}
      AND NOT EXISTS (
        SELECT 1 FROM runs r WHERE r.id = q.run_id
          AND (r.status = ${RunStatus.Running} OR r.ended_at > ${endedBy})
      )
    RETURNING q.issue`
  return rows.map((row) => row.issue).sort()
}

/**
 * `decisions` without each refusal ({@link Decision.refusal}) whose project and reason a `skipped`
 * row already holds, so a plan the starter refuses on every pass is written once per reason while its row is kept. A
 * refusal is rare, so its one lookup per pass costs little.
 */
export async function unrecordedRefusals<T extends Pick<Decision, `project` | `reason`>>(
  sql: postgres.Sql | postgres.TransactionSql,
  decisions: readonly (T & { refusal?: true })[],
): Promise<T[]> {
  const kept: T[] = []
  for (const decision of decisions) {
    if (decision.refusal) {
      const [seen] = await sql`
        SELECT 1 FROM tick_decisions WHERE kind = ${DecisionKind.Skipped} AND issue IS NULL
          AND project IS NOT DISTINCT FROM ${decision.project} AND reason = ${decision.reason}
         LIMIT 1`
      if (seen) continue
    }
    kept.push(decision)
  }
  return kept
}

/**
 * Adds the rows worth keeping of one tick's decisions, in order, all at `now`, in one INSERT. A
 * `skipped` decision is a row only as a planning refusal ({@link unrecordedRefusals} reads it) or
 * of a shadow project, not in `live` (kept so its decisions can be read back); a live project's
 * skip, about every item of every pass, is no row.
 */
export async function insertDecisions(
  tx: postgres.TransactionSql,
  tickId: string,
  decisions: readonly Decision[],
  now: Date,
  live: ReadonlySet<string>,
): Promise<void> {
  const kept = decisions.filter((decision) =>
    decision.kind !== DecisionKind.Skipped || decision.refusal ||
    (decision.project !== null && !live.has(decision.project))
  )
  if (kept.length === 0) return
  await tx`INSERT INTO tick_decisions ${
    tx(kept.map((decision) => ({
      id: uuidV7(),
      tick_id: tickId,
      at: now,
      project: decision.project,
      issue: decision.issue,
      kind: decision.kind,
      reason: decision.reason,
      rank: decision.rank,
      waits_on: decision.waitsOn,
    })))
  }`
}

/**
 * Sets every `queue_items.skip_reason` to what one pass decided, in one UPDATE: the reason of the
 * item's first `skipped` decision; else NULL when the pass decided anything else about it (a start,
 * a drop); else, for a queued or waiting item the pass did not reach, the reason of its pass-wide
 * `stopped` decision. A stop before the queue read preserves the repository's last read failure.
 * A row whose value stays is not written, and `updated_at` never is, as
 * {@link saveUnlessChanged} guards on it. A live project's skip is no `tick_decisions` row
 * ({@link insertDecisions}), so this is where the last pass's reason is kept. It reads only rows
 * that are queued or waiting, that a decision names, or that hold a reason to clear. A `kept` row
 * (one a later writer changed, {@link keptLine}) is left out and keeps its last reason, as does
 * any other row changed during the pass: a row is written only while its `updated_at` is the one in
 * `versions` (row id → what the pass read) or `now`, the pass's start, which its own writes stamp,
 * and one the pass never read only while it is not newer than `now`.
 */
export async function recordSkips(
  tx: postgres.TransactionSql,
  decisions: readonly Decision[],
  kept: ReadonlySet<string>,
  versions: ReadonlyMap<string, Date | null>,
  now: Date,
  stoppedBeforeRead: boolean,
): Promise<void> {
  const about = decisions.filter((decision) => decision.issue !== null)
  const stop = decisions.find((decision) =>
    decision.kind === DecisionKind.Stopped && decision.project === null && decision.issue === null
  )
  await tx`
    WITH decided AS (
      SELECT DISTINCT ON (issue) issue, reason
      FROM unnest(${about.map((decision) => decision.issue)}::text[], ${
    about.map((decision) => decision.kind === DecisionKind.Skipped ? decision.reason : null)
  }::text[]) WITH ORDINALITY AS d(issue, reason, n)
      ORDER BY issue, reason IS NULL, n),
    read AS (
      SELECT * FROM unnest(${[...versions.keys()]}::uuid[], ${[
    ...versions.values(),
  ]}::timestamptz[])
        AS r(id, version))
    UPDATE queue_items i SET skip_reason = want.reason
    FROM (
      SELECT q.id, read.version, CASE WHEN decided.issue IS NOT NULL THEN decided.reason
        WHEN q.status IN (${QueueStatus.Queued}, ${QueueStatus.Waiting})
        THEN CASE WHEN ${stoppedBeforeRead} AND starts_with(q.skip_reason,
          'gh could not read ' || split_part(q.issue, '#', 1) || ': ')
          THEN q.skip_reason ELSE ${stop?.reason ?? null}::text END END AS reason
      FROM queue_items q LEFT JOIN decided ON decided.issue = q.issue
        LEFT JOIN read ON read.id = q.id
      WHERE q.issue <> ALL(${[...kept]}::text[]) AND (decided.issue IS NOT NULL
        OR q.skip_reason IS NOT NULL OR q.status IN (${QueueStatus.Queued}, ${QueueStatus.Waiting}))
    ) want
    WHERE want.id = i.id AND i.skip_reason IS DISTINCT FROM want.reason
      AND (i.updated_at = ${now} OR COALESCE(i.updated_at = want.version, i.updated_at < ${now}))`
}

/** How long the tick keeps inactive history in its working set. */
export const TICK_KEEP_MS = 30 * 86_400_000

/** One pass's summary: its start and end, every decision it made and why it stopped or held. */
export interface PassSummary {
  tickId: string
  open?: string[]
  startedAt: Date
  endedAt: Date
  decisions: readonly Pick<Decision, `kind` | `reason`>[]
  stop: string | null
  /** Why work would wait if no live lead started and live work remains in the saved queue. */
  idleReason: string
  /** The CI backlog the pass read; absent or `null` when it did not read it or the read failed. */
  ciPending?: number | null
  /** The backlog by repository, from the same read; absent or `null` as above. */
  ciPendingByRepo?: Record<string, number> | null
}

/**
 * Records a pass's summary row, its decisions counted by kind (the skipped ones too, though most
 * are no row), and deletes inactive history older than {@link TICK_KEEP_MS}.
 */
export async function recordPass(
  tx: postgres.TransactionSql,
  { tickId, startedAt, endedAt, decisions, stop, idleReason, open, ciPending, ciPendingByRepo }:
    PassSummary,
): Promise<void> {
  const before = new Date(startedAt.getTime() - TICK_KEEP_MS)
  await tx`DELETE FROM tick_decisions WHERE at < ${before}`
  await tx`DELETE FROM tick_passes WHERE started_at < ${before}`
  if (open) {
    await tx`DELETE FROM gate_adoptions WHERE adopted_at < ${before}
      AND pr <> ALL(${open}::text[])`
    // closeGoneRedActions needs every PR for an open action, even the last closed one.
    await tx`DELETE FROM ci_red_heads h WHERE at < ${before} AND pr <> ALL(${open}::text[])
      AND NOT EXISTS (SELECT 1 FROM runs r JOIN asks a ON a.source = 'run:' || r.id
        WHERE r.cause = 'red-ci' AND r.issue = h.item AND a.kind = 'action' AND a.closed_at IS NULL)`
  }
  // A parked run still needs its refusals and stop markers. A continuation can itself park,
  // so retain its chain back to the first parent even if intermediate runs have disappeared.
  await tx`WITH RECURSIVE needed(id) AS (
      SELECT id::text FROM engine_runs WHERE status = 'parked'
      UNION SELECT id::text FROM runs WHERE status IN (${RunStatus.Parked}, ${RunStatus.Running})
      UNION SELECT e.parked_id::text FROM tick_parked_events e JOIN needed n ON n.id = e.detail
        WHERE e.kind = ${ParkedEventKind.Continued}
    )
    DELETE FROM tick_parked_events WHERE at < ${before}
      AND parked_id::text NOT IN (SELECT id FROM needed)`
  const counts: Record<string, number> = {}
  const skipCounts: Record<string, number> = Object.create(null)
  for (const { kind, reason } of decisions) {
    counts[kind] = (counts[kind] ?? 0) + 1
    if (kind === DecisionKind.Skipped) skipCounts[reason] = (skipCounts[reason] ?? 0) + 1
  }
  // Use the saved rows, including any that another writer changed during the pass.
  const productive = counts[DecisionKind.Start] || counts[DecisionKind.Continue] ||
    counts[DecisionKind.Plan]
  await tx`
    INSERT INTO tick_passes (tick_id, started_at, duration_ms, counts, stop, ci_pending,
      ci_pending_by_repo, skip_counts, idle_reason)
    VALUES (${tickId}, ${startedAt}, ${endedAt.getTime() - startedAt.getTime()}, ${tx.json(counts)},
      ${stop}, ${ciPending ?? null}, ${ciPendingByRepo ? tx.json(ciPendingByRepo) : null},
      ${tx.json(skipCounts)}, CASE WHEN ${!productive} AND EXISTS (
        SELECT 1 FROM queue_items JOIN queue_projects USING (project)
        WHERE NOT shadow AND status IN (${QueueStatus.Queued}, ${QueueStatus.Waiting})
      ) THEN ${idleReason}::text END)`
}

/** Records a held pass and deletes the rows older than {@link TICK_KEEP_MS}. */
export async function recordLoadHold(
  tx: postgres.TransactionSql,
  tickId: string,
  { hold, letThrough }: HeldPass,
  now: Date,
): Promise<void> {
  await tx`DELETE FROM tick_load_holds WHERE at < ${new Date(now.getTime() - TICK_KEEP_MS)}`
  await tx`
    INSERT INTO tick_load_holds (tick_id, at, signal, value, lim, let_through)
    VALUES (${tickId}, ${now}, ${hold.signal}, ${hold.value}, ${hold.limit},
      ${letThrough.length > 0 ? tx.json(letThrough) : null})`
}

/** The red streaks the tick has already decided. */
export async function readRedStreaks(tx: postgres.TransactionSql): Promise<RedMain[]> {
  const rows = await tx<RedMain[]>`
    SELECT repo, pipeline, issue, live FROM tick_red_mains ORDER BY repo`
  return rows.map((row) => ({ ...row }))
}

/**
 * Writes the rows `step` changed and deletes the streaks that ended, each only over the row `read`
 * ({@link readRedStreaks}) holds: a row another process added, changed or deleted since stays as it
 * left it. `red_main_streaks`, the history, changes only for a row written or deleted here: a streak
 * opens with its first row and ends with its removal. A row's `since` is when it was written, and
 * again when its pipeline changes; a new fix issue on the same pipeline keeps it, as main has been
 * red all along. A Live takeover also invalidates the shadow pass's pending release decision.
 */
export async function saveRedStreaks(
  tx: postgres.TransactionSql,
  { write, remove }: Pick<StreakStep, `write` | `remove`>,
  read: readonly RedMain[],
): Promise<{ lines: string[]; taken: Set<string> }> {
  const before = new Map(read.map((main) => [main.repo, main]))
  const taken = new Set<string>()
  const lines: string[] = []
  const kept = (repo: string) =>
    lines.push(`kept the red main of ${repo} as it changed during the pass`)
  for (const { repo, pipeline, issue } of write) {
    const was = before.get(repo)
    const written = was
      ? await tx`
        UPDATE tick_red_mains SET pipeline = ${pipeline}, issue = ${issue},
          since = CASE WHEN pipeline = ${pipeline} THEN since ELSE now() END
         WHERE repo = ${repo} AND NOT live AND pipeline = ${was.pipeline}
           AND issue IS NOT DISTINCT FROM ${was.issue}`
      : await tx`
        INSERT INTO tick_red_mains (repo, pipeline, issue) VALUES (${repo}, ${pipeline}, ${issue})
        ON CONFLICT (repo) DO NOTHING`
    if (written.count === 0) {
      kept(repo)
      continue
    }
    await tx`
      INSERT INTO red_main_streaks (repo, pipeline, issue) VALUES (${repo}, ${pipeline}, ${issue})
      ON CONFLICT (repo) WHERE ended_at IS NULL DO UPDATE SET issue = excluded.issue`
  }
  for (const repo of remove) {
    // A repository `read` lacks has no pipeline to match, so nothing of it is deleted.
    const was = before.get(repo)
    const deleted = await tx`
      DELETE FROM tick_red_mains WHERE repo = ${repo} AND pipeline = ${was?.pipeline ?? null}
        AND NOT live AND issue IS NOT DISTINCT FROM ${was?.issue ?? null}`
    if (deleted.count > 0) {
      await tx`UPDATE red_main_streaks SET ended_at = now()
        WHERE repo = ${repo} AND ended_at IS NULL`
    } else {
      const [current] = await tx`SELECT live FROM tick_red_mains WHERE repo = ${repo}`
      if (current) kept(repo)
      if (current?.live) taken.add(repo.split(`/`)[1])
    }
  }
  return { lines, taken }
}

/** The last plan's hashes and time, or `null` before the first plan. */
export async function readPlan(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<PlanState | null> {
  const [row] =
    await sql`SELECT focus_hash, milestone_hash, urgent_hash, planned_at FROM queue_plan`
  return row
    ? {
      focus: row.focus_hash,
      milestone: row.milestone_hash,
      urgent: row.urgent_hash,
      plannedAt: row.planned_at,
    }
    : null
}

/** Records a plan made at `now` from `hashes`. */
export async function savePlan(
  tx: postgres.TransactionSql,
  hashes: PlanHashes,
  now: Date,
): Promise<void> {
  await tx`
    INSERT INTO queue_plan (id, focus_hash, milestone_hash, urgent_hash, planned_at)
    VALUES (1, ${hashes.focus}, ${hashes.milestone}, ${hashes.urgent}, ${now})
    ON CONFLICT (id) DO UPDATE SET focus_hash = excluded.focus_hash,
      milestone_hash = excluded.milestone_hash, urgent_hash = excluded.urgent_hash,
      planned_at = excluded.planned_at`
}

/** A lead run's record this old with no run row since it: the run never began. */
const LOST_START_MS = 5 * 60_000

/**
 * Merge on green's memory of red heads in `ci_red_heads`: a claim is one insert that only one of
 * two callers can win, so each act happens once per head. A lead run's record is taken again at
 * most once, which its own row (`RedAct.Retaken`) records, so a head gets two lead runs at most.
 * A record whose run never began ({@link LOST_START_MS}) used no attempt.
 */
export const redHeads = (sql: postgres.Sql, now: () => Date): RedHeads => ({
  async lead(pr, head, item, act = RedAct.Lead) {
    const [row] = await sql<{ at: Date; status: RunStatus | null }[]>`
      SELECT h.at, (SELECT status FROM runs
        WHERE issue = COALESCE(h.item, ${item}) AND mode = ${RunMode.Lead} AND started_at >= h.at
        ORDER BY started_at DESC, id DESC LIMIT 1) AS status
      FROM ci_red_heads h WHERE h.pr = ${pr} AND h.head = ${head} AND h.act = ${act}`
    if (!row) return LeadState.None
    if (row.status === null) {
      return now().getTime() - row.at.getTime() > LOST_START_MS ? LeadState.None : LeadState.Live
    }
    return row.status === RunStatus.Running ? LeadState.Live : LeadState.Ended
  },
  claim: (pr, head, act, item, batch) =>
    sql.begin(async (tx) => {
      // A lead run that ended, with any status, gives its head back once.
      if (act === RedAct.Lead) {
        await tx`DELETE FROM ci_red_heads h
          WHERE pr = ${pr} AND head = ${head} AND act = ${act}
          AND at < ${new Date(now().getTime() - LOST_START_MS)}
          AND NOT EXISTS (SELECT 1 FROM runs WHERE issue = COALESCE(h.item, ${item})
            AND mode = ${RunMode.Lead} AND started_at >= h.at)`
        const back = await tx`DELETE FROM ci_red_heads h
          WHERE pr = ${pr} AND head = ${head} AND act = ${act}
          AND NOT EXISTS (SELECT 1 FROM ci_red_heads
            WHERE pr = ${pr} AND head = ${head} AND act = ${RedAct.Retaken})
          AND (SELECT status FROM runs WHERE issue = COALESCE(h.item, ${item})
            AND mode = ${RunMode.Lead} AND started_at >= h.at ORDER BY started_at DESC LIMIT 1)
            <> ${RunStatus.Running}
          RETURNING act`
        if (back.length === 1) {
          await tx`INSERT INTO ci_red_heads (pr, head, act, at)
            VALUES (${pr}, ${head}, ${RedAct.Retaken}, ${now()})`
        }
      }
      const rows = await tx`INSERT INTO ci_red_heads (pr, head, act, at, item, restarts)
        VALUES (${pr}, ${head}, ${act}, ${now()}, ${item}, ${batch ? tx.json(batch) : null})
        ON CONFLICT DO NOTHING RETURNING act`
      return rows.length === 1
    }),
  async restarts(pr, head) {
    const [row] = await sql<{ restarts: Restarts | null }[]>`
      SELECT CASE WHEN ended_at IS NULL THEN restarts ELSE '{}'::jsonb END AS restarts
      FROM ci_red_heads
      WHERE pr = ${pr} AND head = ${head} AND act = ${RedAct.Restarted}`
    return row?.restarts
  },
  async restartRecord(pr, head) {
    const [row] = await sql<{ restarts: Restarts | null; at: Date; ended: boolean }[]>`
      SELECT restarts, at, ended_at IS NOT NULL AS ended
      FROM ci_red_heads
      WHERE pr = ${pr} AND head = ${head} AND act = ${RedAct.Restarted}`
    return row ?? null
  },
  advance: (pr, head, key, state) =>
    sql.begin(async (tx) => {
      const before = state === `sending` ? `pending` : `sending`
      const rows = await tx`UPDATE ci_red_heads SET restarts = restarts || ${
        tx.json({ [key]: state })
      }
        WHERE pr = ${pr} AND head = ${head} AND act = ${RedAct.Restarted}
        AND restarts ->> ${key}::text = ${before} AND ended_at IS NULL RETURNING item`
      if (!rows.length) return false
      if (state === `refused`) {
        await tx`INSERT INTO ci_red_heads (pr, head, act, at, item)
          VALUES (${pr}, ${head}, ${RedAct.Refused}, ${now()}, ${rows[0].item})
          ON CONFLICT DO NOTHING`
      }
      return true
    }),
  async has(pr, head, act) {
    const rows = await sql`SELECT 1 FROM ci_red_heads
      WHERE pr = ${pr} AND head = ${head} AND act = ${act}`
    return rows.length === 1
  },
  async release(pr, head, act) {
    await sql`DELETE FROM ci_red_heads WHERE pr = ${pr} AND head = ${head} AND act = ${act}`
  },
  async tally(pr, head, act) {
    const [row] = await sql<{ count: number; at: Date }[]>`INSERT INTO ci_red_heads
      (pr, head, act, at) VALUES (${pr}, ${head}, ${act}, ${now()})
      ON CONFLICT (pr, head, act) DO UPDATE SET count = ci_red_heads.count + 1
      RETURNING count, at`
    return { count: row.count, since: row.at }
  },
  async recordEnd(pr, head, green) {
    await sql`UPDATE ci_red_heads SET ended_at = ${now()}, green = ${green}
      WHERE pr = ${pr} AND head = ${head} AND act = ${RedAct.Restarted} AND ended_at IS NULL`
  },
})

/** The projects set off shadow mode; every other project is in it. */
export async function liveProjects(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Set<string>> {
  const rows = await sql<{ project: string }[]>`
    SELECT project FROM queue_projects WHERE NOT shadow`
  return new Set(rows.map((row) => row.project))
}

/** Merge on green's "awaits diagnosis" answer per PR, kept in `red_diagnoses` over restarts. */
export async function readDiagnoses(sql: postgres.Sql): Promise<Map<string, Diagnosis>> {
  const rows = await sql<{ pr: string; key: string; at: Date }[]>`
    SELECT pr, key, at FROM red_diagnoses`
  return new Map(rows.map(({ pr, key, at }) => [pr, { key, at: at.getTime() }]))
}

/**
 * Stores what a pass changed from `read` ({@link readDiagnoses}) to `diagnosed`, all of it or
 * nothing. A PR the pass left alone is not written, so it keeps what another pass stored meanwhile.
 */
export async function saveDiagnoses(
  sql: postgres.Sql,
  read: ReadonlyMap<string, Diagnosis>,
  diagnosed: ReadonlyMap<string, Diagnosis>,
): Promise<void> {
  const removed = [...read.keys()].filter((pr) => !diagnosed.has(pr))
  const rows = [...diagnosed].filter(([pr, { key, at }]) => {
    const before = read.get(pr)
    return before?.key !== key || before.at !== at
  }).map(([pr, { key, at }]) => ({ pr, key, at: new Date(at) }))
  if (!removed.length && !rows.length) return
  await sql.begin(async (tx) => {
    if (removed.length) await tx`DELETE FROM red_diagnoses WHERE pr IN ${tx(removed)}`
    if (rows.length) {
      await tx`INSERT INTO red_diagnoses ${tx(rows)}
        ON CONFLICT (pr) DO UPDATE SET key = excluded.key, at = excluded.at`
    }
  })
}

/** Projects registered for the queue or added to the project list. */
export async function registeredProjects(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Set<string>> {
  const rows = await sql<{ project: string }[]>`
    SELECT project FROM queue_projects UNION SELECT name FROM projects_added`
  return new Set(rows.map((row) => row.project))
}

/**
 * A queued merge can outlive its project settings. A removed row no longer permits a merge.
 */
export async function manualOnly(sql: postgres.Sql, project: string): Promise<boolean> {
  const [row] = await sql`SELECT manual_only FROM queue_projects WHERE project = ${project}`
  return row?.manual_only ?? true
}

/**
 * Each project's rule for the checks on a PR's head, from its `queue_projects` row. A project
 * without a row has none here, and merge on green gives it `NO_RULE`.
 */
export async function checkRules(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Map<string, CheckRule>> {
  const rows = await sql<({ project: string } & CheckRule)[]>`
    SELECT project, required_checks AS required, merge_without_ci AS "withoutCi",
           merge_on_green AS merging, merge_all AS "mergeAll", manual_only AS "manualOnly",
           restart_main AS "restartMain", reserve_files AS "reserveFiles",
           approval_checks AS approvals, trunk_check AS "trunkCheck"
      FROM queue_projects`
  return new Map(rows.map((row) => [row.project, {
    required: row.required,
    withoutCi: row.withoutCi,
    merging: row.merging,
    ...(row.mergeAll && { mergeAll: true }),
    ...(row.manualOnly && { manualOnly: true }),
    ...(row.restartMain && { restartMain: true }),
    ...(row.reserveFiles && { reserveFiles: true }),
    ...(row.approvals?.length && { approvals: row.approvals }),
    ...(row.trunkCheck && { trunkCheck: row.trunkCheck }),
  }]))
}

/**
 * The live projects whose old queue holds no pass has carried into `queue_items` yet, each with
 * its row's `updated_at`.
 */
export async function uncarriedProjects(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Map<string, Date>> {
  const rows = await sql<{ project: string; version: Date }[]>`
    SELECT project, updated_at AS version FROM queue_projects
    WHERE NOT shadow AND holds_carried_at IS NULL`
  return new Map(rows.map((row) => [row.project, row.version]))
}

/**
 * Records that `projects`' old queue holds were carried at `now`, so no later pass carries them. A
 * row changed since {@link uncarriedProjects} read it is left.
 */
export async function markHoldsCarried(
  sql: postgres.Sql | postgres.TransactionSql,
  projects: ReadonlyMap<string, Date>,
  now: Date,
): Promise<void> {
  for (const [project, version] of projects) {
    await sql`UPDATE queue_projects SET holds_carried_at = ${now}
      WHERE project = ${project} AND holds_carried_at IS NULL AND updated_at = ${version}`
  }
}

/**
 * Runs `work` while it holds the tick's lock, or answers `null` when another tick holds it, so two
 * ticks never build the queue at once. A session lock on a connection of its own: it is held across
 * the GitHub calls, outside any transaction. The key names the schema: an advisory lock spans the
 * database, and parallel integration tests each run a tick in a schema of their own. A failed unlock
 * gives `log` one line and leaves `work`'s result or error as it is.
 */
export async function withTickLock<T>(
  sql: postgres.Sql,
  work: () => Promise<T>,
  log: (line: string) => void,
): Promise<T | null> {
  const lock = await sql.reserve()
  try {
    const [{ locked }] = await lock<{ locked: boolean }[]>`
      SELECT pg_try_advisory_lock(hashtext('engine-queue-tick:' || current_schema())) AS locked`
    if (!locked) return null
    try {
      return await work()
    } finally {
      try {
        await lock`SELECT pg_advisory_unlock(hashtext('engine-queue-tick:' || current_schema()))`
      } catch (error) {
        // A throw here would replace the outcome of `work`; the lock is freed with its session.
        const message = error instanceof Error ? error.message : String(error)
        log(`could not release the tick's lock: ${message.slice(0, 300)}`)
      }
    }
  } finally {
    lock.release()
  }
}

/** The longest blocker title {@link saveBlockerStates} records: GitHub's own limit is 256. */
export const BLOCKER_TITLE_MAX = 300

/**
 * How old the `at` of an open `related` link gets before {@link saveBlockerStates} moves it although
 * nothing else changed. {@link readRelatedTargets} reads the oldest first, so a link just read must
 * get younger than the ones still to read, or a pass would read the same ones for good.
 */
export const RELATED_AT_MS = 10 * 60_000

/**
 * The other issue of every open `related` link in `issue_links`, at most `limit`, the one recorded
 * longest ago first, so {@link refreshBlockers} in `build.ts` reads their states too.
 */
export async function readRelatedTargets(
  sql: postgres.Sql | postgres.TransactionSql,
  limit: number,
): Promise<string[]> {
  const rows = await sql<{ ref: string }[]>`
    SELECT min(to_issue) AS ref FROM issue_links WHERE kind = 'related' AND open
     GROUP BY lower(to_issue) ORDER BY min(at), lower(to_issue) LIMIT ${limit}`
  return rows.map((row) => row.ref)
}

/** One `issue_links` row as a pass read it: its lower-cased pair, kind, state and `at`. */
export interface LinkVersion {
  from: string
  to: string
  kind: string
  open: boolean
  at: Date
}

/** Every issue link's {@link LinkVersion}, which {@link saveBlockerStates} writes over. */
export async function readLinkVersions(tx: postgres.TransactionSql): Promise<LinkVersion[]> {
  const rows = await tx<LinkVersion[]>`
    SELECT lower(from_issue) AS from, lower(to_issue) AS to, kind, open, at FROM issue_links`
  return rows.map((row) => ({ ...row }))
}

/**
 * Records this tick's blocker `states` (lower-cased ref → state, {@link refreshBlockers} in
 * `build.ts`) in `issue_links` at `now`: every recorded link to a refreshed issue, "blocked by" or
 * "related", takes its state, and each of `waiting`'s links to one is recorded, so the report and
 * the run page read it with no GitHub call of their own. A ref `states` lacks keeps what was
 * recorded. A link that already says the same is neither written nor locked, so its `at` is when it
 * last changed; only an open "related" link's moves again once {@link RELATED_AT_MS} old. A link is
 * written only while its `at` is the one in `read` ({@link readLinkVersions}): one another process
 * (`saveIssueLink` in `engine-runs/store.ts`) wrote or added since the pass read stays as it wrote
 * it. Answers one line per write left.
 */
export async function saveBlockerStates(
  tx: postgres.TransactionSql,
  waiting: readonly Pick<QueueItem, `issue` | `waitsOn`>[],
  states: ReadonlyMap<string, { open: boolean; title: string | null }>,
  read: readonly LinkVersion[],
  now: Date,
): Promise<string[]> {
  const recorded = waiting.flatMap((item) =>
    item.waitsOn.flatMap((ref) => {
      const state = states.get(ref.toLowerCase())
      const title = state?.title?.slice(0, BLOCKER_TITLE_MAX) ?? null
      return state ? [{ from: item.issue, ref, open: state.open, title }] : []
    })
  )
  const readAt = new Map(read.map((link) => [`${link.from} ${link.to} ${link.kind}`, link.at]))
  // Before the update below, which moves `at` and would have the upsert refuse the pass's own write.
  for (const { from, ref, open, title } of recorded) {
    const at = readAt.get(`${from} ${ref} blocked_by`.toLowerCase()) ?? null
    // An upsert locks the row it conflicts with, which is a write too, so ask first.
    await tx`
      INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
      SELECT ${from}, ${ref}, 'blocked_by', ${open}, ${title}, ${now}
       WHERE NOT EXISTS (SELECT 1 FROM issue_links
         WHERE lower(from_issue) = lower(${from}) AND lower(to_issue) = lower(${ref})
           AND kind = 'blocked_by' AND open = ${open}
           AND title IS NOT DISTINCT FROM COALESCE(${title}, title))
      ON CONFLICT (lower(from_issue), lower(to_issue), kind) DO UPDATE
      SET open = EXCLUDED.open, title = COALESCE(EXCLUDED.title, issue_links.title),
        at = EXCLUDED.at
      WHERE issue_links.at = ${at}`
  }
  const stale = new Date(now.getTime() - RELATED_AT_MS)
  const readTo = Map.groupBy(read, (link) => link.to)
  for (const [ref, state] of states) {
    await tx`UPDATE issue_links SET open = ${state.open}, at = ${now}
      FROM jsonb_to_recordset(${tx.json((readTo.get(ref) ?? []) as never)})
        AS was("from" text, kind text, at timestamptz)
      WHERE lower(to_issue) = ${ref} AND lower(from_issue) = was."from"
        AND issue_links.kind = was.kind AND issue_links.at = was.at AND (open <> ${state.open}
          OR (issue_links.kind = 'related' AND open AND issue_links.at <= ${stale}))`
  }
  const left = await tx<
    { from: string; to: string; kind: string; open: boolean; title: string }[]
  >`
    SELECT lower(from_issue) AS from, lower(to_issue) AS to, kind, open, title FROM issue_links
     WHERE lower(to_issue) = ANY(${[...states.keys()]}::text[])`
  return [
    ...[...states].filter(([ref, state]) =>
      left.some((link) => link.to === ref && link.open !== state.open)
    ).map(([ref]) => `kept the links to ${ref} as one changed during the pass`),
    ...recorded.filter(({ from, ref, open, title }) =>
      left.some((link) =>
        link.kind === `blocked_by` && link.from === from.toLowerCase() &&
        link.to === ref.toLowerCase() &&
        (link.open !== open || (title !== null && link.title !== title))
      )
    ).map(({ from, ref }) => `kept the link ${from} → ${ref} as it changed during the pass`),
  ]
}
