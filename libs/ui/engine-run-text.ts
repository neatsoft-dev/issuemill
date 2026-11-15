/**
 * Every fixed string of a run's page (docs/engine-run-page.md), in the old engine's page's words.
 *
 * @module
 */
import { issueNumber, runName, runStatus } from "./engine-overview-text.ts"

const ATTEMPT = `Counts as a failed attempt.`

/** What each status means, under the status badge. */
const STATUS_LINES: Record<string, string> = {
  running: `New notes appear here as the mirror copies them.`,
  done: `The issue's pull request merged and was applied.`,
  parked:
    `Stopped early on purpose, for slow CI or a long session. The next run picks up from the handoff below.`,
  blocked: `Can't move without you. See Needs you below.`,
  waiting:
    `Other work must land first; the run's PRs are listed under Waits on. Not counted as a failure. The issue returns to the queue when that work closes or the issue changes.`,
  failed: `Couldn't finish the issue. ${ATTEMPT} An issue that fails twice is blocked.`,
  timeout: `Ran past its deadline and was stopped. ${ATTEMPT}`,
  budget: `Reached the spending cap set for this run and was stopped. ${ATTEMPT}`,
  turns: `Used all the turns allowed for this run and was stopped. ${ATTEMPT}`,
  stopped: `Stopped by hand with agent-run stop. The issue went back to the queue.`,
}

/** A done run with no issue merged no issue's pull request: its own line. */
const DONE_WITHOUT_ISSUE = `Finished its work. It had no issue of its own.`

/** The line under the status badge; an unknown status has none. */
export function statusLine(run: { status: string; issue: string | null }): string {
  if (run.status === `done` && !run.issue) return DONE_WITHOUT_ISSUE
  return Object.hasOwn(STATUS_LINES, run.status) ? STATUS_LINES[run.status] : ``
}

/** The page's `h1`: "#132 Its title", or for a run with no issue "Lead run, <when>". */
export function runHeading(
  run: { issue: string | null; title: string | null; mode: number },
  when: string,
): string {
  return run.issue && run.title ? `${issueNumber(run.issue)} ${run.title}` : runName(run, when)
}

/** What the old engine's own events read as; a note is the run's words and reads as itself. */
const EVENT_TITLES: Record<string, string> = {
  end: `Ended`,
  stop: `Stopped by hand`,
  "stop-request": `Asked to wrap up and park`,
  over100: `Cost passed $100`,
  plan: `Queue plan`,
}

/** A timeline entry's title for an event that is not a note. */
export const eventTitle = (kind: string): string =>
  Object.hasOwn(EVENT_TITLES, kind) ? EVENT_TITLES[kind] : kind

/** What the run's service result (systemd's `SERVICE_RESULT`) says, in the page's words. */
const SERVICE_RESULTS: Record<string, string> = {
  success: `Its service exited normally.`,
  "exit-code": `Its service exited with an error.`,
  signal: `Its service was killed.`,
  "core-dump": `Its service crashed.`,
  timeout: `Its service ran past its time limit.`,
  watchdog: `Its service stopped responding.`,
  "oom-kill": `Its service ran out of memory.`,
  resources: `Its service could not get the resources it needed.`,
}

/**
 * The "Ended" entry's line from the stored detail, `<status> (<service result>)` or
 * `<status> (unit <state> without finish)`: "Final status: Parked. Its service exited normally."
 * A detail in any other shape shows as it is.
 */
export function endedLine(detail: string): string {
  const match = /^(\w+) \((.*)\)$/.exec(detail)
  if (!match) return detail
  const [, status, result] = match
  const ended = `Final status: ${runStatus(status).text}.`
  if (/^unit \S+ without finish$/.test(result)) {
    return `${ended} Its service stopped before the run could record its result.`
  }
  if (Object.hasOwn(SERVICE_RESULTS, result)) return `${ended} ${SERVICE_RESULTS[result]}`
  return result === `?` ? ended : `${ended} Service result: ${result}.`
}

/** The kinds of relation the page lists, in order, with their labels. */
export const RELATION_KINDS: readonly (readonly [string, string])[] = [
  [`blocked_by`, `Blocked by`],
  [`parent`, `Parent`],
  [`related`, `Related`],
  [`step_of`, `Step of`],
]

/** Every fixed string of a run's page. */
export const RUN_TEXT = {
  loading: `Loading the run`,
  error: `Couldn't load this run. Check your connection, then try again.`,
  retry: `Try again`,
  missingTitle: `Run not found`,
  missing: (id: string) =>
    `No run has the id "${id}". It may be mistyped, or removed from the run database when old runs were cleared.`,
  backTo: (title: string) => `Back to ${title}`,
  heading: `Run`,
  report: `Report`,
  facts: `Facts`,
  now: `Now:`,
  started: `Started`,
  notes: `Progress notes`,
  notesLabel: `Progress notes, oldest first`,
  noNotes: `The run left no progress notes.`,
  injectionTitle: `The run reported an injection attempt`,
  injectionLead: `Text in tool output that tried to give the run instructions:`,
  whatHappened: `What happened`,
  reportLater: `The report appears when the run ends.`,
  noReport: `The run ended without a final report.`,
  needsYou: `Needs you`,
  nothingNeedsYou: `Nothing needs you.`,
  prs: `Pull requests`,
  noPrs: `No pull requests.`,
  handoff: `Handoff for the next run`,
  noHandoff: `Parked without a handoff.`,
  waitsOn: `Waits on`,
  waitsOnLead: `Back in the queue when these close.`,
  waitsOnNothing: `Waits on no other issue.`,
  queueOrder: `Queue order`,
  queueOrderLead: `First to work on first. Code still decides which issues may be queued.`,
  noOrder: `No order proposed.`,
  proposed: `Proposed relations`,
  noProposed: `No new relations proposed.`,
  blockedBy: ` blocked by `,
  relatedTo: ` related to `,
  relations: `Relations`,
  noRelations: `No relations on GitHub.`,
  open: ` (open)`,
  closed: ` (closed)`,
  alert: `Alert`,
  goodNews: `Good news`,
  noticed: `Noticed outside the issue`,
  noticedNothing: `Nothing noticed outside the issue.`,
  lessons: `Lessons recorded`,
  noLessons: `No lessons recorded.`,
  status: `Status`,
  issue: `Issue`,
  project: `Project`,
  model: `Model`,
  duration: `Duration`,
  soFar: ` so far`,
  cost: `Cost`,
  turns: `Turns`,
  reviewRounds: `Review rounds`,
  ciWait: `CI wait`,
  picksUpFrom: `Picks up from`,
  none: `None`,
  prsShort: (count: number) => count > 1 ? `PRs` : `PR`,
}
