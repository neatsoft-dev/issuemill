/**
 * The Limits page's words (spy4x/ringmaster-prototype#288), in the spec's copy. English only, as
 * other Issuemill screens still are: the page joins the `app` catalog when it is translated, as a
 * project's page did (`Project.*`).
 *
 * @module
 */
import {
  DEFAULT_CI_PENDING,
  DEFAULT_FINISH_CAP,
  DEFAULT_PRESSURE_PERCENT,
  MAX_LOAD_COUNT,
  MAX_PRESSURE_PERCENT,
  Provider,
} from "@domain/engine"
import { AGENT_NAMES } from "./account-label.tsx"

/** A lead limit or ceiling of 0, as the stepper shows it. */
const OFF = `Off`

/** A CPU pressure limit in a sentence: `40%`, or `off` for 0. */
const percent = (n: number) => n === 0 ? `off` : `${n}%`
/** A CI backlog limit in a sentence: `4`, or `off` for 0. */
const count = (n: number) => n === 0 ? `off` : `${n}`
/** A finishing-run cap in a sentence: `2`, or `none` for 0. */
const cap = (n: number) => n === 0 ? `none` : `${n}`
/** "CPU above 40% · CI above 4", each limit of 0 read as off. */
const pair = (pressure: number, ci: number) =>
  `${pressure === 0 ? `CPU off` : `CPU above ${pressure}%`} · ${
    ci === 0 ? `CI off` : `CI above ${ci}`
  }`

