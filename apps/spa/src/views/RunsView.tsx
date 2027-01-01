import { batch, signal, useSignal } from "@preact/signals"
import { useEffect, useLayoutEffect, useRef } from "preact/hooks"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { useUrlFilters } from "@spy4x/preact-signals/use-url-filters"
import { Redirect, useLocation, useSearchParams } from "wouter-preact"
import { hasFilters, type RunFilters, type RunPeriod } from "@domain/engine"
import { canOpenAdmin } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { PERIODS, RunsScreen } from "@ui/runs-screen.tsx"
import { runPath, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { languages } from "../i18n.ts"
import { engineRunsStore as store, type RunsQuery } from "../state/engine-runs.ts"
import { preferencesState } from "../state/preferences.ts"
import { dashboardReadGroup, dashboardScope } from "../state/now-scope.ts"
import { sessionState } from "../state/session.ts"

/**
 * The Runs page's palette commands while it is open: focus the search, and clear the filters while
 * any is set. `null` on every other page.
 */
export const runsPageActions = signal<
  { focusSearch(): void; clear(): void; filtered: boolean } | null
>(null)

/** The search box of the Runs page's filter bar, which the palette's "Search runs" focuses. */
function focusSearch(): void {
  document.querySelector<HTMLInputElement>(`[data-e2e="runs-filters"] input[type="search"]`)
    ?.focus()
}

/** Whether the device is online: going offline reads again, so the device's copy shows. */
const network = createOnlineStatus()

/** How long the search waits after the last key before it reads. */
const SEARCH_PAUSE_MS = 250

const isPeriod = (value: string | null): value is RunPeriod =>
  PERIODS.some((period) => period.value === value)

/** The period an address's `period` names; all time for none or one that does not exist. */
const periodOf = (value: string | null): RunPeriod => isPeriod(value) ? value : `all`

/**
 * Wires `/runs` to the runs store and the address. The store reads the first page of the runs the
 * filters keep while the page is open, the next page on "Show more", and again on every hint that
 * the mirror changed the old engine's tables. The search and the filters live in the address (`q`,
 * `status` as a comma-separated list, `project`, `kind` and `period`), so a reload or a shared link
 * shows the same rows; an old link's `page` is ignored. A person below operator goes to the app's
 * home.
 */
export function RunsView() {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()

  const [search] = useSearchParams()
  // Taken from the address at once, so the first read already has its search and filters.
  const q = useSignal<string | number | null>(search.get(`q`) ?? ``)
  const status = useSignal<string | number | null>(search.get(`status`) ?? ``)
  const project = useSignal<string | number | null>(search.get(`project`) ?? ``)
  const kind = useSignal<string | number | null>(search.get(`kind`) ?? ``)
  const period = useSignal<string | number | null>(periodOf(search.get(`period`)))
  const { clearFilters } = useUrlFilters({
    q: { signal: q, urlParam: `q`, initialValue: `` },
    status: { signal: status, urlParam: `status`, initialValue: `` },
    project: { signal: project, urlParam: `project`, initialValue: `` },
    kind: { signal: kind, urlParam: `kind`, initialValue: `` },
    period: { signal: period, urlParam: `period`, initialValue: `all`, parser: periodOf },
  })
  const filters: RunFilters = {
    q: String(q.value ?? ``),
    status: String(status.value ?? ``).split(`,`).filter(Boolean),
    project: String(project.value ?? ``) || null,
    kind: String(kind.value ?? ``) || null,
    period: periodOf(String(period.value)),
  }
  const format = preferencesState.format.value
  const query: RunsQuery = {
    group: dashboardReadGroup.value,
    filters,
    format: { locale: format.locale, timeZone: format.timeZone, hourCycle: format.hourCycle },
    language: languages.translator.value.language,
  }
  const key = JSON.stringify(query)
  const filtered = hasFilters(filters)

  // The query first, so the read the page's opening starts already has it, and before the paint,
  // so the runs a last visit left for another query are never seen. Typing in the search waits
  // for a pause, so a word is one read, not one per letter; a menu's choice reads at once.
  const lastQ = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (query.group === undefined) return
    const typed = lastQ.current !== null && lastQ.current !== filters.q
    lastQ.current = filters.q
    if (!typed) return void store.setQuery(query)
    const timer = setTimeout(() => void store.setQuery(query), SEARCH_PAUSE_MS)
    return () => clearTimeout(timer)
  }, [key])
  const ready = operator && query.group !== undefined
  useEffect(() => ready ? store.open() : undefined, [ready])
  useEffect(() => network.watch(), [])
  // Gone offline: read again, so the device's copy answers and the page says what it shows is one.
  const online = network.online.value
  useEffect(() => void (online || store.refresh()), [online])
  useEffect(() => {
    runsPageActions.value = { focusSearch, clear: clearFilters, filtered }
  }, [filtered])
  useEffect(() => () => runsPageActions.value = null, [])

  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <RunsScreen
      scope={dashboardScope.value}
      runs={store.runs.value}
      answered={store.answered.value}
      meta={store.meta.value}
      failure={store.failure.value}
      readAt={store.readAt.value}
      onRetry={() => void store.refresh()}
      filters={filters}
      onFilters={(next) =>
        batch(() => {
          q.value = next.q
          status.value = next.status.join(`,`)
          project.value = next.project ?? ``
          kind.value = next.kind ?? ``
          period.value = next.period
        })}
      onClear={clearFilters}
      more={store.more.value}
      onMore={() => void store.loadMore()}
      runHref={runPath}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
