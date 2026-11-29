/**
 * Every fixed string of a run's page (docs/engine-run-page.md), in the old engine's page's words.
 *
 * @module
 */
import { issueUrl, prLink, type RunStop } from "@domain/engine"
import { issueNumber, runStatus } from "./engine-overview-text.ts"

/** A done run with no issue merged no issue's pull request: its own line. */
const DONE_WITHOUT_ISSUE = `Finished its work. It had no issue of its own.`

/** What the status means, the spec's one line under the badge; an unknown status has none. */
export function statusLine(run: { status: string; issue: string | null }): string {
  if (run.status === `done` && !run.issue) return DONE_WITHOUT_ISSUE
  return runStatus(run.status).title ?? ``
}

/**
 * The run's first pull request that is the owner's (`prLink`), once the run has ended: the page's
 * primary action and its `p` key. `null` while the run goes, and when it opened none.
 */
export function runPrHref(
  run: { status: string; report: { prs: readonly string[] } | null },
): string | null {
  if (run.status === `running`) return null
  for (const url of run.report?.prs ?? []) {
    const link = prLink(url)
    if (link) return link.href
  }
  return null
}

/** The run's issue on GitHub, for the `i` key; `null` when it has none or it is no reference. */
export const runIssueHref = (run: { issue: string | null }): string | null =>
  run.issue ? issueUrl(run.issue) : null

// The page's `h1` is the run's title line, which the Runs page's search on the server matches too.
export { runHeading } from "@domain/engine"

/** What the old engine's own events read as; a note is the run's words and reads as itself. */
const EVENT_TITLES: Record<string, string> = {
  end: `Ended`,
  stop: `Stopped by hand`,
  "stop-request": `Asked to wrap up and park`,
  "handoff-nudge": `Asked to hand off`,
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

/** The page's run, as far as stopping it goes. */
type Stoppable = { stoppable: boolean; stop: RunStop | null }

/** Whether the page offers Stop run: the run goes and nobody asked it to stop yet. */
export const stopOffered = (run: Stoppable): boolean => run.stoppable && run.stop === null

/**
 * Whether the page may offer a message to the run (spy4x/ringmaster#512): a run of the new engine
 * that is running, whatever stop it was asked. A mirror run is never `stoppable`.
 */
export const messageOffered = (run: { stoppable: boolean; status: string }): boolean =>
  run.stoppable && run.status === `running`

/** The stop the run is wrapping up under, while it goes, or `null`. */
export const wrappingUp = (run: Stoppable): (RunStop & { deadline: string }) | null =>
  run.stoppable && run.stop && !run.stop.now && run.stop.deadline !== null
    ? { ...run.stop, deadline: run.stop.deadline }
    : null

/** How the stop texts name the run: "the run on #312", or "this run" when it has no issue. */
const runOn = (run: { issue: string | null }): string =>
  run.issue ? `the run on ${issueNumber(run.issue)}` : `this run`

/** Every fixed string of stopping a run from its page, in the spec's words (spy4x/ringmaster-prototype#58). */
export const STOP_TEXT = {
  stop: `Stop run`,
  title: (run: { issue: string | null }) => `Stop ${runOn(run)}?`,
  body:
    `Wrap up and stop asks it to push its work and park. It's stopped anyway after 10 minutes. Stop now ends it at once, and anything it hasn't pushed stays off GitHub.`,
  wrapUp: `Wrap up and stop`,
  asking: `Asking…`,
  now: `Stop now`,
  stopping: `Stopping…`,
  keep: `Keep running`,
  asked: (run: { issue: string | null }, by: string) => {
    const name = runOn(run)
    return `Asked to wrap up. ${name[0].toUpperCase()}${
      name.slice(1)
    } pushes its work and parks by ${by}.`
  },
  wrapping: (at: string, by: string) => `Asked to wrap up at ${at}. It stops by itself by ${by}.`,
  timeLeft: `Time left:`,
  stopped: `Stopped. Anything it hadn't pushed isn't on GitHub.`,
  ended: `This run had already ended. Nothing was stopped.`,
  failed: `Couldn't stop the run. Check your connection, then try again.`,
}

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
  openPr: `Open pull request`,
  answer: `Answer`,
  facts: `Facts`,
  now: `Now:`,
  started: `started`,
  soFar: ` so far`,
  notes: `Progress notes`,
  notesLabel: `Progress notes, oldest first`,
  injectionTitle: `The run reported an injection attempt`,
  injectionLead: `Text in tool output that tried to give the run instructions:`,
  whatHappened: `What happened`,
  reportLater: `The report appears when the run ends.`,
  needsYou: `Needs you`,
  askedFor: `What the run asked for`,
  prs: `Pull requests`,
  handoff: `Handoff for the next run`,
  waitsOn: `Waits on`,
  waitsOnLead: `Back in the queue when these close.`,
  queueOrder: `Queue order`,
  queueOrderLead: `First to work on first. Code still decides which issues may be queued.`,
  proposed: `Proposed relations`,
  blockedBy: ` blocked by `,
  relatedTo: ` related to `,
  relations: `Relations`,
  open: ` (open)`,
  closed: ` (closed)`,
  alert: `Alert`,
  goodNews: `Good news`,
  noticed: `Noticed outside the issue`,
  offlineWhat: `this run`,
  lessons: `Lessons recorded`,
  issue: `Issue`,
  turns: `Turns`,
  reviewRounds: `Review rounds`,
  ciWait: `CI wait`,
  picksUpFrom: `Picks up from`,
}
