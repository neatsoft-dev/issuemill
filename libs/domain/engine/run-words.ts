/**
 * The words a run is named and found by: its title line, its mode's name and its status as shown,
 * in the person's language through the `i18n/app` keys, and in English. They live here, not in the
 * screens, because the Runs page's search runs on the server (docs/runs-page.md) and must match
 * what the screens show; the English words keep matching in every language.
 *
 * @module
 */
import type { Translator } from "@spy4x/platform/universal/i18n"
import { failedJob } from "./needs-you.ts"
import { RunMode } from "./run-mode.ts"

/** `owner/repo#12` as "#12". */
export const issueNumber = (issue: string): string => `#${issue.split(`#`)[1] ?? issue}`

/** Each run mode's English name, which the search finds in every language. */
export const MODE_NAMES: Record<RunMode, string> = {
  [RunMode.Read]: `Read run`,
  [RunMode.Write]: `Write run`,
  [RunMode.Lead]: `Lead run`,
  [RunMode.Plan]: `Planning run`,
}

/** The `i18n/app` key of each run mode's name. */
const MODE_KEYS: Record<RunMode, string> = {
  [RunMode.Read]: `RunName.read`,
  [RunMode.Write]: `RunName.write`,
  [RunMode.Lead]: `RunName.lead`,
  [RunMode.Plan]: `RunName.plan`,
}

/** "Lead run": a run mode's name, a lead's when it has none, "Agent run" for an unknown one. */
export const modeName = (mode: RunMode | undefined, t: Translator<string>): string =>
  t.t(MODE_KEYS[mode ?? RunMode.Lead] ?? `RunName.agent`)

/** "Run on #132", or for a run with no issue "Lead run, <when>". */
export function runName(
  run: { issue: string | null; mode?: RunMode },
  when: string,
  t: Translator<string>,
): string {
  return run.issue
    ? t.t(`RunName.onIssue`, { issue: issueNumber(run.issue) })
    : t.t(`RunName.at`, { name: modeName(run.mode, t), when })
}

/**
 * A run's title line, as the Runs page lists it and the run's page heads it: "#132 Its title", or
 * "Run on #132" without a title, or a failed job's name. A plain "lead" keeps its kind and start.
 */
export function runTitle(
  run: {
    issue: string | null
    title: string | null
    mode: RunMode
    name?: string
    status?: string
  },
  when: string,
  t: Translator<string>,
): string {
  if (
    run.name?.trim() && run.name !== `lead` &&
    failedJob({ issue: run.issue, status: run.status ?? `` })
  ) {
    return run.name
  }
  return run.issue && run.title ? `${issueNumber(run.issue)} ${run.title}` : runName(run, when, t)
}

/** Each known run status in English as the screens show it, in the order the spec lists them. */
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

/** A status in English as the screens show it; an unknown one shows its own word. */
export const runStatusWords = (status: string): string =>
  Object.hasOwn(RUN_STATUS_WORDS, status) ? RUN_STATUS_WORDS[status] : status

/** A status in `t`'s language (its `RunStatus.<status>` key); an unknown one shows its own word. */
export const runStatusText = (status: string, t: Translator<string>): string =>
  Object.hasOwn(RUN_STATUS_WORDS, status) ? t.t(`RunStatus.${status}`) : status
