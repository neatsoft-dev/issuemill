/**
 * How a run's end moves the queue item it claimed (docs/queue-claims.md, "Claims"), ported from the
 * old engine's `settleItem` (`src/agent-run.ts`). {@link settlement} decides from the run and the
 * facts; {@link settleRun} reads those facts and applies the decision in one conditional update, so
 * a second call changes nothing. A waiting run's issues in the owner's repositories are linked on
 * GitHub as blocking its item first ({@link SettleDeps.github}). A run's answer is model-written:
 * every field is checked and capped here before it is stored.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { readRunResult, RunMode } from "@domain/engine"
import { install, isOwnRef } from "@server/engine-settings/install.ts"
import { type Run, RunEventKind, RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { addEvent, saveIssueLink, saveNote } from "@server/engine-runs/store.ts"
import { STOP_TIMEOUT_SEC } from "@server/engine-runs/systemd-runner.ts"
import { handoffWith } from "./answered.ts"
import { applyPlan } from "./apply-plan.ts"
import type { GitHub } from "./github.ts"
import { afterAttempt, MAX_ATTEMPTS, QueueStatus, type RunMerge } from "./queue.ts"
import { issueRefs, startDateHold, TEXT_MAX, waitRefs } from "./refs.ts"
import type { Rescued } from "./rescue.ts"
import { pipelineAddress, pipelineUrl, type PipelineWatch } from "./wakes.ts"

/** The reason of an item whose run its provider refused. */
export const LIMITED_REASON = `refused by its provider (usage limit or sign-in), no attempt spent`

/** The most merges kept from one run's answer. */
export const RUN_MERGES_MAX = 20

/** The longest pull request reference read from a run's answer. */
const PR_MAX = 240

/** An issue or pull request, `owner/repo#n`; {@link isOwnRef} says whether it is the owner's. */
const REF = /^[\w.-]+\/[\w.-]+#\d+$/
const HEAD = /^[0-9a-f]{40}$/
const LEVELS: readonly unknown[] = [`major`, `minor`, `patch`]

/**
 * The `merge` entries of a run's answer that name a `<owner>/` pull request and a full commit, at most
 * {@link RUN_MERGES_MAX}; anything else is dropped, so an answer never asks to merge in anyone
 * else's repository. A blank `after` and an unknown `release` are left out of the entry.
 */
export function parseMerges(raw: unknown): RunMerge[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    const { pr, head, after, release } = (entry ?? {}) as Record<string, unknown>
    if (typeof pr !== `string` || pr.length > PR_MAX || !REF.test(pr) || !isOwnRef(pr)) return []
    if (typeof head !== `string` || !HEAD.test(head)) return []
    return [{
      pr,
      head,
      ...(typeof after === `string` && after.trim() ? { after: after.slice(0, TEXT_MAX) } : {}),
      ...(LEVELS.includes(release) ? { release: release as RunMerge[`release`] } : {}),
    }]
  }).slice(0, RUN_MERGES_MAX)
}

/** The most pipeline watches kept from one run's answer. */
export const RUN_WATCHES_MAX = 20

/**
 * A `watch` entry the queue keeps, as the old `parseWatches`: a pipeline on the engine's own
 * Woodpecker server (`ENGINE_WOODPECKER_URL`), the only host its token is sent to, and steps with
 * something in them. The address is matched when a run's answer is read, not when this module
 * loads, so the installation's settings are read by then; without a Woodpecker none is kept.
 */
const RunWatch = type({
  pipeline: type(`string`).atMostLength(PR_MAX).narrow((url) => pipelineUrl().test(url)),
  after: /\S/,
})

/**
 * The `watch` entries of a run's answer that {@link RunWatch} accepts, at most
 * {@link RUN_WATCHES_MAX}, each address rebuilt from its repository and number
 * (`pipelineAddress`) and its steps cut at {@link TEXT_MAX}; anything else is dropped.
 */
export function parseWatches(raw: unknown): PipelineWatch[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    const watch = RunWatch(entry)
    if (watch instanceof type.errors) return []
    return [{ pipeline: pipelineAddress(watch.pipeline)!, after: watch.after.slice(0, TEXT_MAX) }]
  }).slice(0, RUN_WATCHES_MAX)
}

/**
 * The pipeline of each `watch` entry of a run's answer with no `after`, at most
 * {@link RUN_WATCHES_MAX}, each cut at {@link PR_MAX}: {@link parseWatches} drops such an entry, so
 * no pipeline would wake its item for it.
 */
