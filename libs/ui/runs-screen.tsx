/**
 * Runs (spy4x/ringmaster#196): every run, newest first, with the ones still going pinned at the
 * top. A search and filters by status, project, kind and period narrow it; each choice shows how
 * many runs it would leave. `f` focuses the search, `x` clears every filter, and `j`/`k`/Enter
 * move through the rows and open one.
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useMemo, useRef, useState } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { DataTable, type DataTableColumn } from "@spy4x/preact-ui/data-table"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { FilterBar, type FilterBarMenu } from "@spy4x/preact-ui/filter-bar"
import { Elapsed, useFormat } from "@spy4x/preact-ui/format"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { projectLabel, type RunListRow } from "@domain/engine"
import { EngineStatus } from "./engine-parts.tsx"
import { duration, runStatus, usdMicros } from "./engine-overview-text.ts"
import { runHeading } from "./engine-run-text.ts"
import { SKELETON_DELAY_MS } from "./now-text.ts"
import type { Navigate } from "./progressive.tsx"
import {
  filterRuns,
  hasFilters,
  kindChoices,
  kindLabel,
  menuCounts,
  PERIODS,
  periodStart,
  projectChoices,
  runEntry,
  type RunFilters,
  type RunPeriod,
  searchHits,
  statusChoices,
} from "./runs-filter.ts"

/** Every fixed string of the Runs page, in the spec's words. */
export const RUNS_TEXT = {
  title: `Runs`,
  subtitle: `Every run, newest first`,
  caption: `Runs`,
  search: `Search runs`,
  searchPlaceholder: `Search runs by issue, title or project`,
  status: `Status`,
  project: `Project`,
  kind: `Kind`,
  period: `Period`,
  anyKind: `Any kind`,
  anyProject: `Any project`,
  run: `Run`,
  started: `Started`,
  duration: `Duration`,
  cost: `Cost`,
  noMatch: `No runs match these filters.`,
  clear: `Clear filters`,
  emptyTitle: `No runs yet`,
  emptyBody: `The lead starts a run at its next check, once a project's lead limit is above 0.`,
  loading: `Loading runs`,
  error: `Couldn't load runs. Check your connection, then try again.`,
  retry: `Try again`,
  count: (n: string, one: boolean) => `${n} ${one ? `run` : `runs`}`,
} as const

/** How many runs one page of the table shows. */
export const RUNS_PAGE_SIZE = 50

/** A link alone on its line: the house touch target (ui-layout rule 8). */
const TAP = `min-h-11 sm:min-h-9`

/**
 * On a phone only the Run column shows, its second line carrying the rest, so nothing scrolls
 * sideways; every row is positioned, so its title link's `::after` covers the whole row.
 */
const TABLE =
  `[&_tbody_tr]:relative max-sm:[&_th:not(:first-child)]:hidden max-sm:[&_td:not(:first-child)]:hidden max-sm:[&_td]:px-4 max-sm:[&_th]:px-4`

/** The title link: the whole row is its target, through a stretched `::after`. */
const ROW_LINK =
  `font-medium line-clamp-2 wrap-anywhere after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-focus`

export interface RunsScreenProps {
  /** Every run, newest first; `null` until the first read arrives. */
  runs: RunListRow[] | null
  /** Why the last read failed, or `null`. */
  error: string | null
  /** Reads the runs again. */
  onRetry: () => void
  filters: RunFilters
  /** Called with the filters a control asked for. */
  onFilters: (filters: RunFilters) => void
  /** Clears every filter and the search at once. */
  onClear: () => void
  /** The table's page, 1-based. */
  page: number
  onPage: (page: number) => void
  /** The present, in epoch milliseconds: where the periods count back from. */
  now: number
  /** A run's page. */
  runHref: (id: string) => string
  navigate?: Navigate
  /** Whether single-key shortcuts (`f`, `x`, `j`, `k`) are on. */
  singleKeys?: boolean
}

/** The page's header, the same in every state. */
function Header({ navigate }: { navigate?: Navigate }): JSX.Element {
  return (
    <PageHeader
      title={RUNS_TEXT.title}
      subtitle={RUNS_TEXT.subtitle}
      titleDataE2E="page-title"
      navigate={navigate}
    />
  )
}

/** Nothing for {@link SKELETON_DELAY_MS}, then skeletons shaped like the rows. */
function Loading(): JSX.Element {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={RUNS_TEXT.loading} data-e2e="runs-loading">
      {shown ? <LoadingSkeleton rows={8} /> : null}
    </div>
  )
}

