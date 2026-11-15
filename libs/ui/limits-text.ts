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
  budgetTitle: `Daily budget`,
  budgetHelp:
    `The most the lead spends in a day, across every project. Once today's spend reaches it, runs already going finish and no new one starts until midnight.`,
  budgetLabel: `Daily budget`,
  spentToday: (amount: string) => `${amount} spent today`,
  budgetError: `Couldn't load the daily budget. Check your connection, then try again.`,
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
  off: PROJECT_TEXT.off,
  undo: PROJECT_TEXT.undo,
} as const