/** Every fixed string of the Limits page. */
export const LIMITS_TEXT = {
  title: `Limits`,
  subtitle: `What the lead may spend and run`,
  loading: `Loading limits`,
  retry: `Try again`,
  offline: `You're offline. Connect to change limits.`,
  engineTitle: `Engine`,
  engineHelp:
    `Pause stops new runs; runs already going finish. The ceiling caps lead runs across every project.`,
  pauseLabel: `Pause`,
  engineRunning: `Running`,
  pausedFor: (reason: string) => `Paused: ${reason}`,
  pauseOpen: `Pause…`,
  resume: `Resume`,
  pauseTitle: `Pause the engine?`,
  pausedUntil: `Paused until`,
  pauseBody: `No new run starts while the engine is paused. Runs already going finish.`,
  pauseEndLegend: `Resume`,
  /** The pause dialog's end choices, in order: minutes from now, tomorrow 09:00, or no end. */
  pauseEnds: [
    { value: `30`, label: `In 30 min` },
    { value: `60`, label: `In 1 hour` },
    { value: `120`, label: `In 2 hours` },
    { value: `240`, label: `In 4 hours` },
    { value: `480`, label: `In 8 hours` },
    { value: `tomorrow`, label: `Tomorrow 09:00` },
    { value: `never`, label: `Until I resume` },
  ],
  pauseConfirm: `Pause`,
  reasonLabel: `Reason`,
  reasonEmpty: `Say why you pause the engine.`,
  reasonLong: (max: number) => `Keep the reason to ${max} characters.`,
  resumeTitle: `Resume the engine?`,
  resumeBody: `New runs start again.`,
  resumeConfirm: `Resume`,
  cancel: `Cancel`,
  paused: `Engine paused.`,
  resumed: `Engine resumed.`,
  pauseFailed: `Couldn't change the pause. Check your connection, then try again.`,
  ceilingLabel: `Lead ceiling`,
  ceilingHelp: `The most lead runs at once across every project. Off: no ceiling.`,
  /** 0 reads "Off", as the stepper shows it. */
  ceilingSet: (n: number) => `Lead ceiling set to ${n || OFF}.`,
  ceilingIs: (n: number) => `Lead ceiling is ${n || OFF}.`,
  ceilingFailed: `Couldn't change the lead ceiling. Check your connection, then try again.`,
  live: `Live`,
  liveOf: (name: string) => `Live: ${name}`,
  liveTitle: (name: string) => `Set ${name} live?`,
  liveBody: `Issuemill can start runs and merge pull requests as your settings allow.`,
  liveConfirm: `Set live`,
  liveOffTitle: (name: string) => `Turn off Live for ${name}?`,
  liveOffBody: `Issuemill won’t start new runs or merge pull requests. Existing runs can finish.`,
  liveOffConfirm: `Turn off Live`,
  isLive: (name: string) => `${name} is live.`,
  isLiveOff: (name: string) => `Live is off for ${name}.`,
  liveFailed: `Couldn't change Live. Check your connection, then try again.`,
  spentToday: (amount: string) => `${amount} spent today`,
  spentOfLimit: (spend: string, limit: string) => `${spend} of ${limit} spent today`,
  groupLimitNear: (left: string) => `Close to its limit: ${left} left today.`,
  groupLimitsTitle: `Group limits`,
  groupLimitsHelp:
    `The most each group's projects spend in a day. Once a group reaches its limit, its runs already going finish and its projects start nothing new until midnight; other groups go on.`,
  groupLimitAt: `At its limit: its projects start nothing new today.`,
  groupLimitUnset: `No limit set yet, so its projects start nothing. Set one to let them run.`,
  groupLimitEdit: (group: string) => (amount: string) =>
    `Change ${group}'s daily limit, now ${amount}`,
  groupLimitInput: (group: string) => `${group}'s daily limit in dollars`,
  groupLimitSet: (group: string, amount: string) => `${group}'s daily limit set to ${amount}.`,
  groupLimitIs: (group: string, amount: string) => `${group}'s daily limit is ${amount}.`,
  groupLimitFailed:
    `Couldn't change the group's daily limit. Check your connection, then try again.`,
  accountsTitle: `Accounts`,
  accountsHelp:
    `Each account's session and weekly usage, for your information: each group's daily limit decides what runs. When an account hits its usage limit, its projects start nothing new until the time its row shows; the others go on. Pause stops new runs on an account; runs already going finish.`,
  pausedPrefix: `Paused:`,
  accountPauseOpenFor: (name: string) => `Pause ${name}`,
  accountResumeFor: (name: string) => `Resume ${name}`,
  accountPauseTitle: (name: string) => `Pause ${name}?`,
  accountPauseBody:
    `No new run starts on this account while it's paused. Runs already going finish. If its group has other accounts, new work moves to the next one.`,
  accountReasonEmpty: (name: string) => `Say why you pause ${name}.`,
  pauseEndWeeklyResetLead: `Weekly reset (`,
  pauseEndResetPassed: `That weekly reset already passed. Pick another resume time.`,
  accountResumeTitle: (name: string) => `Resume ${name}?`,
  accountResumeBody: `New runs can start on this account again.`,
  accountPaused: (name: string) => `${name} paused.`,
  accountResumed: (name: string) => `${name} resumed.`,
  accountPauseFailed: `Couldn't change the account's pause. Check your connection, then try again.`,
  /** The coding agent an account is signed in to, as the row names it: "Agent: Codex". */
  accountAgent: (provider: Provider) => `Agent: ${AGENT_NAMES[provider]}`,
  accountUsage: (session: number, weekly: number) => `Session ${session}% · week ${weekly}%`,
  accountNotRead: `No recent run reported its usage.`,
  /** "Behind pace: 62% of the week left", before " · resets in 30 hours". */
  accountBehindPace: (left: number) => `Behind pace: ${left}% of the week left`,
  /** Before the relative reset, "in 30 hours", after "Behind pace: …". */
  accountResets: `resets`,
  /** "On pace", before " · week resets in 3 days". */
  accountOnPace: `On pace`,
  /** Before the relative reset, "in 3 days", after "On pace". */
  accountWeekResets: `week resets`,
  /** Before the relative past reset, "3 hours ago". */
  accountWeekReset: `Week reset`,
  /** After "Week reset 3 hours ago". */
  accountWeekNotRead: `no run has read it since`,
  accountRead: `Read`,
  accountNoSignIn: `No sign-in on this machine: its projects start nothing.`,
  accountHeld: `Refused at its usage limit. Its projects wait until`,
  accountFailHeld: `Two lead runs failed in a row. Its projects wait until`,
  accountSignInHeld: `Its provider refused the sign-in. Sign in again; its projects wait until`,
  /** Leads the account's project names, each drawn whole after it. */
  accountProjects: `Projects:`,
  accountNoProjects: `No project runs on it.`,
  /** "3 runs", "1 run". */
  accountRuns: (count: number) => `${count} ${count === 1 ? `run` : `runs`}`,
  /** "5 merged PRs", "1 merged PR". */
  accountMerged: (count: number) => `${count} merged ${count === 1 ? `PR` : `PRs`}`,
  /** "$4.20 of the group's $50": the account's spend today against its group's daily limit. */
  accountOfGroupLimit: (spend: string, limit: string) => `${spend} of the group's ${limit}`,
  /** "Today: 3 runs · 1 merged PR · $4.20 of the group's $50". */
  accountToday: (parts: string) => `Today: ${parts}`,
  /** "7 days: 12 runs · 5 merged PRs · $31". */
  accountWeek: (parts: string) => `7 days: ${parts}`,
  accountGroup: (group: string) => `Group: ${group}`,
  accountNoGroup: `No group: it is offered to no project until you assign it.`,
  assignGroup: `Assign to group`,
  assignGroupFor: (account: string) => `Assign to group: ${account}`,
  assignNoGroups: `You belong to no group to assign it to.`,
  accountAssigned: (account: string, group: string) => `${account} assigned to ${group}.`,
  accountAssignedBody: `Projects of that group can run on it now.`,
  assignFailed: `Couldn't assign the account. Check your connection, then try again.`,
  leadTitle: `Lead limits`,
  leadHelp: `The most runs the lead starts at once in each project. Off: none.`,
  leadLimitOf: (name: string) => `Lead limit of ${name}`,
  running: (n: number, text: string) => n === 0 ? `None running` : `${text} running`,
  viewProject: `View project`,
  viewProjectLabel: (name: string) => `View ${name}`,
  projectsError: `Couldn't load projects. Check your connection, then try again.`,
  projectsRefused: `The server refused to show these limits. Sign in again, or try again later.`,
  emptyTitle: `No projects yet`,
  emptyBody: `Add a project, then set how many runs the lead starts in it.`,
  addProject: `Add project`,
  /** 0 reads "Off", as the stepper shows it. */
  leadLimitSet: (name: string, n: number) => `${name}: lead limit set to ${n || OFF}.`,
  leadLimitIs: (name: string, n: number) => `${name}: lead limit is ${n || OFF}.`,
  leadLimitAlready: `It was set elsewhere already, so there is nothing to undo.`,
  /** Starts the line under a setting: "Changed by Ada Lovelace, 3 days ago". */
  changedBy: `Changed by`,
  /** In a project's row, which holds two settings, each line names its own. */
  leadLimitChangedBy: `Lead limit changed by`,
  liveChangedBy: `Live changed by`,
  /** Who, when no signed-in person made the change, such as a script. */
  byEngine: `the engine`,
  /** Who, when the account that made it was deleted since. */
  byDeleted: `a deleted account`,
  loadTitle: `Load hold`,
  loadHelp: `When the machine or CI is busy, the engine holds new runs. Runs already going finish.`,
  loadLabel: `Limits`,
  loadAll: (pressure: number, ci: number) => `Hold every new run: ${pair(pressure, ci)}`,
  loadFocus: (pressure: number, ci: number) => `Only the focus project: ${pair(pressure, ci)}`,
  loadFinish: (n: number) => `Finishing runs during a hold: ${n === 0 ? `none` : `${n} at once`}`,
  loadOpen: `Change…`,
  loadOpenLabel: `Change load limits`,
  loadDialogTitle: `Change load limits`,
  loadSave: `Save`,
  loadSaving: `Saving…`,
  loadAllLegend: `Hold every new run`,
  loadFocusLegend: `Only the focus project starts`,
  loadFinishLegend: `Finishing runs during a hold`,
  loadFinishHelp:
    `A finishing run continues earlier work or finishes a merge. It may start during a hold.`,
  loadPressure: `CPU pressure above`,
  loadCi: `CI workflows waiting above`,
  loadPressureFocus: `CPU pressure above, focus only`,
  loadCiFocus: `CI workflows waiting above, focus only`,
  loadFinishCap: `At once, at most`,
  loadPressureHint: `0 to ${MAX_PRESSURE_PERCENT} %. 0: off. Default ${DEFAULT_PRESSURE_PERCENT}.`,
  loadCiHint: `0 to ${MAX_LOAD_COUNT}. 0: off. Default ${DEFAULT_CI_PENDING}.`,
  loadPressureFocusHint: `0 to ${MAX_PRESSURE_PERCENT} %. 0: off. Set it below the first limit.`,
  loadCiFocusHint: `0 to ${MAX_LOAD_COUNT}. 0: off. Set it below the first limit.`,
  loadFinishCapHint: `0 to ${MAX_LOAD_COUNT}. 0: none. Default ${DEFAULT_FINISH_CAP}.`,
  loadWhole: (max: number) => `Enter a whole number from 0 to ${max}.`,
  loadNeverActs: `At or above the first limit, this never acts.`,
  loadOffline: `You're offline. Connect to save.`,
  loadCopy: `Not live. Save once the server answers.`,
  loadSet: `Load limits set.`,
  loadAlready: `Load limits are already set.`,
  loadFailed: `Couldn't change the load limits. Check your connection, then try again.`,
  /** Each changed limit, as the toast after a save lists it: "CPU: 40% → 60%." */
  loadChanged: {
    pressure: (from: number, to: number) => `CPU: ${percent(from)} → ${percent(to)}.`,
    ci: (from: number, to: number) => `CI: ${count(from)} → ${count(to)}.`,
    pressureOther: (from: number, to: number) =>
      `Focus only, CPU: ${percent(from)} → ${percent(to)}.`,
    ciOther: (from: number, to: number) => `Focus only, CI: ${count(from)} → ${count(to)}.`,
    finishCap: (from: number, to: number) => `Finishing runs at once: ${cap(from)} → ${cap(to)}.`,
  },
  pushesTitle: `Pushes`,
  pushesHelp: `The engine sends a push through ntfy when something needs you.`,
  pushesLoading: `Loading pushes`,
  pushesError: `Couldn't read whether pushes are on.`,
  pushesRefused: `Only an administrator can see pushes.`,
  pushesLabel: `Pushes`,
  pushesUnknown: `The engine has not checked pushes yet.`,
  pushesOff: (reason: string) => `Pushes are off: ${reason}`,
  pushesSetUp: `Set ENGINE_NTFY_URL and ENGINE_NTFY_TOPIC in infra/envs/.env.`,
  pushesTo: `Pushes go to`,
  pushesTestTopic: `This is a test topic, not the live one.`,
  pushesTest: `Send a test push`,
  pushesSending: `Sending…`,
  pushesWaiting: `Waiting for the engine to send it…`,
  pushesNoOutcome: `The engine took it but recorded no outcome.`,
  pushesSent: `Sent`,
  pushesNotSent: (detail: string) => `Not sent: ${detail}`,
  pushesFailed: `Couldn't ask for a test push. Check your connection, then try again.`,
  off: OFF,
  undo: `Undo`,
} as const
