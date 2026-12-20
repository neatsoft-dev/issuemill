/**
 * The Runs page's filters (spy4x/ringmaster-prototype#196), worked out on the server: `GET /api/engine/runs`
 * reads the slim row of every run, and the search, the menus, their counts, the order and one page
 * are pure functions of them (docs/runs-page.md, "How it reads").
 *
 * @module
 */
import { type } from "arktype"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { searchEntries, type SearchEntry } from "@spy4x/platform/universal/text"
import { LANGUAGES } from "../identity/preferences.ts"
import type { EngineRunList, RunListRow } from "./overview.ts"
import { projectLabel } from "./project.ts"
import { RunMode } from "./run-mode.ts"
import { MODE_NAMES, modeName, RUN_STATUSES, runStatusText, runStatusWords } from "./run-words.ts"

/** How far back the page looks. */
export type RunPeriod = `today` | `7d` | `30d` | `all`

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
 * `#104`, `104`, `shop#104` and `<owner>/shop#104`, its status as stored and as shown ("timeout",
 * "Out of time"), and its kind; with `t`, also its status and its kind's name in `t`'s language.
 *
 * @param run The run.
 * @param title The run's title line ("#104 Its title", or "Lead run, 12 Nov 14:32").
 * @param t The reader's language, whose words find the run besides the English ones.
 */
