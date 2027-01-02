/**
 * Shared types and constants for the weekly message: what shipped during the previous engine week,
 * and up to {@link WEEKLY_IDEA_LIMIT} low-priority ideas for the owner to approve or skip.
 *
 * @module
 */
import { type } from "arktype"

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

/** The job whose median duration grew most compared with the 4-week baseline week. */
export interface WeeklyCheckTimeJobGrowth {
  /** Job name from GitHub Actions. */
  job: string
  /** Positive growth in milliseconds (`>= 6_000`, i.e. >= 0.1 min). */
  deltaMs: number
}

/** Weekly check-time summary for one enabled project. */
export interface WeeklyCheckTimeProject {
  /** Project name. */
  project: string
  /** `ok` when measured with >=1 eligible run, `no_runs` when 0 eligible runs, `not_measured` when GitHub failed. */
  status: `ok` | `no_runs` | `not_measured`
  /** Count of eligible finished PR runs counted this week. */
  runCount: number
  /** Median run duration in milliseconds (`null` unless `status === 'ok'`). */
  medianMs: number | null
  /** 90th-percentile (slowest tenth) run duration in milliseconds (`null` unless `status === 'ok'`). */
  p90Ms: number | null
  /** Median machine wait time in milliseconds across sampled runs (`null` unless `status === 'ok'`). */
  waitMs: number | null
  /** Lowest weekly median in the preceding 4 weeks (`null` when no prior baseline exists). */
  baselineMedianMs: number | null
  /** `medianMs - baselineMedianMs` (`null` when no baseline or not measured). */
  deltaMs: number | null
  /** Rounded percentage change vs `baselineMedianMs` (`null` when no baseline or baseline <= 0). */
  deltaPct: number | null
  /** True strictly when `baselineMedianMs > 0` AND `deltaMs > 60_000` AND `deltaMs / baselineMedianMs > 0.25`. */
  slower: boolean
  /** Job whose median duration grew most (>= 0.1 min) vs the baseline week, or `null`. */
  grewMost: WeeklyCheckTimeJobGrowth | null
  /** Per-job median durations in ms from this week's sampled runs, stored for future baseline comparisons. */
  jobMedians?: Record<string, number>
  /** Short failure reason when `status === 'not_measured'`, or `null`. */
  error?: string | null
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

/** How many weekly messages one page of the list holds. */
export const WEEKLY_PAGE_SIZE = 30

/** One weekly message in the list: its week and its counts, never its ideas or features. */
export interface WeeklyMessageRow {
  /** Row id (UUIDv7). */
  id: string
  /** Monday of the covered week (`YYYY-MM-DD`, engine TZ). */
  weekStart: string
  /** Sunday of the covered week (`YYYY-MM-DD`, engine TZ). */
  weekEnd: string
  /** How many issues shipped that week, features and the rest together. */
  shippedCount: number
  /** How many ideas the message offers. */
  ideaCount: number
  /** How many of them have no answer yet. */
  openCount: number
}

/** One page of the list, and the id the next page starts after: `null` on the last page. */
export interface WeeklyMessageList {
  messages: WeeklyMessageRow[]
  next: string | null
}

/** One weekly message's page, with its older and newer neighbours. */
export interface WeeklyMessagePage extends WeeklyMessageRow {
  /** Projects with shipped work during the week. */
  shipped: WeeklyShippedProject[]
  /** Check-time summaries for enabled projects during the week. */
  checkTimes: WeeklyCheckTimeProject[]
  /** Ideas included in the message, ordered by `position`. */
  ideas: WeeklyIdea[]
  /** The message of the week before; `null` for the oldest. */
  previousId: string | null
  /** The Monday of {@link previousId}'s week, for its link's name; `null` with it. */
  previousWeekStart: string | null
  /** The message of the week after; `null` for the newest. */
  nextId: string | null
  /** The Monday of {@link nextId}'s week; `null` with it. */
  nextWeekStart: string | null
}

/** The list's query: `before` is the id of the last message the page before showed. */
export const WeeklyListQuery = type({ "before?": `string.uuid` })

/** The payload of `engine.weekly_idea.answer`: one idea and the decision on it. */
export const WeeklyIdeaAnswerBody = type({
  "+": `reject`,
  id: `string.uuid`,
  decision: `"approve" | "skip"`,
})

/** The audit kinds of an Approve or Skip (`{ issue, decision }`), and of its Undo. */
export const WEEKLY_IDEA_ANSWERED_EVENT = `engine.weekly_idea_answered`
export const WEEKLY_IDEA_UNDONE_EVENT = `engine.weekly_idea_undone`

/**
 * Why a weekly idea's answer or Undo was refused: a payload that is no
 * {@link WeeklyIdeaAnswerBody}, an idea that does not exist or the person may not see, or an idea
 * that has the other answer already.
 */
export type WeeklyIdeaErrorCode =
  | `WEEKLY_IDEA_INVALID`
  | `WEEKLY_IDEA_NOT_FOUND`
  | `WEEKLY_IDEA_ANSWERED`
