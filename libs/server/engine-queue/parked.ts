/**
 * Parked lead runs the old engine would continue from their handoff, first in its tick, before the
 * queue (`uncontinued` and the loop after it in `src/agent-run.ts`): each a `would_continue`
 * decision, never a started run. A refusal is only a `skipped` row: the old engine records its own
 * `refused` event, and the mirror brings it back.
 *
 * @module
 */
import type { GitHub } from "./github.ts"
import { RunMode } from "@domain/engine"
import { finishCapped, type HeldPass } from "./load-hold.ts"
import { type Inputs, type ParkedRun, type RunningRun, runProject } from "./mirror.ts"
import { OWNER } from "./plan.ts"
import { type Decision, DecisionKind, LIVE_LATER, type QueueItem } from "./queue.ts"
import { ISSUE_REF } from "./refs.ts"
import { noLeadRoom, type Slot } from "./room.ts"

/** The models the old engine starts a run with. */
export const MODELS = [`opus`, `haiku`]

/**
 * Why the old engine's `whyNot` refuses to continue `run` as a lead run now, or `null`: a model it
 * does not know, another running writing run in the same folder, another running run on its issue,
 * or an issue that is no `owner/repo#n` or is not by `spy4x` (an issue `gh` cannot read counts as
 * not by `spy4x`, as in the old engine).
 */
export async function whyNot(
  run: ParkedRun,
  running: readonly RunningRun[],
  github: GitHub,
): Promise<string | null> {
  if (!MODELS.includes(run.model)) return `--model must be one of ${MODELS.join(`, `)}`
  if (running.some((other) => other.mode === RunMode.Write && other.cwd === run.cwd)) {
    return `another writing run holds ${run.cwd}`
  }
  if (run.issue && running.some((other) => other.issue === run.issue)) {
    return `another run works on ${run.issue}`
  }
  if (run.issue) {
    if (!ISSUE_REF.test(run.issue)) return `--issue must look like owner/repo#123`
    const author = await github.viewIssue(run.issue).then((view) => view.author.login, () => null)
    if (author !== OWNER) return `${run.issue} is not by ${OWNER}`
  }
  return null
}

/**
 * Decides each parked run in order: the overall ceiling ends the pass (`stopped`, and `true` is
 * returned); in a `held` pass, a reached finishing cap is `skipped`; a refusal or a full project is
 * `skipped`; a project in `live` (off shadow mode) is `stopped`; else `would_continue`, which takes
 * a slot in `started` for the rest of the pass and counts as finishing in a `held` pass. A
 * continuation is never exclusive and never an unblock item.
 */
export async function continueParked(
  inputs: Inputs,
  items: Iterable<QueueItem>,
  github: GitHub,
  started: Slot[],
  live: ReadonlySet<string>,
  decide: (decision: Omit<Decision, `waitsOn` | `rank`>) => void,
  held: HeldPass | null = null,
): Promise<boolean> {
  for (const parked of inputs.parked) {
    const slot: Slot = {
      project: runProject(null, parked.issue, parked.cwd),
      issue: parked.issue,
      exclusive: false,
      source: ``,
    }
    const at = { project: slot.project, issue: slot.issue }
    // Nothing changes between the checks, so the room is read once, in the old engine's order:
    // the ceiling before the refusal, the project's slots after it.
    const room = noLeadRoom(slot, items, inputs, started)
    if (room?.total) {
      decide({ kind: DecisionKind.Stopped, reason: room.why, project: null, issue: null })
      return true
    }
    const capped = held && finishCapped(held)
    if (capped) {
      decide({ kind: DecisionKind.Skipped, reason: `continue ${parked.id}: ${capped}`, ...at })
      continue
    }
    const refused = await whyNot(parked, inputs.running, github)
    const why = refused ?? room?.why
    if (why) {
      decide({ kind: DecisionKind.Skipped, reason: `continue ${parked.id}: ${why}`, ...at })
      continue
    }
    if (live.has(slot.project)) {
      decide({ kind: DecisionKind.Stopped, reason: LIVE_LATER, ...at })
      continue
    }
    decide({ kind: DecisionKind.WouldContinue, reason: `continue parked run ${parked.id}`, ...at })
    started.push(slot)
    held?.letThrough.push(`continue ${parked.id}`)
  }
  return false
}
