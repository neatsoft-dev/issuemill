/**
 * The Limits page's words (spy4x/ringmaster#288), in the spec's copy. English only, as the rest of
 * Ringmaster's screens (`engine-overview-text.ts`): the page joins the catalogs when Ringmaster is
 * translated.
 *
 * @module
 */
import { PROJECT_TEXT } from "./project-text.ts"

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
  pauseBody: `No new run starts until you resume. Runs already going finish.`,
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
  ceilingSet: (n: number) => `Lead ceiling set to ${n || PROJECT_TEXT.off}.`,
  ceilingIs: (n: number) => `Lead ceiling is ${n || PROJECT_TEXT.off}.`,
  ceilingFailed: `Couldn't change the lead ceiling. Check your connection, then try again.`,
  live: `Live`,
  liveOf: (name: string) => `Live: ${name}`,
  liveTitle: (name: string) => `Set ${name} live?`,
  liveBody: (name: string) =>
    `The new engine starts runs in ${name}. The old engine should stop running there.`,
  liveConfirm: `Set live`,
  shadowTitle: (name: string) => `Put ${name} back in shadow mode?`,
  shadowBody: (name: string) =>
    `The new engine stops starting runs in ${name} and only compares with the old one.`,
  shadowConfirm: `Back to shadow`,
  isLive: (name: string) => `${name} is live.`,
  isShadow: (name: string) => `${name} is in shadow mode.`,
  liveFailed: `Couldn't change live mode. Check your connection, then try again.`,
  budgetTitle: `Daily budget`,
  budgetHelp:
    `The most the lead spends in a day, across every project. Once today's spend reaches it, runs already going finish and no new one starts until midnight.`,
  budgetLabel: `Daily budget`,
  spentToday: (amount: string) => `${amount} spent today`,
  budgetError: `Couldn't load the daily budget. Check your connection, then try again.`,
  accountsTitle: `Claude accounts`,
  accountsHelp: (session: number, weekly: number) =>
    `Each account has its own usage. At ${session}% of its session or ${weekly}% of its week, its projects start nothing new; the others go on.`,
  accountUsage: (session: number, weekly: number) => `Session ${session}% · week ${weekly}%`,
  accountNotRead: `No recent run reported its usage: its projects start without a usage check.`,
  accountUnknown: `Usage unknown: its projects start nothing until it can be read.`,
  accountRead: `Read`,
  accountNoSignIn: `No sign-in on this machine: its projects start nothing.`,
  accountOver: `Over its limit: its projects start nothing new.`,
  accountProjects: (names: string) => `Projects: ${names}`,
  accountNoProjects: `No project runs on it.`,
  leadTitle: `Lead limits`,
  leadHelp: `The most runs the lead starts at once in each project. Off: none.`,
  leadLimitOf: (name: string) => `Lead limit of ${name}`,
  running: (n: number, text: string) => n === 0 ? `None running` : `${text} running`,
  viewProject: `View project`,
  viewProjectLabel: (name: string) => `View ${name}`,
  projectsError: `Couldn't load projects. Check your connection, then try again.`,
  emptyTitle: `No projects yet`,
  emptyBody: `Add a project, then set how many runs the lead starts in it.`,
  addProject: PROJECT_TEXT.addProject,
  /** 0 reads "Off", as the stepper shows it. */
  leadLimitSet: (name: string, n: number) => `${name}: lead limit set to ${n || PROJECT_TEXT.off}.`,
  leadLimitIs: (name: string, n: number) => `${name}: lead limit is ${n || PROJECT_TEXT.off}.`,
  leadLimitAlready: PROJECT_TEXT.leadLimitAlready,
  /** Starts the line under a setting: "Changed by Ada Lovelace, 3 days ago". */
  changedBy: `Changed by`,
  /** In a project's row, which holds two settings, each line names its own. */
  leadLimitChangedBy: `Lead limit changed by`,
  liveChangedBy: `Live changed by`,
  /** Who, when the engine made the change itself (its failure pause). */
  byEngine: `the engine`,
  /** Who, when the account that made it was deleted since. */
  byDeleted: `a deleted account`,
  off: PROJECT_TEXT.off,
  undo: PROJECT_TEXT.undo,
} as const
