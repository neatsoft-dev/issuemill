/**
 * Planning runs the old engine would start, after the queue is built and before its items
 * (`startPlanners` in `src/agent-run.ts`): each a `would_plan` decision, never a started run. The
 * shadow tick keeps no planning input of its own: it reads the old engine's `planner_input:<repo>`
 * from the mirror, so both decide on the same inputs. Pure.
 *
 * @module
 */
import { RunMode } from "@domain/engine"
import { idleHold } from "./holds.ts"
import type { Inputs } from "./mirror.ts"
import { type Candidate, PLAN_MAX_AGE_MS, PLAN_MIN_GAP_MS } from "./plan.ts"
import { type Decision, DecisionKind, LIVE_LATER, type QueueItem } from "./queue.ts"
import { noLeadRoom, type Slot } from "./room.ts"

/**
 * Decides a planning run for each focus repository's plan (`plans`) that has two candidates or
 * more, one of them not in its last planning input once that input is {@link PLAN_MIN_GAP_MS}
 * old, or whose last input is missing or {@link PLAN_MAX_AGE_MS} old. A repository with a
 * running planning run of its project, or whose project an idle hold holds (`idleHold`), is
 * passed over without a row, as the old tick does. Then: no lead slot is `skipped`, a project in
 * `live` (off shadow mode) is
 * `stopped`, else `would_plan`, which takes a slot in `started` for the rest of the pass.
 */
export function planners(
  plans: readonly { repo: string; plan: readonly Candidate[] }[],
  inputs: Inputs,
  items: Iterable<QueueItem>,
  started: Slot[],
  live: ReadonlySet<string>,
  now: Date,
): Omit<Decision, `waitsOn` | `rank`>[] {
  const decisions: Omit<Decision, `waitsOn` | `rank`>[] = []
  for (const { repo, plan } of plans) {
    if (plan.length < 2) continue
    const last = inputs.planInputs.get(repo)
    const age = last ? now.getTime() - Date.parse(last.at) : Infinity
    const known = new Set(last?.refs)
    if (age < PLAN_MAX_AGE_MS) {
      if (age < PLAN_MIN_GAP_MS || plan.every((candidate) => known.has(candidate.issue))) continue
    }
    // The old engine names a planning run's repository `spy4x/<project>`.
    const planning = inputs.running.some((run) =>
      run.mode === RunMode.Plan && `spy4x/${run.project}` === repo
    )
    if (planning) continue
    const project = repo.slice(repo.indexOf(`/`) + 1)
    if (idleHold(inputs.idleHolds, project, now)) continue
    const slot: Slot = { project, issue: null, exclusive: false, source: `` }
    const at = { project, issue: null }
    const room = noLeadRoom(slot, items, inputs, started)
    if (room) {
      decisions.push({ kind: DecisionKind.Skipped, reason: `planning ${repo}: ${room.why}`, ...at })
      continue
    }
    if (live.has(project)) {
      decisions.push({ kind: DecisionKind.Stopped, reason: LIVE_LATER, ...at })
      continue
    }
    decisions.push({
      kind: DecisionKind.WouldPlan,
      reason: `plan ${repo}: ${plan.length} candidates`,
      ...at,
    })
    started.push(slot)
  }
  return decisions
}