export function runEntry(run: RunListRow, title: string, t?: Translator<string>): RunEntry {
  const number = run.issue?.split(`#`)[1]
  const kind = KINDS.find((candidate) => candidate.mode === run.mode)
  return {
    run,
    label: `${title} ${projectLabel(run.project)}`,
    aliases: [
      ...(run.issue && number ? [`#${number}`, number, `${run.project}#${number}`, run.issue] : []),
      run.status,
      runStatusWords(run.status),
      ...(kind ? [kind.value, kindLabel(kind), ...kind.aliases] : []),
      ...(t ? [runStatusText(run.status, t), ...(kind ? [modeName(kind.mode, t)] : [])] : []),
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

/** What the three menus read of a run. */
type RunFacets = Pick<RunListRow, `status` | `project` | `mode`>

/** Whether `run` passes every filter except `except`'s. */
function keeps(run: RunListRow, filters: RunFilters, scope: RunScope, except?: RunMenu): boolean {
  if (scope.hits !== null && !scope.hits.has(run)) return false
  if (scope.since !== null && Date.parse(run.startedAt) < scope.since) return false
  return keepsFacets(run, filters, except)
}

/** Whether a run with these facets passes the menus' filters except `except`'s. */
function keepsFacets(run: RunFacets, filters: RunFilters, except?: RunMenu): boolean {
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

/** Where a run sits in the list's order: whether it runs, its start and its id. */
export interface RunKey {
  running: boolean
  startedAt: string
  id: string
}

/** A run's {@link RunKey}. */
export const runKey = (run: RunListRow): RunKey => ({
  running: run.status === `running`,
  startedAt: run.startedAt,
  id: run.id,
})

/** The list's order: running runs first, then the newest first; a tie by id, the larger first. */
export function compareRunKeys(a: RunKey, b: RunKey): number {
  return Number(b.running) - Number(a.running) || b.startedAt.localeCompare(a.startedAt) ||
    b.id.localeCompare(a.id)
}

/** The runs every filter keeps, running ones pinned at the top, then the newest first. */
export function filterRuns(
  runs: readonly RunListRow[],
  filters: RunFilters,
  scope: RunScope,
): RunListRow[] {
  return runs.filter((run) => keeps(run, filters, scope))
    .sort((a, b) => compareRunKeys(runKey(a), runKey(b)))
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
    if (keeps(run, filters, scope, menu)) addCount(counts, run, menu, 1)
  }
  return counts
}

/** Adds `weight` to the count of the choice `run` has in `menu`. */
function addCount(counts: Map<string, number>, run: RunFacets, menu: RunMenu, weight: number) {
  const value = menu === `status`
    ? run.status
    : menu === `project`
    ? run.project
    : KINDS.find((kind) => kind.mode === run.mode)?.value
  if (value !== undefined) counts.set(value, (counts.get(value) ?? 0) + weight)
}

/**
 * The runs of one project, status and kind, counted: all of them, and those that started at or
 * after the period's start. A stand-in for that many rows of {@link runListPage}'s input.
 */
export interface RunGroup extends RunFacets {
  count: number
  sinceCount: number
}

/**
 * What {@link runListPage} answers besides the page, worked out from run groups instead of every
 * run, by the same rules: the total, each menu's counts and each menu's choices.
 */
export function groupedMenus(
  groups: readonly RunGroup[],
  filters: RunFilters,
  since: number | null,
): Pick<RunListPage, `total` | `counts` | `choices`> {
  const weight = (group: RunGroup) => since === null ? group.count : group.sinceCount
  const counts = (menu: RunMenu) => {
    const found = new Map<string, number>()
    for (const group of groups) {
      if (keepsFacets(group, filters, menu)) addCount(found, group, menu, weight(group))
    }
    for (const [value, count] of found) if (count === 0) found.delete(value)
    return Object.fromEntries(found)
  }
  return {
    total: groups.reduce(
      (sum, group) => sum + (keepsFacets(group, filters) ? weight(group) : 0),
      0,
    ),
    counts: { status: counts(`status`), project: counts(`project`), kind: counts(`kind`) },
    choices: {
      status: statusChoices(groups, filters.status),
      project: projectChoices(groups, filters.project),
      kind: kindChoices(groups, filters.kind).map((kind) => kind.value),
    },
  }
}

/**
 * The statuses the status menu offers: the known ones in the spec's order, then any other the runs
 * have, each only when some run has it or it is chosen.
 */
export function statusChoices(runs: readonly RunFacets[], chosen: readonly string[]): string[] {
  const present = new Set([...runs.map((run) => run.status), ...chosen])
  return [
    ...RUN_STATUSES.filter((status) => present.has(status)),
    ...[...present].filter((status) => !RUN_STATUSES.includes(status)).sort(),
  ]
}

/** The projects the project menu offers: those the runs have, and the chosen one, by name. */
export function projectChoices(runs: readonly RunFacets[], chosen: string | null): string[] {
  const names = new Set(runs.map((run) => run.project))
  if (chosen !== null) names.add(chosen)
  return [...names].sort((a, b) => a.localeCompare(b))
}

/** The kinds the kind menu offers: those the runs have, and the chosen one. */
export function kindChoices(runs: readonly RunFacets[], chosen: string | null): RunKind[] {
  const modes = new Set(runs.map((run) => run.mode))
  return KINDS.filter((kind) => modes.has(kind.mode) || kind.value === chosen)
}

/** How many runs one page holds when the query names no `limit`. */
export const RUN_PAGE_SIZE = 50

/** The most runs one page holds: a larger `limit` is cut to it. */
export const RUN_PAGE_MAX = 500

/** The longest search the query takes, in characters. */
export const RUN_SEARCH_MAX = 200

/** Whether `zone` is an IANA time zone this runtime knows. */
function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat(`en`, { timeZone: zone })
    return true
  } catch {
    return false
  }
}

/** Whether `tag` is one well-formed BCP 47 language tag. */
function isLocale(tag: string): boolean {
  try {
    return Intl.getCanonicalLocales(tag).length === 1
  } catch {
    return false
  }
}

/**
 * The query of `GET /api/engine/runs`, as the address carries it: each a string. `status` is a
 * comma-separated list; `since` an ISO time (the SPA works it out from the period, so "today" is the
 * reader's own midnight); `tz`, `locale` and `hour` the reader's time zone, region format and clock,
 * used only to write the "Lead run, 12 Nov 14:32" title line the search matches; `lang` the
 * interface language the page shows, one of `LANGUAGES`, whose title line, status and kind words
 * the search matches besides the English ones (absent: English only); `limit` a whole
 * number from 1, cut to {@link RUN_PAGE_MAX}. A status, project or kind no run has is no error: it
 * finds nothing, as the page did before. Any other key is ignored.
 */
export const RunListQuery = type({
  "q?": `string <= ${RUN_SEARCH_MAX}`,
  "status?": `string <= 1000`,
  "project?": `string <= 200`,
  "kind?": `string <= 40`,
  "since?": `string.date.iso`,
  "tz?": type(`0 < string <= 64`).narrow(isTimeZone),
  "locale?": type(`0 < string <= 64`).narrow(isLocale),
  "hour?": `'h12' | 'h23'`,
  "lang?": type.enumerated(...LANGUAGES),
  "cursor?": `0 < string <= 1000`,
  "limit?": /^[1-9][0-9]{0,5}$/,
})

/** What one page is asked for: the filters, the period's start, the size and where it starts. */
export interface RunPageRequest {
  /** The filters; their `period` is ignored for `since`. */
  filters: RunFilters
  /** The earliest start kept, in epoch milliseconds; `null` for all time. */
  since: number | null
  limit: number
  /** The last run of the page before; `null` for the first page. */
  after: RunKey | null
}

/** A valid {@link RunListQuery} as a {@link RunPageRequest}, with no position yet. */
export function runPageRequest(query: typeof RunListQuery.infer): RunPageRequest {
  const optional = (value: string | undefined) => value === undefined || value === `` ? null : value
  return {
    filters: {
      q: query.q ?? ``,
      status: (query.status ?? ``).split(`,`).filter(Boolean),
      project: optional(query.project),
      kind: optional(query.kind),
      period: `all`,
    },
    since: query.since === undefined ? null : Date.parse(query.since),
    limit: Math.min(RUN_PAGE_MAX, query.limit === undefined ? RUN_PAGE_SIZE : Number(query.limit)),
    after: null,
  }
}

/** One page of the list, with the key the next page starts after: `null` on the last page. */
export type RunListPage = Omit<EngineRunList, `next`> & { nextKey: RunKey | null }

/**
 * One page of the Runs list over every run: the runs the filters and the search keep, in the list's
 * order, after `request.after`, at most `request.limit` of them; how many there are in all; each
 * menu's counts; and each menu's choices over every run. A run added or gone between two pages does
 * not shift the next one, which starts strictly after the last run shown.
 *
 * @param runs Every run.
 * @param request The filters, the period's start, the size and the position.
 * @param title A run's title line, as the reader sees it; called only for a search.
 * @param t The reader's language, whose status and kind words the search matches ({@link runEntry}).
 */
export function runListPage(
  runs: readonly RunListRow[],
  request: RunPageRequest,
  title: (run: RunListRow) => string,
  t?: Translator<string>,
): RunListPage {
  const { filters, since, limit, after } = request
  const hits = filters.q.trim() === ``
    ? null
    : searchHits(filters.q, runs.map((run) => runEntry(run, title(run), t)))
  const scope = { hits, since }
  const kept = filterRuns(runs, filters, scope)
  const found = after === null ? 0 : kept.findIndex((run) => compareRunKeys(after, runKey(run)) < 0)
  const start = found === -1 ? kept.length : found
  const page = kept.slice(start, start + limit)
  const counts = (menu: RunMenu) => Object.fromEntries(menuCounts(runs, filters, scope, menu))
  return {
    runs: page,
    nextKey: start + limit < kept.length ? runKey(page[page.length - 1]) : null,
    total: kept.length,
    counts: { status: counts(`status`), project: counts(`project`), kind: counts(`kind`) },
    choices: {
      status: statusChoices(runs, filters.status),
      project: projectChoices(runs, filters.project),
      kind: kindChoices(runs, filters.kind).map((kind) => kind.value),
    },
  }
}
