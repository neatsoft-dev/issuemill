/** The old engine's mode of a planning run, whose page shows its queue order and relations. */
export const PLAN_MODE = 4

/**
 * What a run said at its end (`runs.result`), each field checked: the JSON is the run's own
 * words. A missing or malformed field is `null` or empty.
 */
export interface RunReport {
  summary: string | null
  prs: string[]
  needsOwner: string | null
  injection: string | null
  noticed: string[]
  alert: string | null
  goodNews: string | null
  handoff: string | null
  waitsOn: string[]
  /** A planning run's order, `owner/repo#n` each. */
  order: string[]
  /** A planning run's proposed relations, each with its reason. */
  relations: PlannedRelation[]
}

/** One relation a planning run proposed, as its answer says it. */
export interface PlannedRelation {
  from: string
  to: string
  kind: string
  /** Empty when the run gave none. */
  reason: string
}

/** One entry of a run's timeline: a note, its end, a stop, a cost alert or a queue plan. */
export interface RunEvent {
  at: string
  kind: string
  detail: string
}

/** A lesson a run recorded. */
export interface RunLesson {
  at: string
  kind: string
  detail: string
  minutes: number | null
}

/** One relation of a run's issue, as `issue_links` mirrors it from GitHub. */
export interface RunLink {
  /** `blocked_by`, `parent`, `related` or `step_of`. */
  kind: string
  issue: string
  /** Whether the other issue is open; `null` when it was not read. */
  open: boolean | null
}

/** The run a run picks up from. */
export interface RunParent {
  id: string
  issue: string | null
  /** The parent's start; the child's own when the parent row is gone. */
  startedAt: string
  /** `null` when the parent row is gone. */
  mode: number | null
}

/** Everything a run's page shows, as `GET /api/engine/runs/:id` answers it. Times are ISO. */
export interface EngineRunPage {
  /** The moment the run was read. */
  now: string
  id: string
  name: string
  /** The old engine's mode: 1 read, 2 write, 3 lead, 4 plan. */
  mode: number
  model: string | null
  issue: string | null
  /** The queue item's title of the run's issue. */
  title: string | null
  /** The short project name ({@link projectOf}). */
  project: string
  status: string
  /** The run's last words while it works, at most 300 characters. */
  activity: string | null
  startedAt: string
  endedAt: string | null
  costUsd: number | null
  turns: number | null
  report: RunReport | null
  parent: RunParent | null
  /** From the run's transcript; `null` while it has none. */
  reviewRounds: number | null
  ciWaitSec: number | null
  /** Oldest first. */
  events: RunEvent[]
  /** Oldest first. */
  lessons: RunLesson[]
  /** By kind, then issue. */
  links: RunLink[]
}

/** The event kinds the timeline shows. `start` holds the prompt and `tool` every call. */
export const TIMELINE_KINDS = [`note`, `end`, `stop-request`, `stop`, `over100`, `plan`] as const
