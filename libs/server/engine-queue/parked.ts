/**
 * Parked lead runs of the old engine, and the new engine's continuations that parked again,
 * continued from their handoff in the tick (`uncontinued` and the loop
 * after it in the old `src/agent-run.ts`). A project in shadow mode gets a `would_continue`
 * decision, and a refusal is only a `skipped` row: the old engine records its own `refused` event,
 * and the mirror brings it back. A live project gets a `continue` decision, which the starter turns
 * into a run, after its issue's state is read; the refusals that last, a closed issue and a chain at
 * {@link MAX_CONTINUATIONS} are recorded as {@link ParkedEvent}s (docs/queue-tables.md, "Parked
 * runs on a live project").
 *
 * @module
 */
import type { GitHub, IssueState } from "./github.ts"
import { RunMode } from "@domain/engine"
import { projectHold } from "./holds.ts"
import type { HeldPass } from "./load-hold.ts"
import {
  type Inputs,
  MAX_CONTINUATIONS,
  type ParkedRun,
  type RunningRun,
  runProject,
} from "./mirror.ts"
import { install } from "@server/engine-settings/install.ts"
import {
  type Decision,
  DecisionKind,
  type ParkedEvent,
  ParkedEventKind,
  type QueueItem,
} from "./queue.ts"
import { ISSUE_REF } from "./refs.ts"
import { ceilingFull, noLeadRoom, type Slot } from "./room.ts"

/** The models the old engine starts a run with. */
export const MODELS = [`opus`, `haiku`]

/**
 * Whether `cwd` may hold a continuation: the code root (`ENGINE_CODE_ROOT`) or a folder in it,
 * without `.`, `..` or empty parts. The starter checks the same again before it starts the run.
 */
function inCodeRoot(cwd: string): boolean {
  const root = install().codeRoot
  if (cwd !== root && !cwd.startsWith(`${root}/`)) return false
  return cwd.slice(root.length).split(`/`).slice(1).every((part) =>
    part !== `` && !/^\.{1,2}$/.test(part)
  )
}

/** Why a run may not continue now, and whether that lasts or can clear by itself. */
export interface Refusal {
  why: string
  /** A refusal that lasts counts toward the two that give the run up; one that clears waits. */
  lasts: boolean
}

const lasts = (why: string): Refusal => ({ why, lasts: true })
const clears = (why: string): Refusal => ({ why, lasts: false })

/**
 * Why the old engine's `whyNot` refuses to continue `run` as a lead run now, or `null`. Lasting: a
 * model it does not know, a folder outside the code root, or an issue that is no `owner/repo#n`
 * or is not by the owner. Clearing: another running writing run in the same folder, another running
 * run or a slot in `started` (decided earlier in the pass) on its issue, or an author `gh` could
 * not read.
 */
export async function whyNot(
  run: ParkedRun,
  running: readonly RunningRun[],
  github: GitHub,
  started: readonly Slot[] = [],
): Promise<Refusal | null> {
  if (!MODELS.includes(run.model)) return lasts(`--model must be one of ${MODELS.join(`, `)}`)
  if (!inCodeRoot(run.cwd)) return lasts(`--cwd must lie in the code root`)
  if (running.some((other) => other.mode === RunMode.Write && other.cwd === run.cwd)) {
    return clears(`another writing run holds ${run.cwd}`)
  }
  if (run.issue && [...running, ...started].some((other) => other.issue === run.issue)) {
    return clears(`another run works on ${run.issue}`)
  }
  if (run.issue) {
    if (!ISSUE_REF.test(run.issue)) return lasts(`--issue must look like owner/repo#123`)
    const author = await github.viewIssue(run.issue).then((view) => view.author.login, () => null)
    if (author === null) return clears(`could not read the author of ${run.issue}`)
    if (author !== install().owner) return lasts(`${run.issue} is not by ${install().owner}`)
  }
  return null
}

/** The state of `issue`, or `null` when GitHub could not say. */
const stateOf = (github: GitHub, issue: string): Promise<IssueState | null> =>
  github.issueState(issue).catch(() => null)

