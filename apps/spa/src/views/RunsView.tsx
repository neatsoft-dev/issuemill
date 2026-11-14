import { batch, signal, useSignal } from "@preact/signals"
import { useEffect } from "preact/hooks"
import { useUrlFilters } from "@spy4x/preact-signals/use-url-filters"
import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { hasFilters, PERIODS, type RunFilters, type RunPeriod } from "@ui/runs-filter.ts"
import { RunsScreen } from "@ui/runs-screen.tsx"
import { runPath, SCREEN_PATHS } from "@ui/progressive.tsx"
import { engineRunsStore as store } from "../state/engine-runs.ts"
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

const isPeriod = (value: string | null): value is RunPeriod =>
  PERIODS.some((period) => period.value === value)

/**
 * Wires `/runs` to the runs store and the address. The store reads every run while the page is
 * open, and again on every hint that the mirror changed the old engine's tables. The search, the
 * filters and the page live in the address (`q`, `status` as a comma-separated list, `project`,
 * `kind`, `period` and `page`), so a reload or a shared link shows the same rows. A person below
 * operator goes to the app's home.
 */
export function RunsView() {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()
  useEffect(() => operator ? store.open() : undefined, [operator])

  const q = useSignal<string | number | null>(``)
  const status = useSignal<string | number | null>(``)
  const project = useSignal<string | number | null>(``)
  const kind = useSignal<string | number | null>(``)
  const period = useSignal<string | number | null>(`all`)
  const page = useSignal<string | number | null>(1)
  const { clearFilters } = useUrlFilters({
    q: { signal: q, urlParam: `q`, initialValue: `` },
    status: { signal: status, urlParam: `status`, initialValue: `` },
    project: { signal: project, urlParam: `project`, initialValue: `` },
    kind: { signal: kind, urlParam: `kind`, initialValue: `` },
    period: {
      signal: period,
      urlParam: `period`,
      initialValue: `all`,
      parser: (value) => isPeriod(value) ? value : `all`,
    },
    page: {
      signal: page,
      urlParam: `page`,
      initialValue: 1,
      parser: (value) => Math.max(1, Math.floor(Number(value)) || 1),
    },
  })
  const filters: RunFilters = {
    q: String(q.value ?? ``),
    status: String(status.value ?? ``).split(`,`).filter(Boolean),
    project: String(project.value ?? ``) || null,
    kind: String(kind.value ?? ``) || null,
    period: isPeriod(String(period.value)) ? period.value as RunPeriod : `all`,
  }
  const filtered = hasFilters(filters)

  useEffect(() => {
    runsPageActions.value = { focusSearch, clear: clearFilters, filtered }
  }, [filtered])
  useEffect(() => () => runsPageActions.value = null, [])

  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <RunsScreen
      runs={store.runs.value}
      error={store.error.value}
      onRetry={() => void store.refresh()}
      filters={filters}
      onFilters={(next) =>
        batch(() => {
          q.value = next.q
          status.value = next.status.join(`,`)
          project.value = next.project ?? ``
          kind.value = next.kind ?? ``
          period.value = next.period
          page.value = 1
        })}
      onClear={clearFilters}
      page={Number(page.value) || 1}
      onPage={(next) => page.value = next}
      now={Date.now()}
      runHref={runPath}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