export function watchesWithoutAfter(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    const { pipeline, after } = (entry ?? {}) as Record<string, unknown>
    if (typeof after === `string` && after.trim()) return []
    return [typeof pipeline === `string` ? pipeline.slice(0, PR_MAX) : `(no pipeline)`]
  }).slice(0, RUN_WATCHES_MAX)
}

/** What {@link settlement} reads from the claimed row. */
export interface ClaimedItem {
  /** `owner/repo#n`. */
  issue: string
  handoff: string | null
  attempts: number
  /**
   * How the newest lead run on the issue that started before this one ended, skipping the
   * {@link SKIPPED_ENDS}, so a park, a stop or a usage-limit refusal between two done runs does
   * not hide the first; `null` when there is none.
   */
  previousEnd: RunStatus | null
  /** The reason the row carries, from the end before this one; the claim keeps it. */
  reason: string | null
  /** How the run before this one ended on this row, its `last_run_status`; `null` when none did. */
  lastRunStatus: RunStatus | null
}

/** The row a run's end leaves. */
export interface Settlement {
  status: QueueStatus
  reason: string | null
  handoff: string | null
  attempts: number
  /** The new rank, or `null` to keep it. */
  rank: number | null
  waitsOn: string[]
  merges: RunMerge[] | null
  /** The pipelines a parked run waits on, without their pending clock; `null` for none. */
  watches: PipelineWatch[] | null
  /** Delay before the next handoff when the lead parks again without a wake. */
  retryMs?: number
}

/** `text` when it holds something visible, else `null`. */
const filled = (text: string | null | undefined) => text?.trim() ? text : null

const capped = (text: string | null) => text === null ? null : text.slice(0, TEXT_MAX)

/**
 * How a reason starts that names the worktrees a rescue left unpushed: this, the paths joined by
 * `, `, then `: ` and the rest when there is one.
 */
const UNPUSHED_PREFIX = `unpushed commits in `

/** The worktrees `reason` names after {@link UNPUSHED_PREFIX}, up to its first `: `. */
const namedUnpushed = (reason: string | null): string[] =>
  reason?.startsWith(UNPUSHED_PREFIX)
    ? reason.slice(UNPUSHED_PREFIX.length).split(`: `)[0].split(`, `)
    : []

/**
 * The run states the previous-end lookup skips: a run still running, and the ends that judge no
 * work (a park, a stop, a refusal at the usage limit).
 */
const SKIPPED_ENDS: readonly RunStatus[] = [
  RunStatus.Running,
  RunStatus.Parked,
  RunStatus.Stopped,
  RunStatus.Limited,
]

/** The ends that count a failed attempt. */
const FAILED_ENDS: readonly RunStatus[] = [
  RunStatus.Failed,
  RunStatus.Timeout,
  RunStatus.Budget,
  RunStatus.Turns,
]

/**
 * Whether `run` failed, timed out, or hit its budget or turns, and its answer holds no summary and
 * no handoff: its handoff tells the next run to read the events.
 */
export function failedWithNoAnswer(run: Pick<Run, `status` | `result`>): boolean {
  const answer = readRunResult(run.result) ?? {}
  return FAILED_ENDS.includes(run.status) && !filled(answer.summary) && !filled(answer.handoff)
}

/** A field of a run's answer that holds nothing: absent, `null`, `false` or a blank string. */
const blank = (value: unknown) =>
  value === undefined || value === null || value === false ||
  (typeof value === `string` && !value.trim())

/**
 * Whether a waiting run's answer names nobody and nothing it waits on. It reads the answer as
 * stored: a start date, a sentence or a malformed decision is still a wait, though {@link waitRefs}
 * and `readRunResult` drop it.
 */
export function namesNoWait(result: Run[`result`]): boolean {
  const waits = result?.waits_on
  return blank(result?.needs_owner) && blank(result?.decision) &&
    (Array.isArray(waits) ? waits.every(blank) : blank(waits))
}

/** A rescue that found nothing to say. */
const NOTHING: Rescued = { lines: [], unpushed: [] }

