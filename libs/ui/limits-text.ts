/**
 * The Limits page's words (spy4x/ringmaster-prototype#288), in the spec's copy. English only, as
 * other Issuemill screens still are: the page joins the `app` catalog when it is translated, as a
 * project's page did (`Project.*`).
 *
 * @module
 */
import {
  DEFAULT_PRESSURE_PERCENT,
  MAX_PRESSURE_PERCENT,
  PAUSE_UNTIL_MAX_DAYS,
  Provider,
} from "@domain/engine"
import { AGENT_NAMES } from "./account-label.tsx"

/** A ceiling of 0, as the stepper shows it. */
const OFF = `Off`
const UNLIMITED = `Unlimited`

/** A CPU pressure limit in a sentence: `40%`, or `off` for 0. */
const percent = (n: number) => n === 0 ? `off` : `${n}%`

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
  /** A future account reset goes just before the custom choices. */
  pauseEnds: [
    { value: `30`, label: `In 30 min` },
    { value: `60`, label: `In 1 hour` },
    { value: `120`, label: `In 2 hours` },
    { value: `240`, label: `In 4 hours` },
    { value: `480`, label: `In 8 hours` },
    { value: `tomorrow`, label: `Tomorrow 09:00` },
    { value: `duration`, label: `In hours and minutes` },
    { value: `date`, label: `At a date and time` },
    { value: `never`, label: `Until I resume` },
  ],
  pauseConfirm: `Pause`,
  hours: `Hours`,
  minutes: `Minutes`,
  date: `Date and time`,
  resumes: `Resumes`,
  noEnd: `Stays paused until you resume it.`,
  whole: `Use whole numbers, 0 or more.`,
  tooShort: `Enter at least 1 minute.`,
  tooLong: `A pause can last ${PAUSE_UNTIL_MAX_DAYS} days at most.`,
  missingDate: `Pick a date and time.`,
  passed: `That time has passed. Pick a later one.`,
  tooLate: `Pick a time within ${PAUSE_UNTIL_MAX_DAYS} days.`,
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
  ceilingHelp:
    `Maximum simultaneous lead runs across all projects. Off removes this ceiling. Project limits still apply.`,
  /** 0 reads "Off", as the stepper shows it. */
  ceilingSet: (n: number) => `Lead ceiling set to ${n || OFF}.`,
  ceilingIs: (n: number) => `Lead ceiling is ${n || OFF}.`,
  ceilingFailed: `Couldn't change the lead ceiling. Check your connection, then try again.`,
  live: `Automation`,
  liveHelp:
    `Automation allows new runs and automatic merges. Turning it off stops both. Existing runs can finish.`,
  on: `On`,
  liveOf: (name: string) => `Automation: ${name}`,
  liveTitle: (name: string) => `Turn on Automation for ${name}?`,
  liveBody: `Issuemill can start runs and merge pull requests as your settings allow.`,
  liveConfirm: `Turn on Automation`,
  liveOffTitle: (name: string) => `Turn off Automation for ${name}?`,
  liveOffBody: `Issuemill won’t start new runs or merge pull requests. Existing runs can finish.`,
  liveOffConfirm: `Turn off Automation`,
  isLive: (name: string) => `Automation is on for ${name}.`,
  isLiveOff: (name: string) => `Automation is off for ${name}.`,
  liveFailed: `Couldn't change Automation. Check your connection, then try again.`,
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
  leadHelp:
    `Lead limit caps regular runs. Runs that unblock issues and some merge follow-ups can exceed this limit. 0 means Unlimited. Shared limits still apply.`,
  leadLimitOf: (name: string) => `Lead limit of ${name}`,
  running: (n: number, text: string) => n === 0 ? `None running` : `${text} running`,
  viewProject: `View project`,
  viewProjectLabel: (name: string) => `View ${name}`,
  projectsError: `Couldn't load projects. Check your connection, then try again.`,
  projectsRefused: `The server refused to show these limits. Sign in again, or try again later.`,
  emptyTitle: `No projects yet`,
  emptyBody: `Add a project, then turn on Automation to allow new runs and automatic merges.`,
  addProject: `Add project`,
  unlimited: UNLIMITED,
  leadLimitSet: (name: string, n: number) => `${name}: lead limit set to ${n || UNLIMITED}.`,
  leadLimitIs: (name: string, n: number) => `${name}: lead limit is ${n || UNLIMITED}.`,
  leadLimitAlready: `It was set elsewhere already, so there is nothing to undo.`,
  /** Starts the line under a setting: "Changed by Ada Lovelace, 3 days ago". */
  changed: `Changed`,
  by: `by`,
  /** In a project's row, which holds two settings, each line names its own. */
  leadLimitChanged: `Lead limit changed`,
  liveChanged: `Automation changed`,
  byEngine: `the engine`,
  sourceUnknown: `Source unknown`,
  loadTitle: `CPU limit`,
  loadHelp:
    `New work waits while the machine is busy. Repairs and runs that finish earlier work still start.`,
  loadLabel: `CPU pressure`,
  loadNow: (pressure: number) =>
    pressure === 0 ? `Off: new work never waits` : `New work waits above ${pressure}%`,
  loadOpen: `Change…`,
  loadOpenLabel: `Change the CPU limit`,
  loadDialogTitle: `Change the CPU limit`,
  loadSave: `Save`,
  loadSaving: `Saving…`,
  loadPressure: `CPU pressure above`,
  loadPressureHint: `0 to ${MAX_PRESSURE_PERCENT} %. 0: off. Default ${DEFAULT_PRESSURE_PERCENT}.`,
  loadWhole: (max: number) => `Enter a whole number from 0 to ${max}.`,
  loadOffline: `You're offline. Connect to save.`,
  loadCopy: `Not live. Save once the server answers.`,
  loadSet: `CPU limit set.`,
  loadAlready: `The CPU limit is already set.`,
  loadFailed: `Couldn't change the CPU limit. Check your connection, then try again.`,
  /** What the toast after a save says: "CPU: 40% → 60%." */
  loadChanged: (from: number, to: number) => `CPU: ${percent(from)} → ${percent(to)}.`,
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
