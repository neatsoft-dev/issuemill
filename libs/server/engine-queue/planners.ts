/**
 * Planning runs, decided after the queue is built and before its items (`startPlanners` in the old
 * `src/agent-run.ts`). A project in shadow mode gets a `would_plan` decision; a live project gets a
 * `plan` decision, which the starter turns into a planning run (`starter.ts`). The last planning
 * input is the old engine's `planner_input:<repo>` from the mirror, or the starter's own stamp
 * when that is newer (`ownInputs`). Pure.
 *
 * @module
 */
import { RunMode } from "@domain/engine"
import { ownerRepo } from "@server/engine-settings/install.ts"
import { idleHold, projectHold } from "./holds.ts"
import type { Inputs } from "./mirror.ts"
import { type Candidate, PLAN_MAX_AGE_MS, PLAN_MIN_GAP_MS } from "./plan.ts"
import { type Decision, DecisionKind, type QueueItem } from "./queue.ts"
import { noLeadRoom, type Slot } from "./room.ts"
import { planRefusal } from "./starter.ts"

/**
 * Decides a planning run for each focus repository's plan (`plans`) that has two candidates or
 * more, one of them not in its last planning input once that input is {@link PLAN_MIN_GAP_MS}
 * old, or whose last input is missing or {@link PLAN_MAX_AGE_MS} old. A repository with a
 * running planning run of its project, or whose project is stopped or its account held
 * (`projectHold`) or held by an idle hold (`idleHold`), is passed over without a row, as the old
 * tick does an idle hold. Then: a live project's plan the starter would
 * refuse (`planRefusal`) is `skipped`, marked as a refusal, and takes no slot; no lead slot is
 * `skipped`; else a project
 * in `live` (off shadow mode) gets `plan`, carrying the repository and its candidates, and any
 * other `would_plan`. Both take a slot in `started` for the rest of the pass.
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
    // The old engine names a planning run's repository `<owner>/<project>`.
    const planning = inputs.running.some((run) =>
      run.mode === RunMode.Plan && ownerRepo(run.project) === repo
    )
    if (planning) continue
    const project = repo.slice(repo.indexOf(`/`) + 1)
    if (projectHold(inputs, project) !== null || idleHold(inputs.idleHolds, project, now)) continue
    const slot: Slot = { project, issue: null, exclusive: false, source: `` }
    const at = { project, issue: null }
    // Refused here, before the slot: the starter would refuse it before its claim, so the same
    // plan would come back on every pass and take a lead slot each time.
    const refused = live.has(project) ? planRefusal({ repo, candidates: plan }) : null
    if (refused) {
      const reason = `planning ${repo}: ${refused}`
      decisions.push({ kind: DecisionKind.Skipped, reason, ...at, refusal: true })
      continue
    }
    const room = noLeadRoom(slot, items, inputs, started)
    if (room) {
      decisions.push({ kind: DecisionKind.Skipped, reason: `planning ${repo}: ${room.why}`, ...at })
      continue
    }
    const reason = `plan ${repo}: ${plan.length} candidates`
    decisions.push(
      live.has(project)
        ? { kind: DecisionKind.Plan, reason, ...at, plan: { repo, candidates: plan } }
        : { kind: DecisionKind.WouldPlan, reason, ...at },
    )
    started.push(slot)
  }
  return decisions
}