/**
 * The row `run`'s end leaves on `item`, or `null` for a run that has not ended. `issueOpen` is what
 * GitHub says of a `done` run's issue, `true` when it could not say.
 *
 * `rescued` is what the rescue of the run's unpushed work said (`rescue.ts`). Its lines are added
 * after the handoff of every end that keeps one. With commits left unpushed, a row queued with no
 * waits starts its reason with them, except a usage-limit refusal, whose reason is matched
 * exactly elsewhere. A waiting run that names no wait ({@link namesNoWait}) and whose issue holds
 * no future start date (`startHeld`) is then a failed attempt, so a refused push cannot start runs
 * for ever. For the same reason a parked or stopped run is a failed attempt when the run before it
 * on the row parked or stopped too and `item.reason` names a worktree that is unpushed again; a reason
 * that a wait, a landing or a usage-limit refusal replaced names none. A
 * park that hands over a merge, a watch or a wait is not.
 */
export function settlement(
  run: Pick<Run, `status` | `result`>,
  item: ClaimedItem,
  issueOpen: boolean,
  rescued: Rescued = NOTHING,
  startHeld = false,
): Settlement | null {
  const answer = readRunResult(run.result) ?? {}
  const summary = filled(answer.summary)
  const written = filled(answer.handoff)
  const kept = written ?? item.handoff
  const noAnswer = summary ?? `no answer`
  const unpushedReason = (reason: string | null) =>
    [`${UNPUSHED_PREFIX}${rescued.unpushed.join(`, `)}`, ...(reason === null ? [] : [reason])]
      .join(`: `)
  const unpushedAgain =
    (item.lastRunStatus === RunStatus.Parked || item.lastRunStatus === RunStatus.Stopped) &&
    namedUnpushed(item.reason).some((path) => rescued.unpushed.includes(path))
  /** `prefix`: whether a queued row's reason may start with the unpushed commits. */
  const row = (over: Partial<Settlement>, prefix = true): Settlement => {
    const merged = {
      status: QueueStatus.Queued,
      reason: summary,
      handoff: kept,
      attempts: item.attempts,
      rank: null,
      waitsOn: [],
      merges: null,
      watches: null,
      ...over,
    }
    const queued = merged.status === QueueStatus.Queued && merged.waitsOn.length === 0
    const reason = prefix && queued && rescued.unpushed.length > 0
      ? unpushedReason(merged.reason)
      : merged.reason
    // A done item has no handoff; every other end's handoff gains the rescue's lines.
    const handoff = rescued.lines.length > 0 && merged.status !== QueueStatus.Done
      ? handoffWith(merged.handoff, rescued.lines.join(`\n`))
      : merged.handoff
    return { ...merged, reason: capped(reason), handoff: capped(handoff) }
  }
  const failed = (reason: string, handoff = kept, prefix = true) => {
    const attempts = item.attempts + 1
    return row({ status: afterAttempt(attempts), reason, handoff, attempts }, prefix)
  }
  switch (run.status) {
    case RunStatus.Running:
      return null
    case RunStatus.Done: {
      if (!issueOpen) return row({ status: QueueStatus.Done, handoff: null })
      const carried = written ?? summary ?? item.handoff
      return item.previousEnd === RunStatus.Done
        ? failed(`done twice, issue still open: ${noAnswer}`, carried)
        : row({ handoff: carried })
    }
    case RunStatus.Parked: {
      const merges = parseMerges(run.result?.merge)
      const watches = parseWatches(run.result?.watch)
      const waitsOn = issueRefs(answer.waits_on, item.issue)
      // Only a park that handed nothing over: a blocked row's merges never land (`landed.ts`).
      if (merges.length === 0 && watches.length === 0 && waitsOn.length === 0) {
        if (unpushedAgain) return { ...failed(unpushedReason(summary), kept, false), rank: 0 }
        if (
          item.lastRunStatus === RunStatus.Parked && kept && !rescued.lines.length &&
          !rescued.unpushed.length
        ) {
          return row({ rank: 0, retryMs: 30 * 60_000 })
        }
      }
      return row({
        rank: 0,
        waitsOn,
        merges: merges.length > 0 ? merges : null,
        watches: watches.length > 0 ? watches : null,
      })
    }
    case RunStatus.Blocked:
      return row({
        status: QueueStatus.Blocked,
        reason: filled(answer.decision?.question) ?? filled(answer.needs_owner) ?? summary,
      })
    case RunStatus.Waiting: {
      const waitsOn = waitRefs(answer.waits_on, item.issue)
      if (waitsOn.length > 0) return row({ status: QueueStatus.Waiting, waitsOn })
      if (rescued.unpushed.length > 0 && namesNoWait(run.result) && !startHeld) {
        // Prefixed here, so the second attempt's blocked row names the worktrees too.
        return failed(unpushedReason(summary), kept, false)
      }
      // The next pass queues it again (`releaseWaiting`, `waits.ts`), or asks the owner.
      const wait = `its run ended waiting but named nothing it waits on`
      return row({ status: QueueStatus.Waiting, reason: summary ? `${wait}: ${summary}` : wait })
    }
    case RunStatus.Stopped:
      return unpushedAgain
        ? failed(unpushedReason(`stopped`), kept, false)
        : row({ reason: `stopped` })
    case RunStatus.Limited:
      // The limit refused it, not its work: no attempt, and its account waits for the reset.
      return row({ reason: LIMITED_REASON }, false)
    case RunStatus.Failed:
    case RunStatus.Timeout:
    case RunStatus.Budget:
    case RunStatus.Turns:
      // Recovery retries a bare `no answer` once (`recovery.ts`), so Needs you leaves it out
      // (`waiting.ts`). Past that retry the reason differs, and the owner sees the item.
      return failed(
        summary === null && item.attempts >= MAX_ATTEMPTS
          ? `${STATUS_NAMES[run.status]}: ${item.attempts + 1} runs failed, the last with no answer`
          : `${STATUS_NAMES[run.status]}: ${noAnswer}`,
      )
  }
}

