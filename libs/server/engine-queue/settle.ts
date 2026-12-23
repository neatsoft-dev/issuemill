/**
 * How a run's end moves the queue item it claimed (docs/engine-queue.md, "Claims"), ported from the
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
import { isOwnRef } from "@server/engine-settings/install.ts"
import { type Run, RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { saveIssueLink, saveNote } from "@server/engine-runs/store.ts"
import { STOP_TIMEOUT_SEC } from "@server/engine-runs/systemd-runner.ts"
import type { Pusher } from "@server/engine-pushes/+lib.ts"
import { handoffWith } from "./answered.ts"
import { applyPlan } from "./apply-plan.ts"
import type { GitHub } from "./github.ts"
import { holdOnIdleStreak } from "./idle-hold.ts"
import { afterAttempt, QueueStatus, type RunMerge } from "./queue.ts"
import { issueRefs, projectOf, TEXT_MAX, waitRefs } from "./refs.ts"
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
}

/** `text` when it holds something visible, else `null`. */
const filled = (text: string | null | undefined) => text?.trim() ? text : null

const capped = (text: string | null) => text === null ? null : text.slice(0, TEXT_MAX)

/**
 * The run states the previous-end lookup skips: a run still running, and the ends that count no
 * attempt and judge no work (a park, a stop, a refusal at the usage limit).
 */
const SKIPPED_ENDS: readonly RunStatus[] = [
  RunStatus.Running,
  RunStatus.Parked,
  RunStatus.Stopped,
  RunStatus.Limited,
]

/** What the next run reads after a run ended `done` on a design the owner has not approved. */
const REFUSED_SECTION =
  `The owner has not approved this design, so the engine refused your done. Revise the design, ` +
  `post a fresh decision with Approve as the first option, end blocked, and never close the ` +
  `issue before the owner approves.`

/** The ends that count a failed attempt; with no answer, their unpushed work is rescued. */
const FAILED_ENDS: readonly RunStatus[] = [
  RunStatus.Failed,
  RunStatus.Timeout,
  RunStatus.Budget,
  RunStatus.Turns,
]

/**
 * Whether `run` ended with no answer, so its unpushed work is rescued (`rescue.ts`): it failed,
 * timed out, hit its budget or turns, or was refused at the usage limit, and its answer holds no
 * summary and no handoff.
 */
export function needsRescue(run: Pick<Run, `status` | `result`>): boolean {
  const answer = readRunResult(run.result) ?? {}
  return (FAILED_ENDS.includes(run.status) || run.status === RunStatus.Limited) &&
    !filled(answer.summary) && !filled(answer.handoff)
}

/**
 * The row `run`'s end leaves on `item`, or `null` for a run that has not ended. `issueOpen` is what
 * GitHub says of a `done` run's issue, `true` when it could not say. `rescued` holds the handoff
 * lines of the rescue of a run with no answer, added after the stored handoff. A `refusal` is why
 * `finish` stored a `done` run failed (`design-approval.ts`): it is the reason of that failed
 * attempt, and the handoff tells the next run what to do.
 */
export function settlement(
  run: Pick<Run, `status` | `result`>,
  item: ClaimedItem,
  issueOpen: boolean,
  rescued: string[] = [],
  refusal: string | null = null,
): Settlement | null {
  const answer = readRunResult(run.result) ?? {}
  const summary = filled(answer.summary)
  const written = filled(answer.handoff)
  const kept = written ?? item.handoff
  const noAnswer = summary ?? `no answer`
  const row = (over: Partial<Settlement>): Settlement => {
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
    return { ...merged, reason: capped(merged.reason), handoff: capped(merged.handoff) }
  }
  const failed = (reason: string, handoff = kept) => {
    const attempts = item.attempts + 1
    return row({ status: afterAttempt(attempts), reason, handoff, attempts })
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
      return row({
        rank: 0,
        waitsOn: issueRefs(answer.waits_on, item.issue),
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
      // A newer issue update or 24 hours queue it again (`requeueReason`, `build.ts`): say so first.
      const wait =
        `waits until its issue changes or for 24 hours, its run named nothing it waits on`
      return row({ status: QueueStatus.Waiting, reason: summary ? `${wait}: ${summary}` : wait })
    }
    case RunStatus.Stopped:
      return row({ reason: `stopped` })
    case RunStatus.Limited:
      // The limit refused it, not its work: no attempt, and its account waits for the reset.
      return row({
        reason: LIMITED_REASON,
        handoff: rescued.length ? handoffWith(kept, rescued.join(`\n`)) : kept,
      })
    case RunStatus.Failed:
    case RunStatus.Timeout:
    case RunStatus.Budget:
    case RunStatus.Turns:
      if (refusal) return failed(refusal, handoffWith(kept, REFUSED_SECTION))
      return failed(
        `${STATUS_NAMES[run.status]}: ${noAnswer}`,
        rescued.length ? handoffWith(kept, rescued.join(`\n`)) : kept,
      )
  }
}

/**
 * Links each issue of `waitsOn` as blocking `issue` on GitHub and records it in `issue_links`,
 * skipping:
 * - a JSR version, which is no issue;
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
   * `linkBlockedBy`; a planning run's `related` relations are read with `blockerStates`.
   */
  github: Pick<GitHub, `isOpen` | `linkBlockedBy` | `blockerStates`>
  now(): Date
  /** Pushes the unpushed work of a run with no answer on `issue`; returns its handoff lines. */
  rescue?(run: Pick<Run, `id` | `cwd` | `startedAt`>, issue: string): Promise<string[]>
  /** Sends the push of an idle hold (`idle-hold.ts`). */
  push: Pusher
}

