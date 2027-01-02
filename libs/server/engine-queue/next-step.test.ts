import { expect } from "@std/expect"
import { RedKind } from "./ci-flake.ts"
import { Issues, LeadState, RedAct } from "./merge-green.ts"
import {
  Base,
  Checks,
  Main,
  Mergeable,
  type NextStep,
  nextStep,
  type PullFacts,
  Push,
  Read,
  Step,
  stepOfLine,
  WaitFor,
} from "./next-step.ts"

/** A pull request nothing holds. */
const READY: PullFacts = {
  read: Read.Fresh,
  failedRead: false,
  staleTip: false,
  open: true,
  gated: true,
  draft: false,
  wip: false,
  byHand: false,
  base: Base.Main,
  issues: Issues.Free,
  mergeable: Mergeable.Yes,
  behind: false,
  updating: false,
  ciFull: false,
  needsBase: false,
  redBase: null,
  mergeAll: false,
  lastPushGreen: null,
  checks: Checks.Green,
  red: null,
  overdue: null,
  main: Main.Green,
  push: Push.Green,
  fixesRedMain: false,
  stopped: false,
  merging: true,
  lead: null,
  acts: [],
  refused: null,
  unread: null,
  room: null,
}

const act = (step: Step): NextStep => ({ step, waitFor: null })
const wait = (waitFor: WaitFor): NextStep => ({ step: Step.Wait, waitFor })
const red = (kind: RedKind, over: Partial<PullFacts> = {}): Partial<PullFacts> => ({
  checks: Checks.Red,
  red: kind,
  ...over,
})

