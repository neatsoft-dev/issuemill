/**
 * The words a run is named and found by: its title line, its mode's name and its status as shown.
 * They live here, not in the screens, because the Runs page's search runs on the server
 * (docs/runs-page.md) and must match what the screens show.
 *
 * @module
 */
import { RunMode } from "./run-mode.ts"

/** `owner/repo#12` as "#12". */
export const issueNumber = (issue: string): string => `#${issue.split(`#`)[1] ?? issue}`

/** Each run mode's name. */
export const MODE_NAMES: Record<RunMode, string> = {
  [RunMode.Read]: `Read run`,
  [RunMode.Write]: `Write run`,
  [RunMode.Lead]: `Lead run`,
  [RunMode.Plan]: `Planning run`,
}

/** "Run on #132", or for a run with no issue "Lead run, <when>". */
export function runName(
  run: { issue: string | null; mode?: RunMode },
  when: string,
): string {
  return run.issue
    ? `Run on ${issueNumber(run.issue)}`
    : `${MODE_NAMES[run.mode ?? RunMode.Lead] ?? `Agent run`}, ${when}`
}

/** A run's title line: "#132 Its title", or for a run with no issue "Lead run, <when>". */
export function runHeading(
  run: { issue: string | null; title: string | null; mode: RunMode },
  when: string,
): string {
  return run.issue && run.title ? `${issueNumber(run.issue)} ${run.title}` : runName(run, when)
}

/** Each known run status as the screens show it, in the order the spec lists them. */
export const RUN_STATUS_WORDS: Readonly<Record<string, string>> = {
  running: `Running`,
  done: `Done`,
  parked: `Parked`,
  blocked: `Blocked`,
  waiting: `Waiting`,
  failed: `Failed`,
  timeout: `Out of time`,
  budget: `Out of budget`,
  turns: `Out of turns`,
  stopped: `Stopped`,
  limited: `At usage limit`,
}

/** The run statuses in the order the spec lists them, for filters. */
export const RUN_STATUSES: readonly string[] = Object.keys(RUN_STATUS_WORDS)

/** A status as the screens show it; an unknown one shows its own word. */
export const runStatusWords = (status: string): string =>
  Object.hasOwn(RUN_STATUS_WORDS, status) ? RUN_STATUS_WORDS[status] : status