/**
 * Links each issue of `waitsOn` as blocking `issue` on GitHub and records it in `issue_links`,
 * skipping:
 * - a JSR version or sample, which is no issue;
 * - an issue outside the owner's repositories, so a model's answer never writes into anyone else's;
 * - `issue` itself, in any letter case.
 *
 * Fails open: a link that fails is a note on run `runId`, and the rest are still linked.
 */
async function linkWaits(
  deps: SettleDeps,
  runId: string,
  issue: string,
  waitsOn: readonly string[],
): Promise<void> {
  for (const ref of waitsOn) {
    if (!REF.test(ref) || !isOwnRef(ref) || ref.toLowerCase() === issue.toLowerCase()) continue
    try {
      const blocker = await deps.github.linkBlockedBy(issue, ref)
      await saveIssueLink(deps.sql, issue, ref, blocker, deps.now())
    } catch (error) {
      const message = `could not link ${ref} as blocking: ${(error as Error).message}`
      await saveNote(deps.sql, runId, message, deps.now())
    }
  }
}

/** What {@link settleRun} needs from the host. */
export interface SettleDeps {
  sql: postgres.Sql
  /**
   * Asks whether a done run's issue is still open, and links a waiting run's blockers with
   * `linkBlockedBy`; a planning run's `related` relations are read with `blockerStates`, and
   * `viewIssue` reads the start date of a waiting run's issue.
   */
  github:
    & Pick<GitHub, `isOpen` | `linkBlockedBy` | `blockerStates` | `viewIssue`>
    & Partial<Pick<GitHub, `commentIssue`>>
  now(): Date
  /**
   * Pushes what a run left unpushed on `issue` (`rescueRun`). `mergeHeads` are the commits handed
   * over for merging and still pending, this run's if it parked and other items'; `rescueRun` says
   * when a branch that holds one is not pushed. `leftBefore` are the worktrees the item's stored
   * reason names as unpushed.
   */
  rescue?(
    run: Pick<Run, `id` | `cwd` | `startedAt`>,
    issue: string,
    mergeHeads: string[],
    leftBefore: string[],
  ): Promise<Rescued>
}

/**
 * Applies `run`'s end to the item it holds claimed. Only a red PR repair can settle without a
 * claim (see {@link settleRepair}). The update checks the claim, so a second call, or a lease that expired
 * meanwhile, changes nothing. An item keeps its `run_id` on every end but one that leaves it done: a
 * waiting or blocked one holds its project by it (`room.ts` says against what), a queued one shows
 * the lead's `in-progress` label is still its own (`tick.ts`, `held`).
 *
 * A run whose end leaves the issue open first has its claim's lease extended past the unit's stop
 * limit, so the tick cannot hand the item to another run while `rescue` pushes what it left
 * unpushed ({@link settlement}). A `rescue` that throws settles the item without it. It gets the
 * commits of a parked run's `merge` entries and of the stored `merges` of every other item that is
 * neither done nor dropped. A waiting run
 * with unpushed commits that names no wait has its issue read for a start date; an issue that
 * cannot be read keeps waiting.
 *
 * A waiting run's stored `waits_on` is linked on GitHub before the update ({@link linkWaits}), so
 * the issue's own update on GitHub does not queue the item again.
 *
 * A parked run's watches are stored with the settle time as their `pendingSince`, and any other end
 * clears them, as the old `setWatches`.
 *
 * A park's `watch` entry with no `after` is not stored; the call that settles the item records each
 * one, in the same transaction, as a note on the run, which the run's page shows.
 *
 * A planning run holds no item: its answer orders its repository's queue instead (`apply-plan.ts`).
 */