/**
 * Applies `run`'s end to the item it holds claimed. A run that holds none changes nothing and asks
 * GitHub nothing. The update is conditional on the claim, so a second call, or a lease that expired
 * meanwhile, changes nothing. An item keeps its `run_id` on every end but one that leaves it done: a
 * waiting or blocked one holds its project by it (`room.ts`), a queued one shows the lead's
 * `in-progress` label is still its own (`tick.ts`, `held`).
 *
 * A run with no answer ({@link needsRescue}) first has its claim's lease extended past the unit's
 * stop limit, so the tick cannot hand the item to another run while `rescue` pushes; its lines then
 * join the stored handoff. A `rescue` that throws settles the item without them.
 *
 * A waiting run's stored `waits_on` is linked on GitHub before the update ({@link linkWaits}), so
 * the issue's own update on GitHub does not queue the item again.
 *
 * A parked run's watches are stored with the settle time as their `pendingSince`, and any other end
 * clears them, as the old `setWatches`.
 *
 * A run that ends `waiting` or `blocked` may then hold its item's project after an idle streak
 * (`holdOnIdleStreak`), only from the call that settled the item.
 *
 * A run that ended failed with a `refusal` (a done design run the owner has not approved) is a
 * failed attempt with that reason.
 *
 * A planning run holds no item: its answer orders its repository's queue instead (`apply-plan.ts`).
 */
export async function settleRun(
  deps: SettleDeps,
  run: Pick<
    Run,
    `id` | `name` | `mode` | `status` | `result` | `cwd` | `startedAt` | `costMicros`
  >,
  refusal: string | null = null,
): Promise<void> {
  if (run.mode === RunMode.Plan) return await applyPlan(deps, run)
  const { sql } = deps
  // The previous end comes from the runs, not `last_run_status`, which a park overwrites. Only a
  // run that started before this one counts, so a run settled late never reads a newer one. The
  // index `runs_lead_by_issue` serves it.
  const [item] = await sql<ClaimedItem[]>`
    SELECT issue, handoff, attempts, (
      SELECT r.status FROM runs r
      WHERE r.mode = ${RunMode.Lead} AND lower(r.issue) = lower(queue_items.issue)
        AND r.started_at < ${run.startedAt}
        AND r.status <> ALL(${[...SKIPPED_ENDS]}::int[])
      ORDER BY r.started_at DESC LIMIT 1) AS "previousEnd"
    FROM queue_items WHERE run_id = ${run.id} AND status = ${QueueStatus.Claimed}`
  if (!item) return
  const open = run.status === RunStatus.Done && await deps.github.isOpen(item.issue)
  let rescued: string[] = []
  if (deps.rescue && needsRescue(run)) {
    const lease = new Date(deps.now().getTime() + STOP_TIMEOUT_SEC * 1000)
    await sql`UPDATE queue_items SET lease_until = GREATEST(lease_until, ${lease}),
        updated_at = ${deps.now()}
      WHERE run_id = ${run.id} AND status = ${QueueStatus.Claimed}`
    try {
      rescued = await deps.rescue(run, item.issue)
    } catch {
      // Nothing here stops the item from settling: it settles without the lines.
    }
  }
  if (FAILED_ENDS.includes(run.status) && needsRescue(run)) {
    rescued = [
      ...rescued,
      `Failed run ${run.id} (${STATUS_NAMES[run.status]}). Inspect its events before retrying.`,
    ]
  }
  const row = settlement(run, item, open, rescued, refusal)
  if (!row) return
  // The pending clock starts at the park: a watch still running 3 hours later stops (`wakes.ts`).
  const pendingSince = deps.now().toISOString()
  const watches = row.watches?.map((watch) => ({ ...watch, pendingSince })) ?? null
  if (row.status === QueueStatus.Waiting) await linkWaits(deps, run.id, item.issue, row.waitsOn)
  const keepsRun = row.status !== QueueStatus.Done
  const settled = await sql`
    UPDATE queue_items SET status = ${row.status}, reason = ${row.reason},
      handoff = ${row.handoff}, attempts = ${row.attempts},
      rank = COALESCE(${row.rank}::int4, rank), waits_on = ${row.waitsOn}::text[],
      merges = ${row.merges === null ? null : sql.json(row.merges as never)},
      watches = ${watches === null ? null : sql.json(watches as never)},
      last_run_status = ${run.status},
      run_id = CASE WHEN ${keepsRun}::boolean THEN run_id END,
      lease_until = NULL, updated_at = ${deps.now()}
    WHERE run_id = ${run.id} AND status = ${QueueStatus.Claimed}`
  const idle = run.status === RunStatus.Waiting || run.status === RunStatus.Blocked
  if (settled.count === 1 && idle) {
    await holdOnIdleStreak(sql, deps.push, run, projectOf(item.issue), deps.now())
  }
}
