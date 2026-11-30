/**
 * What a run's page (docs/engine-run-page.md) derives from a run, and the `i18n/app` keys of the
 * words that depend on it: the page's fixed words are the catalog's `RunPage.*`, `RunStop.*` and
 * `RunEvent.*` keys.
 *
 * @module
 */
import type { Translator } from "@spy4x/platform/universal/i18n"
import { issueUrl, prLink, type RunMode, type RunStop } from "@domain/engine"
import { issueNumber, runName, runStatus } from "./engine-overview-text.ts"

/**
 * What the status means, the spec's one line under the badge; an unknown status has none. A done
 * run with no issue merged no issue's pull request: it has its own line.
 */
export function statusLine(
  run: { status: string; issue: string | null },
  t: Translator<string>,
): string {
  if (run.status === `done` && !run.issue) return t.t(`RunStatus.doneNoIssueLine`)
  return runStatus(run.status, t).title ?? ``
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

// The Runs page lists the domain's English title line, which the server's search matches: in
// English only until spy4x/ringmaster#600.
export { runHeading } from "@domain/engine"

/**
 * The page's `h1`: "#132 Its title", or "Run on #132" without a title, or for a run with no issue
 * "Lead run, <when>" in the person's language.
 */
export function runTitle(
  run: { issue: string | null; title: string | null; mode: RunMode },
  when: string,
  t: Translator<string>,
): string {
  return run.issue && run.title ? `${issueNumber(run.issue)} ${run.title}` : runName(run, when, t)
}

/**
 * The `i18n/app` key of each of the old engine's own events; a note is the run's words and reads
 * as itself.
 */
const EVENT_TITLES: Record<string, string> = {
  end: `RunEvent.end`,
  stop: `RunEvent.stop`,
  "stop-request": `RunEvent.stopRequest`,
  "handoff-nudge": `RunEvent.handoffNudge`,
  over100: `RunEvent.over100`,
  plan: `RunEvent.plan`,
  "push-request": `RunEvent.pushRequest`,
  "push-sent": `RunEvent.pushSent`,
}

/** A timeline entry's title for an event that is not a note; an unknown kind shows as it is. */
export const eventTitle = (kind: string, t: Translator<string>): string =>
  Object.hasOwn(EVENT_TITLES, kind) ? t.t(EVENT_TITLES[kind]) : kind

/** The `i18n/app` key of what the run's service result (systemd's `SERVICE_RESULT`) says. */
const SERVICE_RESULTS: Record<string, string> = {
  success: `RunEvent.serviceSuccess`,
  "exit-code": `RunEvent.serviceExitCode`,
  signal: `RunEvent.serviceSignal`,
  "core-dump": `RunEvent.serviceCoreDump`,
  timeout: `RunEvent.serviceTimeout`,
  watchdog: `RunEvent.serviceWatchdog`,
  "oom-kill": `RunEvent.serviceOomKill`,
  resources: `RunEvent.serviceResources`,
}

/**
 * The "Ended" entry's line from the stored detail, `<status> (<service result>)` or
 * `<status> (unit <state> without finish)`: "Final status: Parked. Its service exited normally."
 * A detail in any other shape shows as it is.
 */
export function endedLine(detail: string, t: Translator<string>): string {
  const match = /^(\w+) \((.*)\)$/.exec(detail)
  if (!match) return detail
  const [, word, result] = match
  const status = runStatus(word, t).text
  const why = /^unit \S+ without finish$/.test(result)
    ? t.t(`RunEvent.noFinish`)
    : Object.hasOwn(SERVICE_RESULTS, result)
    ? t.t(SERVICE_RESULTS[result])
    : result === `?`
    ? null
    : t.t(`RunEvent.serviceResult`, { result })
  return why === null
    ? t.t(`RunEvent.finalStatus`, { status })
    : t.t(`RunEvent.finalStatusWhy`, { status, why })
}

/** The kinds of relation the page lists, in order, with the `i18n/app` keys of their labels. */
export const RELATION_KINDS: readonly (readonly [string, string])[] = [
  [`blocked_by`, `RunPage.relationBlockedBy`],
  [`parent`, `RunPage.relationParent`],
  [`related`, `RunPage.relationRelated`],
  [`step_of`, `RunPage.relationStepOf`],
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

/**
 * The Stop dialog's title, "Stop the run on #312?", or "Stop this run?" when the run has no issue
 * (spy4x/ringmaster-prototype#58).
 */
export const stopTitle = (run: { issue: string | null }, t: Translator<string>): string =>
  run.issue
    ? t.t(`RunStop.titleIssue`, { issue: issueNumber(run.issue) })
    : t.t(`RunStop.titleNone`)

/** What the toast says once a run was asked to wrap up by `by`, naming it as {@link stopTitle}. */
export const stopAsked = (
  run: { issue: string | null },
  by: string,
  t: Translator<string>,
): string =>
  run.issue
    ? t.t(`RunStop.askedIssue`, { issue: issueNumber(run.issue), time: by })
    : t.t(`RunStop.askedNone`, { time: by })
