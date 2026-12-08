/**
 * A project's page's words (spy4x/ringmaster-prototype#287), in the spec's copy. English only, as
 * other Issuemill screens still are (`limits-text.ts`): the page joins the catalogs when it is
 * translated.
 *
 * @module
 */
import type { EngineQueueItem } from "@domain/engine"
import { LEAD_LIMIT_RAISED } from "./lead-limit-text.ts"

/** "1 issue", "3 issues": English only, until this page joins the catalogs. */
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** The highest lead limit the stepper offers, the API's `MAX_PROJECT_LEADS`. */
export const LEAD_LIMIT_MAX = 10

/** How many of the project's newest runs "Recent runs" lists; "View all" opens the rest. */
export const RECENT_RUNS_SHOWN = 10

/** Every fixed string of a project's page. */
export const PROJECT_TEXT = {
  back: `Projects`,
  loading: `Loading the project`,
  retry: `Try again`,
  error: (what: string) => `Couldn't load ${what}. Check your connection, then try again.`,
  refused: (what: string) =>
    `The server refused to show ${what}. Sign in again, or try again later.`,
  /** What each section's error names. */
  sections: {
    leadLimit: `the lead limit`,
    running: `the runs going now`,
    queue: `the queue`,
    recent: `the recent runs`,
  },
  offlineEmpty: `You're offline. This project shows here once you're back online.`,
  notFoundTitle: `Project not found`,
  notFoundBody: (name: string) =>
    `No project is called "${name}". Check the name, or add it as a project.`,
  addProject: `Add project`,
  queued: (n: string) => `${n} queued`,
  spend7: (amount: string) => `${amount} 7d`,
  leadLimit: `Lead limit`,
  off: `Off`,
  leadLimitHelp: (name: string) => `Most runs the lead starts at once in ${name}. 0: none.`,
  leadLimitOffline: `Connect to change the lead limit.`,
  leadLimitFailed: `Couldn't change the lead limit. Check your connection, then try again.`,
  /** A save the server failed on (`internal`, `timeout`): the connection is fine, so wait. */
  saveServerFailed: `The server couldn't save this change. Try again in a minute.`,
  leadLimitSet: (n: number) => `Lead limit set to ${n}.`,
  leadLimitIs: (n: number) => `Lead limit is ${n}.`,
  leadLimitAlready: `It was set elsewhere already, so there is nothing to undo.`,
  lowered: (n: number) =>
    n === 0
      ? `Runs already going finish. No new one starts while the limit is 0.`
      : `Runs already going finish. No new one starts until fewer than ${n} run.`,
  raised: LEAD_LIMIT_RAISED,
  undo: `Undo`,
  account: `Account`,
  accountHelp: (name: string) =>
    `Runs in ${name} sign in as this account, and count against its session and weekly limits.`,
  accountOffline: `Connect to change the account.`,
  accountFailed: `Couldn't change the account. Check your connection, then try again.`,
  accountSet: (name: string) => `Account set to ${name}.`,
  review: `Daily review`,
  reviewOn: `On`,
  reviewOff: `Off`,
  reviewTurnOn: `Turn on`,
  reviewTurnOff: `Turn off`,
  reviewHelp: (name: string) =>
    `Each morning an agent reads ${name}'s numbers and files at most three issues. The project needs Seed's self-improving feature.`,
  reviewOffline: `Connect to change the daily review.`,
  reviewFailed: `Couldn't change the daily review. Check your connection, then try again.`,
  reviewSet: (on: boolean) => on ? `Daily review on.` : `Daily review off.`,
  accountNext: `Runs going now keep their account. The next one signs in as this one.`,
  noSignInTitle: (name: string) => `No sign-in for account ${name}`,
  noSignInBody: (name: string) =>
    `No run of this project starts until you run claude-as ${name} --setup on this machine, or pick another account.`,
  groupAccounts: (group: string) => `In group ${group}. Only its accounts are offered.`,
  groupNoAccounts: (group: string) =>
    `In group ${group}, which has no account with a sign-in. Assign one to it on Limits.`,
  notStartingTitle: `No run of this project starts`,
  noGroupTitle: `This project belongs to no group`,
  noGroupBody:
    `No run of it starts until it has an account. Pick one, then confirm: the project joins that account's group.`,
  groupApply: (group: string) => `Put in ${group}`,
  groupApplyNone: `Pick an account first`,
  groupDeletedTitle: (name: string) => `Group ${name} was deleted`,
  groupDeletedBody: (name: string) =>
    `No run of this project starts until you move it to a group below, or restore ${name}.`,
  noGroupNone: `No group you belong to has an account with a sign-in. Assign one on Limits first.`,
  groupChoice: (account: string, group: string) => `${account} · ${group}`,
  groupSet: (group: string) => `Project moved to ${group}.`,
  groupFailed: `Couldn't move the project. Check your connection, then try again.`,
  queueTitle: (n: number) => `Queue · ${n}`,
  queueEmpty: `The queue is empty. Open issues join it at the lead's next check.`,
  waitsOn: `Waits on`,
  relationsTitle: `Relations`,
  /** "Finish #12 first: it holds up 3 issues.", around the issue's link. */
  finishFirst: [`Finish`, (n: number) => `first: it holds up ${plural(n, `issue`)}.`] as const,
  relationsGraph: `Which issues block which`,
  relationsWaitsOn: (names: string) => `Waits on ${names}`,
  relationsHoldsUp: (names: string) => `Holds up ${names}`,
  notInQueue: `Not in the queue`,
  showAsList: `Show as a list`,
  listWaitsOn: `waits on`,
  recentTitle: `Recent runs`,
  viewAll: `View all`,
  viewAllLabel: (name: string) => `View all runs of ${name}`,
  stopAll: `Stop all runs`,
  openOnGitHub: `Open on GitHub`,
  stopTitle: (name: string) => `Stop all runs in ${name}?`,
  stopBody: (n: number) =>
    n === 1
      ? `The run going now pushes its work and stops within 10 minutes. Its issue goes back to the queue, so the lead may start it again while the lead limit is above 0.`
      : `The ${n} runs going now push their work and stop within 10 minutes. Their issues go back to the queue, so the lead may start them again while the lead limit is above 0.`,
  stopConfirm: `Stop all runs`,
  stopping: `Stopping…`,
  stopAgain: `To try again, open More actions and choose Stop all runs.`,
  cancel: `Cancel`,
} as const