/**
 * Decides each parked run in order: a run whose chain holds {@link MAX_CONTINUATIONS} stays parked
 * (`skipped`, recorded on a live project); a stopped project's run stays parked (`skipped`); the
 * overall ceiling ends the pass (`stopped`, and `true` is returned), whether or not the pass is
 * `held`; a full project is `skipped` without a read of GitHub. A project in `live` (off shadow
 * mode) has its issue's state read next: a closed issue ends the run (`skipped`, recorded), a 404
 * or 410 is a lasting refusal, and a failed read waits (`skipped`). Then a refusal (a slot in
 * `started` on its issue, such as an earlier continuation, refuses as a running run does) is
 * `skipped`, a refusal that lasts recorded on a live project; else `continue` on a live project
 * and `would_continue` on another, listed in a `held` pass as let through.
 *
 * Either takes a slot in `started` for the rest of the pass. While any project is live, a shadow
 * project's run takes one in `shadow` that only shadow projects see, since it never launches.
 * With `defer`, collect outside runs with room for a second walk sharing both slot lists.
 *
 * A queued exclusive item holds no continuation back, a claimed one does. A continuation is never
 * exclusive and never an unblock item. `record` gets each event to write.
 */
export async function continueParked(
  inputs: Inputs,
  items: Iterable<QueueItem>,
  github: GitHub,
  started: Slot[],
  live: ReadonlySet<string>,
  decide: (decision: Omit<Decision, `waitsOn` | `rank`>) => void,
  held: HeldPass | null = null,
  record: (event: ParkedEvent) => void = () => {},
  shadow: Slot[] = [],
  defer?: { focus: ReadonlySet<string>; outside: ParkedRun[] },
): Promise<boolean> {
  for (const parked of inputs.parked) {
    const slot: Slot = {
      project: runProject(null, parked.issue, parked.cwd),
      issue: parked.issue,
      exclusive: false,
      source: ``,
      continues: true,
    }
    const at = { project: slot.project, issue: slot.issue }
    const skip = (why: string) =>
      decide({ kind: DecisionKind.Skipped, reason: `continue ${parked.id}: ${why}`, ...at })
    const isLive = live.has(slot.project)
    const apart = !isLive && live.size > 0
    const taken = apart ? [...started, ...shadow] : started
    // First, as the old `uncontinued` leaves such a run out before any check.
    if (parked.continuations >= MAX_CONTINUATIONS) {
      const why =
        `its chain holds ${MAX_CONTINUATIONS} continuations, the limit, so it stays parked`
      if (isLive) record({ parked: parked.id, kind: ParkedEventKind.ChainEnded, detail: why })
      skip(why)
      continue
    }
    // A stopped project starts nothing, a continuation neither; the run stays parked.
    const stop = projectHold(inputs, slot.project)
    if (stop !== null) {
      skip(stop)
      continue
    }
    // The ceiling, then the project's slots, both before GitHub is read for the refusal.
    const room = noLeadRoom(slot, items, inputs, taken)
    // A ceiling that only shadow slots fill leaves the live projects their room.
    if (room?.total && (!apart || ceilingFull(inputs, started))) {
      decide({ kind: DecisionKind.Stopped, reason: room.why, project: null, issue: null })
      return true
    }
    // A full project could not take the run anyway, so GitHub is not asked about it.
    if (room) {
      skip(room.why)
      continue
    }
    // Outside runs wait for the queue's cap decision. Recheck room on return, before any read.
    if (defer && !defer.focus.has(slot.project)) {
      defer.outside.push(parked)
      continue
    }
    // A malformed reference is refused below, without a read.
    if (isLive && parked.issue && ISSUE_REF.test(parked.issue)) {
      const state = await stateOf(github, parked.issue)
      if (state === `closed`) {
        record({ parked: parked.id, kind: ParkedEventKind.IssueClosed, detail: parked.issue })
        skip(`${parked.issue} is closed, so the run ends`)
        continue
      }
      if (state === `gone`) {
        const why = `${parked.issue} is gone`
        record({ parked: parked.id, kind: ParkedEventKind.Refused, detail: why })
        skip(why)
        continue
      }
      if (state === null) {
        skip(`could not read the state of ${parked.issue}`)
        continue
      }
    }
    const refused = await whyNot(parked, inputs.running, github, taken)
    if (refused) {
      if (isLive && refused.lasts) {
        record({ parked: parked.id, kind: ParkedEventKind.Refused, detail: refused.why })
      }
      skip(refused.why)
      continue
    }
    const reason = `continue parked run ${parked.id}`
    if (isLive) decide({ kind: DecisionKind.Continue, reason, ...at, parked: parked.id })
    else decide({ kind: DecisionKind.WouldContinue, reason, ...at })
    const slots = apart ? shadow : started
    slots.push(slot)
    held?.letThrough.push(`continue ${parked.id}`)
  }
  return false
}
