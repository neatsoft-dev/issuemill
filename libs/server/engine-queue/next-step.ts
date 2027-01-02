/**
 * One decision per pull request (docs/queue-pulls.md, "One decision per pull request"): the facts
 * a merge pass read about it, and the one next step they lead to. {@link nextStep} only runs beside
 * merge on green (`merge-green.ts`), which still decides alone: `pull-steps.ts` records both
 * answers. Pure: no read, no clock, no log.
 *
 * @module
 */
import { RedKind } from "./ci-flake.ts"
import { Issues, LeadState, RedAct } from "./merge-green.ts"

/** How a pass read a pull request. */
export enum Read {
  /** It read nothing of it from GitHub. */
  None = 1,
  /** The batch read all pull requests share. */
  Snapshot,
  /** A read of its own. */
  Fresh,
}

/** Whether GitHub can merge its branch. */
export enum Mergeable {
  Yes = 1,
  Conflict,
  /** GitHub has not worked it out yet. */
  Unknown,
}

/** The branch it merges into. */
export enum Base {
  /** The default branch, as when its gate passed. */
  Main = 1,
  Other,
  /** It changed after the gate passed, so the gate covered another diff. */
  Changed,
}

/** What the checks on its head say, under its project's rule. */
export enum Checks {
  /** Nothing reported yet, and the project expects checks. */
  None = 1,
  /** Nothing reports, and the project neither lists a check nor allows merging without any. */
  NoCi,
  /** Only the short pipeline of a `[WIP]` title ran. */
  OnlyWip,
  /** One is unfinished, or a required one is missing. */
  Pending,
  Red,
  Green,
  /** Only the project's approval checks are red, so it waits for a person's approval. */
  Approval,
}

/** What the default branch says, by its newest commit with finished checks. */
export enum Main {
  /** It could not be read, or no commit has finished checks. */
  Unread = 1,
  Green,
  Red,
}

/** What the push pipeline of the default branch says. */
export enum Push {
  /** The repository runs none. */
  None = 1,
  Pending,
  Green,
  Red,
  /** Earlier commits have a push build but the tip has none. */
  Missing,
}

/**
 * What one pass knew about a gate-passed pull request. Only states and counts, never a name, a
 * title or an address, so a recorded week can be a test's input. `null` is a fact the pass did not
 * read.
 */
export interface PullFacts {
  read: Read
  failedRead: boolean
  /** The checks concern a different tip, or this one has already been used for a merge. */
  staleTip: boolean
  open: boolean | null
  /** Whether its head is still the one its gate passed on. */
  gated: boolean | null
  draft: boolean | null
  /** Whether its title starts with `[WIP]`. */
  wip: boolean | null
  /** Whether only a person may merge it due to its label, author, branch or CI approval. */
  byHand: boolean | null
  base: Base | null
  /** What its issues said; read only when merge on green was about to merge it or start a run. */
  issues: Issues | null
  mergeable: Mergeable | null
  /** Whether GitHub wants its base branch merged in first. */
  behind: boolean | null
  /** An earlier pass is still updating this PR. */
  updating: boolean
  ciFull: boolean
  /** Main and this PR overlap, GitHub refused an outdated head, or the base gained a required file. */
  needsBase: boolean
  /** A red head meets the conditions to take main: untouched files, a passing audit, or a recent red main commit with matching failed steps. */
  redBase: boolean | null
  /** Whether every failed step of the PR also failed on a deciding red commit of main. */
  heldForMain?: boolean
  checks: Checks | null
  /** What its red checks ended on; read only when merge on green looked. */
  red: RedKind | null
  /** Whether its checks held it longer than merge on green waits. */
  overdue: boolean | null
  /** Whether this pass reposted at least one stale Woodpecker status and waits for a fresh read. */
  reposted?: boolean
  main: Main | null
  push: Push | null
  mergeAll: boolean
  lastPushGreen: boolean | null
  /** Whether it repairs its red default branch. */
  fixesRedMain: boolean
  /** Whether its project is stopped. */
  stopped: boolean
  /** Whether its project lets the engine merge. */
  merging: boolean
  /** Where the lead run on its head stands. */
  lead: LeadState | null
  /** What was done about its head before this pass, as far as the pass asked, in number order. */
  acts: RedAct[]
  /** Whether GitHub refused to merge its head too often. */
  refused: boolean | null
  /** Whether the CI could not answer for its red checks too often. */
  unread: boolean | null
  /** Whether a run on it could start. */
  room: boolean | null
}

