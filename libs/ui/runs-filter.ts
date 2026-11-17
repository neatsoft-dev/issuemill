/**
 * The Runs page's filters (spy4x/ringmaster#196), worked out on the device: every run arrives in
 * one read, and the search, the menus, their counts and the order are pure functions of it.
 *
 * @module
 */
import { searchEntries, type SearchEntry } from "@spy4x/platform/universal/text"
import { projectLabel, type RunListRow, RunMode } from "@domain/engine"
import { MODE_NAMES, RUN_STATUSES, runStatus } from "./engine-overview-text.ts"

/** How far back the page looks. */
export type RunPeriod = `today` | `7d` | `30d` | `all`

/** The period menu's choices, in order; `all` is the default. */
export const PERIODS: readonly { value: RunPeriod; label: string }[] = [
  { value: `today`, label: `Today` },
  { value: `7d`, label: `7 days` },
  { value: `30d`, label: `30 days` },
  { value: `all`, label: `All` },
]

/** A kind of run: its value in the address, its mode, and other words that find it. */
export interface RunKind {
  value: string
  mode: RunMode
  aliases: readonly string[]
}

/** Every kind of run, in the order the kind menu lists them. The old data names a read run `retro`. */
export const KINDS: readonly RunKind[] = [
  { value: `lead`, mode: RunMode.Lead, aliases: [] },
  { value: `plan`, mode: RunMode.Plan, aliases: [`planning`] },
  { value: `read`, mode: RunMode.Read, aliases: [`retro`] },
  { value: `write`, mode: RunMode.Write, aliases: [] },
]

/** A kind's menu label: "Lead run". */
export const kindLabel = (kind: RunKind): string => MODE_NAMES[kind.mode]

/** What the page shows: the search, and each menu's choice. */
export interface RunFilters {
  q: string
  /** Any of these statuses; empty for all. */
  status: readonly string[]
  project: string | null
  /** A {@link RunKind} value. */
  kind: string | null
  period: RunPeriod
}

/** No search and no filter: every run. */
export const NO_FILTERS: RunFilters = {
  q: ``,
  status: [],
  project: null,
  kind: null,
  period: `all`,
}

/** Whether any filter or the search narrows the list. */
export function hasFilters(filters: RunFilters): boolean {
  return filters.q.trim() !== `` || filters.status.length > 0 || filters.project !== null ||
    filters.kind !== null || filters.period !== `all`
}

/** A run as the search sees it. */
export interface RunEntry extends SearchEntry {
  aliases: string[]
  run: RunListRow
}

/**
 * A run's search entry. The label is its title line and project; the aliases are its issue as
 * `#104`, `104`, `financy#104` and `spy4x/financy#104`, its status as stored and as shown ("timeout",
 * "Out of time"), and its kind.
 *
 * @param run The run.
 * @param title The run's title line ("#104 Its title", or "Lead run, 12 Nov 14:32").
 */
export function runEntry(run: RunListRow, title: string): RunEntry {
  const number = run.issue?.split(`#`)[1]
  const kind = KINDS.find((candidate) => candidate.mode === run.mode)
  return {
    run,
    label: `${title} ${projectLabel(run.project)}`,
    aliases: [
      ...(run.issue && number ? [`#${number}`, number, `${run.project}#${number}`, run.issue] : []),
      run.status,
      runStatus(run.status).text,
      ...(kind ? [kind.value, kindLabel(kind), ...kind.aliases] : []),
    ],
  }
}

/**
 * The earliest start a period keeps, in epoch milliseconds; `null` for all time.
 *
 * @param period The period.
 * @param now The present.
 * @param todayStart The start of the reader's day.
 */
export function periodStart(period: RunPeriod, now: number, todayStart: number): number | null {
  const day = 24 * 60 * 60 * 1000
  if (period === `today`) return todayStart
  if (period === `7d`) return now - 7 * day
  if (period === `30d`) return now - 30 * day
  return null
}

/** The runs a search finds, or `null` for an empty search, which finds all. */
export function searchHits(q: string, entries: readonly RunEntry[]): Set<RunListRow> | null {
  if (q.trim() === ``) return null
  return new Set(searchEntries(q, entries).map((match) => match.entry.run))
}

/** One menu of {@link RunFilters}: its own choice is left out when its counts are made. */
export type RunMenu = `status` | `project` | `kind`

/** What {@link keeps} reads besides the filters: the search's hits and the period's start. */
export interface RunScope {
  hits: Set<RunListRow> | null
  since: number | null
}

/** Whether `run` passes every filter except `except`'s. */
function keeps(run: RunListRow, filters: RunFilters, scope: RunScope, except?: RunMenu): boolean {
  if (scope.hits !== null && !scope.hits.has(run)) return false
  if (scope.since !== null && Date.parse(run.startedAt) < scope.since) return false
  if (except !== `status` && filters.status.length > 0 && !filters.status.includes(run.status)) {
    return false
  }
  if (except !== `project` && filters.project !== null && run.project !== filters.project) {
    return false
  }
  if (except !== `kind` && filters.kind !== null) {
    const kind = KINDS.find((candidate) => candidate.value === filters.kind)
    if (run.mode !== kind?.mode) return false
  }
  return true
}

/** Running runs first, then the newest first; a tie by id, the larger first. */
function byPinnedStart(a: RunListRow, b: RunListRow): number {
  const running = Number(b.status === `running`) - Number(a.status === `running`)
  return running || b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id)
}

/** The runs every filter keeps, running ones pinned at the top, then the newest first. */
export function filterRuns(
  runs: readonly RunListRow[],
  filters: RunFilters,
  scope: RunScope,
): RunListRow[] {
  return runs.filter((run) => keeps(run, filters, scope)).sort(byPinnedStart)
}

/**
 * How many runs each choice of `menu` would show: counted among the runs every other filter keeps,
 * so a status's count does not depend on which statuses are ticked.
 */
export function menuCounts(
  runs: readonly RunListRow[],
  filters: RunFilters,
  scope: RunScope,
  menu: RunMenu,
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const run of runs) {
    if (!keeps(run, filters, scope, menu)) continue
    const value = menu === `status`
      ? run.status
      : menu === `project`
      ? run.project
      : KINDS.find((kind) => kind.mode === run.mode)?.value
    if (value !== undefined) counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return counts
}

/**
 * The statuses the status menu offers: the known ones in the spec's order, then any other the runs
 * have, each only when some run has it or it is chosen.
 */
export function statusChoices(runs: readonly RunListRow[], chosen: readonly string[]): string[] {
  const present = new Set([...runs.map((run) => run.status), ...chosen])
  return [
    ...RUN_STATUSES.filter((status) => present.has(status)),
    ...[...present].filter((status) => !RUN_STATUSES.includes(status)).sort(),
  ]
}

/** The projects the project menu offers: those the runs have, and the chosen one, by name. */
export function projectChoices(runs: readonly RunListRow[], chosen: string | null): string[] {
  const names = new Set(runs.map((run) => run.project))
  if (chosen !== null) names.add(chosen)
  return [...names].sort((a, b) => a.localeCompare(b))
}

/** The kinds the kind menu offers: those the runs have, and the chosen one. */
export function kindChoices(runs: readonly RunListRow[], chosen: string | null): RunKind[] {
  const modes = new Set(runs.map((run) => run.mode))
  return KINDS.filter((kind) => modes.has(kind.mode) || kind.value === chosen)
}