const CASES: [string, Partial<PullFacts>, NextStep][] = [
  [`nothing holds it`, {}, act(Step.Merge)],
  [`its project is stopped`, { stopped: true }, act(Step.AskOwner)],
  [`a run works on it`, { lead: LeadState.Live, checks: Checks.Red }, wait(WaitFor.Run)],
  [`nothing was read`, { read: Read.None }, wait(WaitFor.Answer)],
  [`it is closed`, { open: false }, wait(WaitFor.Gate)],
  [`its head moved after the gate`, { gated: false }, wait(WaitFor.Gate)],
  [`it is a draft`, { draft: true }, act(Step.AskOwner)],
  [`only a person may merge it`, { byHand: true }, act(Step.AskOwner)],
  [`nobody read whether its gate still holds`, { gated: null }, wait(WaitFor.Answer)],
  [`nobody read whether only a person may merge it`, { byHand: null }, wait(WaitFor.Answer)],
  [
    `it conflicts and nobody read who may move it`,
    { mergeable: Mergeable.Conflict, byHand: null },
    wait(WaitFor.Answer),
  ],
  [`its checks run and nobody read its labels`, {
    byHand: null,
    checks: Checks.Pending,
  }, wait(WaitFor.Checks)],
  [`its base is another branch`, { base: Base.Other }, act(Step.AskOwner)],
  [`its base changed after the gate`, { base: Base.Changed }, act(Step.Repair)],
  [`nobody read its base`, { base: null }, wait(WaitFor.Answer)],
  [`its issue is the owner's`, { issues: Issues.Owner }, act(Step.AskOwner)],
  [`its issue could not be read`, { issues: Issues.Unread }, wait(WaitFor.Answer)],
  [`nobody read its issue`, { issues: null }, wait(WaitFor.Answer)],
  [`another issue blocks its issue`, { issues: Issues.Blocked }, act(Step.Merge)],
  [`it conflicts`, { mergeable: Mergeable.Conflict }, act(Step.UpdateBranch)],
  [
    `it conflicts and a run took that`,
    { mergeable: Mergeable.Conflict, acts: [RedAct.Conflict] },
    wait(WaitFor.Run),
  ],
  [`GitHub has not worked out the merge`, { mergeable: Mergeable.Unknown }, wait(WaitFor.Answer)],
  [`its title says [WIP]`, { wip: true, checks: Checks.OnlyWip }, act(Step.DropWip)],
  [`its checks run`, { checks: Checks.Pending }, wait(WaitFor.Checks)],
  [`its checks never came`, { checks: Checks.None }, wait(WaitFor.Checks)],
  [`its checks could not be told`, { checks: null }, wait(WaitFor.Answer)],
  [`its checks run for too long`, { checks: Checks.Pending, overdue: true }, act(Step.Repair)],
  [
    `its checks run for too long and a stale status was reposted`,
    { checks: Checks.Pending, overdue: true, reposted: true },
    wait(WaitFor.Checks),
  ],
  [
    `its checks run for too long and reposted is false`,
    { checks: Checks.Pending, overdue: true, reposted: false },
    act(Step.Repair),
  ],
  [`its project has no checks at all`, { checks: Checks.NoCi }, act(Step.AskOwner)],
  [`main could not be read`, { main: Main.Unread }, wait(WaitFor.Main)],
  [`main is red`, { main: Main.Red }, wait(WaitFor.Main)],
  [`main is red and it repairs that`, { main: Main.Red, fixesRedMain: true }, act(Step.Merge)],
  [`its project merges by hand`, { merging: false }, act(Step.AskOwner)],
  [`its base moved`, { behind: true }, act(Step.UpdateBranch)],
  [`the push of the last merge runs`, { push: Push.Pending }, wait(WaitFor.Main)],
  [`the push of the last merge is red`, { push: Push.Red }, wait(WaitFor.Main)],
  [`its repository has no push checks`, { push: Push.None }, act(Step.Merge)],
  [`GitHub refused the merge too often`, { refused: true }, act(Step.Repair)],
  [`GitHub refused it and there is no room`, { refused: true, room: false }, wait(WaitFor.Room)],
  [
    `GitHub refused it and a run was started for that`,
    { refused: true, acts: [RedAct.Stuck] },
    wait(WaitFor.Run),
  ],
  [`its code is red`, red(RedKind.Lead), act(Step.Repair)],
  [`it is red and nobody read why`, { checks: Checks.Red }, wait(WaitFor.Answer)],
  [
    `it is red and another issue blocks its issue`,
    red(RedKind.Lead, { issues: Issues.Blocked }),
    wait(WaitFor.Issue),
  ],
  [
    `it is red and its issue is the owner's`,
    red(RedKind.Lead, { issues: Issues.Owner }),
    act(Step.AskOwner),
  ],
  [
    `it is red and nobody read its issue`,
    red(RedKind.Lead, { issues: null }),
    wait(WaitFor.Answer),
  ],
  [`it is red and there is no room`, red(RedKind.Lead, { room: false }), wait(WaitFor.Room)],
  [`it is red and so is main`, red(RedKind.Lead, { main: Main.Red }), wait(WaitFor.Main)],
  [
    `it is red and two runs could not repair it`,
    red(RedKind.Lead, { lead: LeadState.Ended, acts: [RedAct.Lead, RedAct.Retaken] }),
    wait(WaitFor.Diagnosis),
  ],
  [`its checks hit a fault of the CI`, red(RedKind.Restart), act(Step.RestartChecks)],
  [
    `the fault came back after a restart`,
    red(RedKind.Restart, { acts: [RedAct.Restarted] }),
    act(Step.Repair),
  ],
  [`its red checks were canceled`, red(RedKind.Canceled), act(Step.RestartChecks)],
  [
    `they were canceled again`,
    red(RedKind.Canceled, { acts: [RedAct.Restarted] }),
    wait(WaitFor.Checks),
  ],
  [
    `a manual issue holds an audit failure`,
    red(RedKind.Audit, { redBase: true, issues: Issues.Owner }),
    act(Step.AskOwner),
  ],
  [
    `an unread issue holds an audit failure`,
    red(RedKind.Audit, { redBase: true, issues: Issues.Unread }),
    wait(WaitFor.Answer),
  ],
  [`main did not pass the audit`, red(RedKind.Audit, { redBase: false }), act(Step.Repair)],
  [
    `only the audit is red and main passes it`,
    red(RedKind.Audit, { redBase: true }),
    act(Step.UpdateBranch),
  ],
  [
    `the audit is red with main merged in`,
    red(RedKind.Audit, { acts: [RedAct.MainMerged] }),
    act(Step.Repair),
  ],
  [
    `a lead red matches main's newest red commit before green`,
    red(RedKind.Lead, { redBase: true }),
    act(Step.UpdateBranch),
  ],
  [
    `a lead red has main merged in already for this main commit`,
    red(RedKind.Lead, { redBase: false, acts: [RedAct.MainMerged] }),
    act(Step.Repair),
  ],
  [
    `its failed steps match a nightly-only red main`,
    red(RedKind.Lead, { main: Main.Green, heldForMain: true }),
    wait(WaitFor.Main),
  ],
  [`the CI does not say why it is red`, red(RedKind.Unread), wait(WaitFor.Answer)],
  [`the CI never says why`, red(RedKind.Unread, { unread: true }), act(Step.Repair)],
]