/** The next step of a pull request. */
export enum Step {
  /** Nothing to do until what it waits for changes. */
  Wait = 1,
  Merge,
  /** Take `[WIP]` off its title, which starts the full checks. */
  DropWip,
  /** Merge its base branch into it. */
  UpdateBranch,
  /** Run its red or lost checks again. */
  RestartChecks,
  /** Start a run on it. */
  Repair,
  /** Only the owner can move it. */
  AskOwner,
}

/** What a waiting pull request waits for. */
export enum WaitFor {
  /** Its own checks. */
  Checks = 1,
  /** The default branch: its checks, or its repair. */
  Main,
  /** The run that works on it. */
  Run,
  /** Room for a lead or CI run. */
  Room,
  /** A readable answer from GitHub or the CI. */
  Answer,
  /** A gate on its present head. */
  Gate,
  /** An open issue its own issue waits for. */
  Issue,
  /** The diagnosis of a head two runs could not repair. */
  Diagnosis,
}

/** One answer: a step, and for {@link Step.Wait} what it waits for. */
export interface NextStep {
  step: Step
  waitFor: WaitFor | null
}

const act = (step: Step): NextStep => ({ step, waitFor: null })
const wait = (waitFor: WaitFor): NextStep => ({ step: Step.Wait, waitFor })

/**
 * The next step of a pull request, from its facts alone. The checks run top to bottom and the first
 * that applies decides: who holds it, then its branch, its checks, its default branch, the merge.
 * Whose turn it is among a repository's pull requests is no fact of one of them, so a step can be
 * right and still wait for its turn. A step that acts needs a known gate, base and hand, and a run
 * needs its issues read too: without them the pull request is read first.
 */
export function nextStep(facts: PullFacts): NextStep {
  const next = decide(facts)
  const acts = next.step !== Step.Wait && next.step !== Step.AskOwner
  const unsure = facts.gated === null || facts.byHand === null || facts.base === null ||
    (next.step === Step.Repair && facts.issues === null)
  return acts && unsure ? wait(WaitFor.Answer) : next
}

function decide(facts: PullFacts): NextStep {
  if (facts.stopped) return act(Step.AskOwner)
  if (facts.updating || facts.lead === LeadState.Live) return wait(WaitFor.Run)
  if (facts.ciFull) return wait(WaitFor.Room)
  if (facts.failedRead || facts.read === Read.None) return wait(WaitFor.Answer)
  if (facts.open === false || facts.gated === false) return wait(WaitFor.Gate)
  if (facts.draft || facts.byHand || facts.base === Base.Other) return act(Step.AskOwner)
  if (facts.issues === Issues.Owner) return act(Step.AskOwner)
  if (facts.issues === Issues.Unread) return wait(WaitFor.Answer)
  if (facts.base === Base.Changed) return repair(facts)
  if (facts.mergeable === Mergeable.Conflict) {
    return facts.acts.includes(RedAct.Conflict) ? wait(WaitFor.Run) : act(Step.UpdateBranch)
  }
  if (facts.mergeable !== Mergeable.Yes) return wait(WaitFor.Answer)
  if (facts.wip) return act(Step.DropWip)
  if (facts.checks === null) return wait(WaitFor.Answer)
  if (facts.checks === Checks.Red) return redStep(facts)
  if (facts.checks === Checks.NoCi || facts.checks === Checks.Approval) return act(Step.AskOwner)
  if (facts.needsBase && facts.issues === Issues.Free && facts.merging) {
    return act(Step.UpdateBranch)
  }
  if (facts.checks !== Checks.Green) {
    return facts.overdue && !facts.reposted ? repair(facts) : wait(WaitFor.Checks)
  }
  if (facts.staleTip || facts.main === null || facts.main === Main.Unread) return wait(WaitFor.Main)
  if (facts.main === Main.Red && !facts.fixesRedMain) return wait(WaitFor.Main)
  if (!facts.merging) return act(Step.AskOwner)
  if (facts.issues === null) return wait(WaitFor.Answer)
  if (facts.behind) return act(Step.UpdateBranch)
  if (
    facts.push === Push.Pending || facts.push === Push.Missing ||
    (facts.mergeAll && facts.push === Push.None)
  ) {
    if (!facts.mergeAll || !facts.lastPushGreen) return wait(WaitFor.Main)
  }
  if (facts.push === Push.Red && !facts.fixesRedMain) return wait(WaitFor.Main)
  if (facts.refused) return repair(facts)
  return act(Step.Merge)
}