/** The queue's open items with the blocked ones first, each group in the order the API sent. */
export function queueOrder(items: readonly EngineQueueItem[]): EngineQueueItem[] {
  return [
    ...items.filter((item) => item.status === `blocked`),
    ...items.filter((item) => item.status !== `blocked`),
  ]
}

/**
 * What the toast under "Lead limit set to N." says, from the limit before, the limit now and the
 * runs going in the project: a limit dropped below what runs says those runs finish, a raised one
 * that its group's daily limit still applies; anything else says nothing more.
 */
export function leadLimitNote(
  { from, to, running }: { from: number; to: number; running: number },
): string {
  if (to < from && to < running) return PROJECT_TEXT.lowered(to)
  if (to > from) return PROJECT_TEXT.raised
  return ``
}

/** What "Stop all runs" came to: how many it asked to stop, how many had ended, what failed. */
export interface StopAllResult {
  asked: number
  ended: number
  /** The API's words for each run that could not be stopped. */
  failed: string[]
}

/**
 * The toast after "Stop all runs": how many runs were asked to wrap up and stop, and, when some
 * could not be, how many and why, in the API's words for the first one.
 */
export function stopAllMessage(
  { asked, ended, failed }: StopAllResult,
): { tone: `success` | `error`; text: string } {
  const total = asked + ended + failed.length
  if (failed.length === 0) {
    if (asked === 0) {
      return { tone: `success`, text: `Every run had already ended. Nothing was stopped.` }
    }
    return {
      tone: `success`,
      text: `Asked ${plural(asked, `run`)} to wrap up and stop.`,
    }
  }
  const done = asked > 0
    ? ` ${plural(asked, `run was`, `runs were`)} asked to wrap up and stop.`
    : ``
  const left = failed.length === 1 ? `That run keeps going.` : `Those runs keep going.`
  return {
    tone: `error`,
    text: `Couldn't stop ${failed.length} of ${plural(total, `run`)}: ${
      sentence(failed[0])
    }${done} ${left} ${PROJECT_TEXT.stopAgain}`,
  }
}

/** `text` ending in a full stop, as the API's shorter messages ("No such run") do not. */
const sentence = (text: string): string => /[.!?]$/.test(text) ? text : `${text}.`