export async function settleRun(
  deps: SettleDeps,
  run: Pick<
    Run,
    `id` | `name` | `mode` | `status` | `result` | `cwd` | `startedAt` | `costMicros`
  >,
): Promise<void> {
  if (run.mode === RunMode.Plan) return await applyPlan(deps, run)
  const { sql } = deps
  // The previous end comes from the runs, not `last_run_status`, which a park overwrites. Only a
  // run that started before this one counts, so a run settled late never reads a newer one. The
  // index `runs_lead_by_issue` serves it.
  const [item] = await sql<ClaimedItem[]>`
    SELECT issue, handoff, attempts, reason, last_run_status AS "lastRunStatus", (
      SELECT r.status FROM runs r
      WHERE r.mode = ${RunMode.Lead} AND lower(r.issue) = lower(queue_items.issue)
        AND r.started_at < ${run.startedAt}
        AND r.status <> ALL(${[...SKIPPED_ENDS]}::int[])
      ORDER BY r.started_at DESC LIMIT 1) AS "previousEnd"
    FROM queue_items WHERE run_id = ${run.id} AND status = ${QueueStatus.Claimed}`
  if (!item) {
    if (
      run.mode === RunMode.Lead &&
      (run.status === RunStatus.Parked || run.status === RunStatus.Waiting)
    ) await settleRepair(deps, run)
    return
  }
  const open = run.status === RunStatus.Done && await deps.github.isOpen(item.issue)
  let rescued = NOTHING
  const leftOpen = run.status !== RunStatus.Running && (run.status !== RunStatus.Done || open)
  if (deps.rescue && leftOpen) {
    const lease = new Date(deps.now().getTime() + STOP_TIMEOUT_SEC * 1000)
    await sql`UPDATE queue_items SET lease_until = GREATEST(lease_until, ${lease}),
        updated_at = ${deps.now()}
      WHERE run_id = ${run.id} AND status = ${QueueStatus.Claimed}`
    // Other items' pending merges too: a push would move those pull requests as well. This row's
    // stored ones are left out, since this settle overwrites them. Read outside the try below, so a
    // database failure throws.
    const pending = await sql<{ merges: unknown }[]>`
      SELECT merges FROM queue_items
      WHERE merges IS NOT NULL AND issue <> ${item.issue}
        AND status <> ALL(${[QueueStatus.Done, QueueStatus.Dropped]}::int[])`
    const handed = [
      ...(run.status === RunStatus.Parked ? parseMerges(run.result?.merge) : []),
      ...pending.flatMap(({ merges }) => parseMerges(merges)),
    ]
    const mergeHeads = [...new Set(handed.map(({ head }) => head))]
    try {
      rescued = await deps.rescue(run, item.issue, mergeHeads, namedUnpushed(item.reason))
    } catch {
      // Nothing here stops the item from settling: it settles without the lines.
    }
  }
  if (failedWithNoAnswer(run)) {
    const inspect = `Failed run ${run.id} (${
      STATUS_NAMES[run.status]
    }). Inspect its events before retrying.`
    rescued = { ...rescued, lines: [...rescued.lines, inspect] }
  }
  let startHeld = false
  if (
    run.status === RunStatus.Waiting && rescued.unpushed.length > 0 && namesNoWait(run.result)
  ) {
    const view = await deps.github.viewIssue(item.issue).catch(() => null)
    startHeld = !view || startDateHold(view.body, deps.now()) !== null
  }
  const row = settlement(run, item, open, rescued, startHeld)
  if (!row) return
  if (row.status === QueueStatus.Waiting) await linkWaits(deps, run.id, item.issue, row.waitsOn)
  await sql.begin((tx) => saveSettlement(tx, deps, run, row))
}

/**
 * A red PR repair starts outside the queue. Lock its run to serialize repeated callbacks, then
 * lock the issue through settlement. A previous park can still own the run_id. A newer lead,
 * even one that has since given up its claim, supersedes this answer.
 */