/** The step of a red head: its default branch first, then one restart, then a run. */
function redStep(facts: PullFacts): NextStep {
  if ((facts.main === Main.Red || facts.heldForMain) && !facts.fixesRedMain) {
    return wait(WaitFor.Main)
  }
  if (facts.redBase && !facts.acts.includes(RedAct.MainMerged)) return act(Step.UpdateBranch)
  const again = !facts.acts.includes(RedAct.Restarted)
  switch (facts.red) {
    case RedKind.Restart:
    case RedKind.Rerun:
      return again ? act(Step.RestartChecks) : repair(facts)
    case RedKind.Canceled:
      if (again) return act(Step.RestartChecks)
      return facts.overdue ? repair(facts) : wait(WaitFor.Checks)
    case RedKind.Unread:
      return facts.unread ? repair(facts) : wait(WaitFor.Answer)
    case null:
      return wait(WaitFor.Answer)
    default:
      return repair(facts)
  }
}

/** A run on it, unless two ended without a repair, its issues hold it or there is no room. */
function repair({ lead, acts, room, issues }: PullFacts): NextStep {
  if (lead === LeadState.Ended && acts.includes(RedAct.Retaken)) return wait(WaitFor.Diagnosis)
  if (acts.includes(RedAct.Stuck)) return wait(WaitFor.Run)
  if (issues === Issues.Blocked) return wait(WaitFor.Issue)
  return room === false ? wait(WaitFor.Room) : act(Step.Repair)
}

/**
 * What merge on green's log line about a pull request says it did, by the first pattern that fits.
 * A pull request held for its turn counts as the step it waits to take.
 */
const LINES: readonly (readonly [RegExp, NextStep])[] = [
  [/^merged at /, act(Step.Merge)],
  [/^(held: gh could not merge it|failed: .* tries at )/, act(Step.Merge)],
  [/^held: waiting for the previous merge's push/, act(Step.Merge)],
  [/^dropped \[WIP\]/, act(Step.DropWip)],
  [/^(merged|merging) \S+ into its branch/, act(Step.UpdateBranch)],
  [/^held: its branch update from an earlier pass still runs/, wait(WaitFor.Run)],
  [/^held: \S+ moved on in a file it changes/, act(Step.UpdateBranch)],
  [/^(restarted |redelivered |.* refused the restart of )/, act(Step.RestartChecks)],
  [/^held: \d+ pending workflows and its /, wait(WaitFor.Room)],
  [/^started a lead run/, act(Step.Repair)],
  [/^lead run not started/, wait(WaitFor.Room)],
  [/^held: no room for a lead run/, wait(WaitFor.Room)],
  [/^held: a lead run already took /, wait(WaitFor.Run)],
  [/^held: red head \S+ awaits diagnosis/, wait(WaitFor.Diagnosis)],
  [
    /^held: (it is a draft|it awaits approval|owner label|CI needs|this branch needs|its (author|base)|merging on green is off|manual merge only)/,
    act(Step.AskOwner),
  ],
  [/^held: no CI reports to GitHub/, act(Step.AskOwner)],
  [/^held: its issue \S+ is gone$/, act(Step.AskOwner)],
  [/^held: .* (is labelled manual|is open for the same issue|is closed as )/, act(Step.AskOwner)],
  [/^held: (it is [A-Z]+$|its head moved|its head has no passed gate)/, wait(WaitFor.Gate)],
  [/^held: \S+#\d+ waits on /, wait(WaitFor.Issue)],
  [/^held: (main |no commit of main |its failed steps .* also failed on main)/, wait(WaitFor.Main)],
  [/^held: waiting for (main to advance|ci\/)/, wait(WaitFor.Main)],
  [/^held: .*(could not be read|gh could not read|GitHub says it is )/, wait(WaitFor.Answer)],
  [/^held: .*\(\d+ of \d+ tries at /, wait(WaitFor.Answer)],
  [/^failed: /, wait(WaitFor.Answer)],
  [
    /^held: .*(not green|its head has no |only its wip check ran|a full run is (queued|still active)|canceled again)/,
    wait(WaitFor.Checks),
  ],
]

/** What merge on green did, read from `line` without its reference, or `null` for no known line. */
export function stepOfLine(line: string): NextStep | null {
  return LINES.find(([pattern]) => pattern.test(line))?.[1] ?? null
}
