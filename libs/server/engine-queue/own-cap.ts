/**
 * Quarter cap for Issuemill's own repository: when one more start would put Issuemill above one
 * quarter of the last 24 hours' lead and planning starts, its new work goes behind every other
 * project (including weight 0), except finishing work, red-main fixes, `p1-critical`, and
 * `p1-tooling` during an open standstill of three hours or more. Pure.
 *
 * @module
 */
import { isRepo } from "@domain/engine"
import { issuemillRepo, ownerRepo } from "@server/engine-settings/install.ts"
import type { QueueItem } from "./queue.ts"
import { ISSUE_REF, repoOf } from "./refs.ts"

/** Issuemill's own work is capped at one quarter of the last 24 hours' starts. */
export const OWN_CAP_DIVISOR = 4

/** Lead and planning starts over the last 24 hours: Issuemill's own and the total. */
export interface OwnStarts {
  own: number
  total: number
}

/**
 * Whether one more start of Issuemill's own work would put it strictly above a quarter of the
 * rolling 24-hour starts: `4 * (own + 1) > total + 1`.
 */
export function ownCapExceeded(own: number, total: number): boolean {
  return (own + 1) * OWN_CAP_DIVISOR > total + 1
}

/** The skip reason recorded when Issuemill's own item is held behind other projects. */
export function ownCapReason(own: number, total: number): string {
  const relation = own * OWN_CAP_DIVISOR > total ? `over a quarter` : `at the quarter cap`
  return `Issuemill has had ${own} of the last ${total} starts, ${relation}; other projects go first`
}

/**
 * Whether a run belongs to Issuemill's own repository: by its issue's repository when it has an
 * `owner/repo#n` reference (regardless of plan/project), else by its project name.
 */
export function isOwnRun(issue: string | null, project: string): boolean {
  if (issue !== null && ISSUE_REF.test(issue)) return isRepo(repoOf(issue), issuemillRepo())
  const lower = project.toLowerCase()
  return isRepo(ownerRepo(project), issuemillRepo()) || lower === `issuemill` ||
    lower === `ringmaster`
}

/** What waives the quarter cap for a queued item. */
export interface OwnCapExemptOpts {
  finishing: boolean
  redFix: boolean
  standstill: boolean
  p1Critical?: boolean
  p1Tooling?: boolean
}

/**
 * Whether `item` may start in normal rank order even when Issuemill is at or over the quarter cap:
 * non-Issuemill repos, finishing work, red-main fixes, `p1-critical`, and `p1-tooling` during an
 * open standstill of at least three hours.
 */
export function isOwnCapExempt(
  item: Pick<QueueItem, `issue` | `source`>,
  opts: OwnCapExemptOpts,
): boolean {
  if (!isRepo(repoOf(item.issue), issuemillRepo())) return true
  if (opts.finishing || opts.redFix) return true
  if (item.source === `p1` || Boolean(opts.p1Critical)) return true
  if (opts.standstill && (item.source === `p1-tooling` || Boolean(opts.p1Tooling))) return true
  return false
}
