/**
 * Shared types and constants for the weekly message: what shipped during the previous engine week,
 * and up to {@link WEEKLY_IDEA_LIMIT} low-priority ideas for the owner to approve or skip.
 *
 * @module
 */

/** Maximum number of ideas included in one weekly message. */
export const WEEKLY_IDEA_LIMIT = 10

/** How long a skipped idea stays out of later weekly messages, in days. */
export const WEEKLY_SKIP_DAYS = 90

/** Priority labels eligible for the weekly ideas list. */
export type WeeklyPriority = `p4-low` | `p5-someday`

/** The owner's decision on one weekly idea. */
export type WeeklyDecision = `approve` | `skip`

/** State of syncing an approve/undo decision back to GitHub labels. */
export type WeeklySyncStatus = `pending` | `applied` | `failed`

/** The GitHub label change owed for a decided idea. */
export type WeeklySyncAction = `approve` | `undo_approve`

/** One shipped feature (`feat:` PR) listed under its project in a weekly message. */
export interface WeeklyShippedFeature {
  /** Issue reference, `<owner>/<repo>#<number>`. */
  issue: string
  /** Issue title. */
  title: string
  /** GitHub issue URL (`https://github.com/<owner>/<repo>/issues/<number>`). */
  url: string
}

/** Shipped summary for one project in a weekly message. */
export interface WeeklyShippedProject {
  /** Project name. */
  project: string
  /** Merged issues with a conventional-commit `feat` PR title. */
  features: WeeklyShippedFeature[]
  /** Merged issues without a `feat` PR title (fixes, chores, etc.). */
  otherCount: number
}

/** One idea row inside a weekly message, including the owner's decision and sync state. */
export interface WeeklyIdea {
  /** Row id (UUIDv7). */
  id: string
  /** Zero-based display order within the message. */
  position: number
  /** Issue reference, `<owner>/<repo>#<number>`. */
  issue: string
  /** Project name. */
  project: string
  /** Issue title. */
  title: string
  /** Short plain-text excerpt of the issue body. */
  excerpt: string
  /** GitHub issue URL. */
  url: string
  /** Priority label (`p4-low` when both are present). */
  priority: WeeklyPriority
  /** Owner's decision, or `null` while unanswered. */
  decision: WeeklyDecision | null
  /** When the owner decided (ISO string), or `null`. */
  decidedAt: string | null
  /** When a skip expires (ISO string), or `null`. */
  skipUntil: string | null
  /** Label sync status, or `null` when no sync is owed. */
  syncStatus: WeeklySyncStatus | null
  /** Label sync action, or `null` when no sync is owed. */
  syncAction: WeeklySyncAction | null
  /** Last sync error message, or `null`. */
  syncError: string | null
  /** When the last sync completed (ISO string), or `null`. */
  syncedAt: string | null
}

/** One weekly message row as the list page shows it. */
export interface WeeklyMessageRow {
  /** Row id (UUIDv7). */
  id: string
  /** Monday of the covered week (`YYYY-MM-DD`, engine TZ). */
  weekStart: string
  /** Sunday of the covered week (`YYYY-MM-DD`, engine TZ). */
  weekEnd: string
  /** Exact UTC start bound (ISO string, inclusive). */
  since: string
  /** Exact UTC end bound (ISO string, exclusive). */
  until: string
  /** Projects with shipped work during the week. */
  shipped: WeeklyShippedProject[]
  /** When the message row was created (ISO string). */
  createdAt: string
  /** When the ntfy push was sent (ISO string), or `null`. */
  pushedAt: string | null
  /** Ideas included in the message, ordered by `position`. */
  ideas: WeeklyIdea[]
}

/** A page of weekly messages returned by the API. */
export interface WeeklyMessagePage {
  rows: WeeklyMessageRow[]
  nextCursor: string | null
}
