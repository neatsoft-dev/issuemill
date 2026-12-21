import { type } from "arktype"
import type { WaitingRow } from "./overview.ts"
import { storable } from "./pause.ts"
import type { RunMode } from "./run-mode.ts"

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
  mode: RunMode | null
}

/** Everything a run's page shows, as `GET /api/engine/runs/:id` answers it. Times are ISO. */
export interface EngineRunPage {
  /** Only when this run caused a sign-in hold on an account the viewer can see. */
  signInAccount?: string
  /** The moment the run was read. */
  now: string
  id: string
  name: string
  mode: RunMode
  model: string | null
  issue: string | null
  /** The queue item's title of the run's issue. */
  title: string | null
  /** The short project name ({@link projectOf}). */
  project: string
  /** The project's repository, `<owner>/<project>` with the installation's owner. */
  repo: string
  status: string
  /** The run's last words while it works, at most 300 characters. */
  activity: string | null
  startedAt: string
  endedAt: string | null
  /** Micros, millionths of a dollar; `null` while the run has none. */
  costMicros: number | null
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
  /** The stop asked of a run of the new engine; `null` when none was, and for the mirror's runs. */
  stop: RunStop | null
  /** Whether the page may offer Stop: true only for a run of the new engine that is running. */
  stoppable: boolean
  /** This run's rows of Now's "Needs you" (`runId` this run), answered ones included. */
  needsYou: WaitingRow[]
  /** The run that started just before this one, in the Runs page's order; `null` at the end. */
  previousId: string | null
  /** The run that started just after this one, in the Runs page's order; `null` at the end. */
  nextId: string | null
  /** The owner's messages to a run of the new engine, oldest first; `[]` for the mirror's runs. */
  messages: RunMessage[]
}

/** A message the owner sent a run (`engine.run.message`). Times are ISO. */
export interface RunMessage {
  id: string
  text: string
  sentAt: string
  /** When the supervisor first wrote it to the run's messages folder; `null` until then. */
  deliveredAt: string | null
}

/** The payload of `engine.run.stop` besides the run's `id`: wrap up and stop, or stop now. */
export const StopRunBody = type({ "+": `reject`, now: `boolean` })

/** A stop asked of a run of the new engine (docs/engine-runs.md, "From the API"). Times are ISO. */
export interface RunStop {
  /** When the stop was asked. */
  askedAt: string
  /** When a graceful stop becomes a stop at once; `null` for a stop now. */
  deadline: string | null
  /** True for a stop now. */
  now: boolean
}

/** Why a stop was refused: a body that is no {@link StopRunBody}, or a run that is not running. */
export type RunStopErrorCode = `STOP_INVALID` | `RUN_ENDED`

/** The audit kind of a stop asked from the API; its details say whether it was a stop now. */
export const RUN_STOP_ASKED_EVENT = `run.stop_asked`

/** The longest message to a run, counted after the trim. */
export const RUN_MESSAGE_MAX = 2000

/**
 * The payload of `engine.run.message` besides the run's `id`: the owner's text, trimmed to 1 to
 * {@link RUN_MESSAGE_MAX} characters. Any other key is refused.
 */
export const RunMessageBody = type({
  "+": `reject`,
  text: type(`string.trim`)
    .to(type(`string`).atLeastLength(1).atMostLength(RUN_MESSAGE_MAX).narrow(storable)),
})

/** Why a message was refused: a body that is no {@link RunMessageBody}, or a run not running. */
export type RunMessageErrorCode = `MESSAGE_INVALID` | `RUN_ENDED`

/** The audit kind of a message sent to a run from the API; its details hold the message's id. */
export const RUN_MESSAGE_SENT_EVENT = `run.message_sent`

/**
 * The old engine's event kinds the timeline shows. `start` holds the prompt and `tool` every call.
 * A new-engine run adds its pushes (`push-request`, `push-sent`; `@server/engine-run/read-run.ts`).
 */
export const TIMELINE_KINDS = [
  `note`,
  `end`,
  `stop-request`,
  `handoff-nudge`,
  `stop`,
  `over100`,
  `plan`,
] as const