/** The read failed: the spec's words and Try again. */
function ReadError({ onRetry }: { onRetry: () => void }): JSX.Element {
  return (
    <div class="flex flex-col items-start gap-3" data-e2e="runs-error">
      <ErrorState message={RUNS_TEXT.error} />
      <Button variant="secondary" onClick={onRetry} class={TAP}>{RUNS_TEXT.retry}</Button>
    </div>
  )
}

/** The Runs page; see the module's comment. */
export function RunsScreen(props: RunsScreenProps): JSX.Element {
  const { runs, error, onRetry, navigate } = props
  let body: JSX.Element
  if (runs === null) body = error === null ? <Loading /> : <ReadError onRetry={onRetry} />
  else if (runs.length === 0) {
    body = (
      <>
        {error !== null ? <ReadError onRetry={onRetry} /> : null}
        <div data-e2e="runs-empty">
          <EmptyState
            title={RUNS_TEXT.emptyTitle}
            headingLevel={2}
            description={RUNS_TEXT.emptyBody}
          />
        </div>
      </>
    )
  } else body = <RunsList {...props} runs={runs} />
  return (
    <Stack gap="lg">
      <Header navigate={navigate} />
      {body}
    </Stack>
  )
}

/** The search, the filters and the table over runs that exist. */
function RunsList(props: RunsScreenProps & { runs: RunListRow[] }): JSX.Element {
  const { runs, filters, onFilters, onClear, now, runHref, navigate, singleKeys = true } = props
  const format = useFormat()
  const bar = useRef<HTMLDivElement>(null)
  const when = (at: string) => `${format.dayMonth(at)} ${format.time(at)}`
  const titled = useMemo(
    () => runs.map((run) => ({ run, title: runHeading(run, when(run.startedAt)) })),
    [runs, format],
  )
  const titles = useMemo(() => new Map(titled.map(({ run, title }) => [run, title])), [titled])
  const entries = useMemo(() => titled.map(({ run, title }) => runEntry(run, title)), [titled])
  const todayStart = new Date(now).setHours(0, 0, 0, 0)
  const scope = {
    hits: useMemo(() => searchHits(filters.q, entries), [filters.q, entries]),
    since: periodStart(filters.period, now, todayStart),
  }
  const shown = filterRuns(runs, filters, scope)
  const statusCounts = menuCounts(runs, filters, scope, `status`)
  const projectCounts = menuCounts(runs, filters, scope, `project`)
  const kindCounts = menuCounts(runs, filters, scope, `kind`)
  const set = (change: Partial<RunFilters>) => onFilters({ ...filters, ...change })

  useHotkeys([
    {
      keys: `f`,
      handler: () => bar.current?.querySelector<HTMLInputElement>(`input[type=search]`)?.focus(),
    },
    { keys: `x`, handler: () => hasFilters(filters) && onClear() },
  ], { enabled: singleKeys })

  const menus: FilterBarMenu[] = [
    {
      id: `status`,
      label: RUNS_TEXT.status,
      multiple: true,
      value: [...filters.status],
      onChange: (status) => set({ status }),
      options: statusChoices(runs, filters.status).map((status) => ({
        value: status,
        label: runStatus(status).text,
        count: statusCounts.get(status) ?? 0,
      })),
    },
    {
      id: `project`,
      label: RUNS_TEXT.project,
      anyLabel: RUNS_TEXT.anyProject,
      value: filters.project,
      onChange: (project) => set({ project }),
      options: projectChoices(runs, filters.project).map((project) => ({
        value: project,
        label: projectLabel(project),
        count: projectCounts.get(project) ?? 0,
      })),
    },
    {
      id: `kind`,
      label: RUNS_TEXT.kind,
      anyLabel: RUNS_TEXT.anyKind,
      value: filters.kind,
      onChange: (kind) => set({ kind }),
      options: kindChoices(runs, filters.kind).map((kind) => ({
        value: kind.value,
        label: kindLabel(kind),
        count: kindCounts.get(kind.value) ?? 0,
      })),
    },
    {
      id: `period`,
      label: RUNS_TEXT.period,
      value: filters.period === `all` ? null : filters.period,
      onChange: (period) => set({ period: (period ?? `all`) as RunPeriod }),
      // "All" is the menu's own "any" choice, so it shows no chip.
      anyLabel: PERIODS.find((period) => period.value === `all`)!.label,
      options: PERIODS.filter((period) => period.value !== `all`).map((period) => ({
        value: period.value,
        label: period.label,
      })),
    },
  ]

  const columns: DataTableColumn<RunListRow, `id`>[] = [
    {
      id: `run`,
      header: RUNS_TEXT.run,
      render: (run) => (
        <div class="flex min-w-64 max-w-md flex-col gap-1 max-sm:min-w-0">
          <Link
            href={runHref(run.id)}
            navigate={navigate}
            class={ROW_LINK}
            data-e2e="runs-row-link"
          >
            <bdi>{titles.get(run)}</bdi>
          </Link>
          {/* One line on a phone: the project truncates, and the start stays on the run's page. */}
          <span
            class="flex min-w-0 items-center gap-x-2 whitespace-nowrap text-muted sm:hidden"
            data-e2e="runs-row-meta"
          >
            <span class="shrink-0">
              <EngineStatus label={runStatus(run.status)} />
            </span>
            <bdi class="w-0 min-w-0 flex-1 truncate">{projectLabel(run.project)}</bdi>
            <span class="shrink-0">
              <RunDuration run={run} />
            </span>
            <span class="shrink-0 tabular-nums">{usdMicros(run.costMicros)}</span>
          </span>
        </div>
      ),
    },
    {
      id: `project`,
      header: RUNS_TEXT.project,
      render: (run) => <bdi class="whitespace-nowrap">{projectLabel(run.project)}</bdi>,
    },
    {
      id: `status`,
      header: RUNS_TEXT.status,
      // Above the row's link, so the meaning's tooltip shows on hover.
      render: (run) => (
        <span class="relative whitespace-nowrap">
          <EngineStatus label={runStatus(run.status)} />
        </span>
      ),
    },
    {
      id: `started`,
      header: RUNS_TEXT.started,
      render: (run) => <span class="whitespace-nowrap">{when(run.startedAt)}</span>,
    },
    {
      id: `duration`,
      header: RUNS_TEXT.duration,
      render: (run) => <RunDuration run={run} />,
    },
    {
      id: `cost`,
      header: RUNS_TEXT.cost,
      align: `right`,
      render: (run) => (
        <span class="tabular-nums whitespace-nowrap">{usdMicros(run.costMicros)}</span>
      ),
    },
  ]

  const pages = Math.ceil(shown.length / RUNS_PAGE_SIZE)
  return (
    <>
      {props.error !== null ? <ReadError onRetry={props.onRetry} /> : null}
      <div ref={bar} data-e2e="runs-filters">
        <FilterBar
          search={{
            value: filters.q,
            onChange: (q) => set({ q }),
            label: RUNS_TEXT.search,
            placeholder: RUNS_TEXT.searchPlaceholder,
            hotkeyHint: singleKeys ? `f` : undefined,
          }}
          filters={menus}
          count={
            <span data-e2e="runs-count">
              {RUNS_TEXT.count(format.number(shown.length), shown.length === 1)}
            </span>
          }
          onClear={onClear}
          clearLabel={RUNS_TEXT.clear}
        />
      </div>
      <DataTable
        class={TABLE}
        columns={columns}
        rows={shown}
        sort={[]}
        onSortChange={() => {}}
        caption={RUNS_TEXT.caption}
        captionHidden
        rowKey={(run) => run.id}
        rowDataE2E="runs-row"
        cursor={{
          onOpen: (run) => navigate?.(runHref(run.id)),
          enabled: singleKeys,
        }}
        paging={pages > 1
          ? { page: props.page, pageSize: RUNS_PAGE_SIZE, onChange: props.onPage }
          : undefined}
        empty={
          <div data-e2e="runs-no-match">
            <EmptyState
              title={RUNS_TEXT.noMatch}
              headingLevel={2}
              inset
              action={
                <Button variant="secondary" onClick={onClear} class={TAP}>
                  {RUNS_TEXT.clear}
                </Button>
              }
            />
          </div>
        }
      />
    </>
  )
}

/** How long a run took, or has run so far, ticking while it is going. */
function RunDuration({ run }: { run: RunListRow }): JSX.Element {
  // Isolated, so an RTL page keeps "10 h 1 min" in its own order.
  return (
    <bdi>
      <Elapsed
        start={run.startedAt}
        end={run.endedAt ?? undefined}
        labels={{ duration: (ms) => duration(ms / 1000) }}
        class="whitespace-nowrap"
      />
    </bdi>
  )
}