for (const [name, facts, expected] of CASES) {
  Deno.test(`the next step when ${name}`, () => {
    expect(nextStep({ ...READY, ...facts })).toEqual(expected)
  })
}

const SHA = `0a1b2c3`
const LINES: [string, NextStep | null][] = [
  [`merged at ${SHA}`, act(Step.Merge)],
  [`merged at ${SHA} (now acme/new#5)`, act(Step.Merge)],
  [`held: waiting for the previous merge's push`, act(Step.Merge)],
  [`dropped [WIP], the full pipeline runs next`, act(Step.DropWip)],
  [`merging acme/shop#5 into its branch off the pass`, act(Step.UpdateBranch)],
  [
    `merged main into its branch and pushed ${SHA}, the gate marker moved to it`,
    act(Step.UpdateBranch),
  ],
  [`restarted 1 pipeline(s) on network at ${SHA}`, act(Step.RestartChecks)],
  [`started a lead run: {"id":"x"}`, act(Step.Repair)],
  [`lead run not started: no account`, wait(WaitFor.Room)],
  [`held: no room for a lead run: 3 of 3`, wait(WaitFor.Room)],
  [`held: a lead run already took its conflicting head ${SHA}`, wait(WaitFor.Run)],
  [`held: red head ${SHA} awaits diagnosis`, wait(WaitFor.Diagnosis)],
  [`held: it is a draft`, act(Step.AskOwner)],
  [`held: acme/shop#4 is labelled manual`, act(Step.AskOwner)],
  [`held: acme/shop#6 is open for the same issue acme/shop#4`, act(Step.AskOwner)],
  [`held: its base is not the default branch`, act(Step.AskOwner)],
  [`held: its issue acme/shop#4 is gone`, act(Step.AskOwner)],
  [`held: its issue acme/shop#4 is closed as not planned`, act(Step.AskOwner)],
  [`held: its issue acme/shop#4 could not be read: HTTP 502`, wait(WaitFor.Answer)],
  [`held: gh could not read what blocks acme/shop#4`, wait(WaitFor.Answer)],
  [`held: it is MERGED`, wait(WaitFor.Gate)],
  [`held: its head moved after the gate`, wait(WaitFor.Gate)],
  [`held: acme/shop#5 waits on acme/shop#3`, wait(WaitFor.Issue)],
  [`held: main is red at ${SHA}; fix issue acme/shop#9`, wait(WaitFor.Main)],
  [`held: main checks do not match the tip of main`, wait(WaitFor.Main)],
  [`held: GitHub says it is UNKNOWN`, wait(WaitFor.Answer)],
  [`failed: gh: 502`, wait(WaitFor.Answer)],
  [`held: 2 check(s) are not green`, wait(WaitFor.Checks)],
  [`held: its head has no checks`, wait(WaitFor.Checks)],
  [
    `held: a full run is queued in Woodpecker at ${SHA}, so it waits without a lead run`,
    wait(WaitFor.Checks),
  ],
  [`held: a full run is still active at ${SHA}`, wait(WaitFor.Checks)],
  [
    `held: its red pipelines were canceled again after one restart`,
    wait(WaitFor.Checks),
  ],
  [`something nobody wrote yet`, null],
]

for (const [line, expected] of LINES) {
  Deno.test(`the step of the line "${line}"`, () => expect(stepOfLine(line)).toEqual(expected))
}
