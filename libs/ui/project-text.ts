/**
 * What a project's page (spy4x/ringmaster-prototype#287) builds besides its words, which are the
 * `app` catalog's `Project.*` keys: the queue's order, and the two toasts that depend on numbers,
 * each written with the translator it is given.
 *
 * @module
 */
import type { Translator } from "@spy4x/platform/universal/i18n"
import type { EngineQueueItem } from "@domain/engine"

/** The highest lead limit the stepper offers, the API's `MAX_PROJECT_LEADS`. */
export const LEAD_LIMIT_MAX = 10

/** How many of the project's newest runs "Recent runs" lists; "View all" opens the rest. */
export const RECENT_RUNS_SHOWN = 10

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
  t: Translator<string>,
): string {
  if (to < from && to < running) {
    return to === 0
      ? t.t(`Project.loweredToZero`, { limit: to })
      : t.t(`Project.lowered`, { count: to })
  }
  if (to > from) return t.t(`Project.raised`)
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
  t: Translator<string>,
): { tone: `success` | `error`; text: string } {
  if (failed.length === 0) {
    return {
      tone: `success`,
      text: asked === 0
        ? t.t(`Project.stopAllEnded`)
        : t.t(`Project.stopAllAsked`, { count: asked }),
    }
  }
  const total = asked + ended + failed.length
  const sentences = [
    t.t(`Project.stopAllFailed`, {
      failed: failed.length,
      count: total,
      reason: sentence(failed[0]),
    }),
    asked > 0 ? t.t(`Project.stopAllWasAsked`, { count: asked }) : null,
    t.t(`Project.stopAllKeepGoing`, { count: failed.length }),
    t.t(`Project.stopAgain`),
  ]
  return { tone: `error`, text: sentences.filter(Boolean).join(` `) }
}

/** `text` ending in a full stop, as the API's shorter messages ("No such run") do not. */
const sentence = (text: string): string => /[.!?]$/.test(text) ? text : `${text}.`