async function settleRepair(deps: SettleDeps, run: Pick<Run, `id` | `status` | `result`>) {
  const { sql } = deps
  const saved = await sql.begin(async (tx) => {
    const [repair] = await tx`SELECT issue, started_at FROM runs
      WHERE id = ${run.id} AND mode = ${RunMode.Lead} AND cause = 'red-ci'
        AND status = ${run.status} AND issue IS NOT NULL FOR UPDATE`
    if (!repair) return
    const issue: string = repair.issue
    const [item] = await tx<(ClaimedItem & { status: QueueStatus; run_id: string | null })[]>`
      SELECT issue, handoff, attempts, reason, status, run_id, NULL AS "previousEnd",
        last_run_status AS "lastRunStatus" FROM queue_items WHERE issue = ${issue} FOR UPDATE`
    if (item?.run_id === run.id) return
    if (!item || item.status === QueueStatus.Claimed) {
      const reason = item ? `claimed by another run` : `missing`
      const message = `The red PR repair could not save its answer. The queue item is ${reason}.`
      const [reported] = await tx`SELECT 1 FROM run_events
        WHERE run_id = ${run.id} AND kind = ${RunEventKind.Note} AND detail = ${message} LIMIT 1`
      if (reported) return
      await addEvent(tx, run.id, RunEventKind.Note, message, deps.now())
      return { issue, message }
    }
    if (item.status !== QueueStatus.Queued && item.status !== QueueStatus.Waiting) return
    const [newer] = await tx`SELECT 1 FROM runs WHERE mode = ${RunMode.Lead}
      AND lower(issue) = lower(${issue}) AND started_at >= ${repair.started_at}
      AND id <> ${run.id} LIMIT 1`
    if (newer) return
    const row = settlement(run, item, false)!
    await saveSettlement(tx, deps, run, row, issue)
    return { issue, waits: row.waitsOn }
  })
  if (!saved) return
  if (saved.message && REF.test(saved.issue) && isOwnRef(saved.issue)) {
    const view = await deps.github.viewIssue(saved.issue).catch(() => null)
    if (view?.author.login !== install().owner) return
    await deps.github.commentIssue?.(saved.issue, `<!-- agent -->\n${saved.message}`)
      .catch(() =>
        saveNote(sql, run.id, `Could not post the queue warning on the issue.`, deps.now())
      )
  } else if (saved.waits && run.status === RunStatus.Waiting) {
    await linkWaits(deps, run.id, saved.issue, saved.waits)
  }
}

/** The repair holds the row lock. A claimed lead must still own its claim at write time. */
async function saveSettlement(
  tx: postgres.TransactionSql,
  deps: SettleDeps,
  run: Pick<Run, `id` | `status` | `result`>,
  row: Settlement,
  lockedIssue?: string,
) {
  const { sql } = deps
  // The pending clock starts at the park: a watch still running 3 hours later stops (`wakes.ts`).
  const settledAt = deps.now()
  const pendingSince = settledAt.toISOString()
  const retryAt = row.retryMs ? new Date(settledAt.getTime() + row.retryMs) : null
  const watches = row.watches?.map((watch) => ({ ...watch, pendingSince })) ?? null
  const keepsRun = row.status !== QueueStatus.Done
  const guard = lockedIssue
    ? tx`issue = ${lockedIssue}`
    : tx`run_id = ${run.id} AND status = ${QueueStatus.Claimed}`
  const update = await tx`
      UPDATE queue_items SET status = ${row.status}, reason = ${row.reason},
        handoff = ${row.handoff}, attempts = ${row.attempts},
        rank = COALESCE(${row.rank}::int4, rank), waits_on = ${row.waitsOn}::text[],
        merges = ${row.merges === null ? null : sql.json(row.merges as never)},
        watches = ${watches === null ? null : sql.json(watches as never)},
        last_run_status = ${run.status},
        run_id = ${keepsRun ? run.id : null},
        lease_until = ${retryAt}, updated_at = ${deps.now()}
      WHERE ${guard}`
  if (update.count === 1 && run.status === RunStatus.Parked) {
    for (const pipeline of watchesWithoutAfter(run.result?.watch)) {
      const detail = `error: watch on ${pipeline} has no \`after\`, so it is not watched`
      await addEvent(tx, run.id, RunEventKind.Note, detail, deps.now())
    }
  }
}
