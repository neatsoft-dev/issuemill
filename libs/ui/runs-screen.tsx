/**
 * Runs (spy4x/ringmaster-prototype#196): every run, newest first, with the ones still going pinned at the
 * top, a page at a time: "Show more" below the table, or scrolling to it, reads the next page. A
 * search and filters by status, project, kind and period narrow it on the server; each choice
 * shows how many runs it would leave. `f` focuses the search, `x` clears every filter, and
 * `j`/`k`/Enter move through the rows read so far and open one. Only the rows near the viewport
 * are in the page.
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { createInViewObserver } from "@spy4x/preact-charts/use-in-view"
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
import { DashboardGroups, type DashboardScope } from "./dashboard-groups.tsx"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import {
  type EngineRunList,
  failedJob,
  hasFilters,
  KINDS,
  projectLabel,
  type RunFilters,
  type RunListRow,
  type RunPeriod,
} from "@domain/engine"
import { EngineStatus, OfflineCopy, OfflinePage, ReadFailure, ROW_LINK } from "./engine-parts.tsx"
import { duration, modeName, runLabel, runStatus, usdMicros } from "./engine-overview-text.ts"
import { runTitle } from "./engine-run-text.ts"
import { useAppText } from "./shell/i18n.ts"
import { useWaited } from "./notes/notes-screen.tsx"
import type { Navigate } from "./shell/progressive.tsx"

/** The period menu's choices, in order; `all` is the default. */
export const PERIODS: readonly { value: RunPeriod; label: string }[] = [
  { value: `today`, label: `Today` },
  { value: `7d`, label: `7 days` },
  { value: `30d`, label: `30 days` },
  { value: `all`, label: `All` },
]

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
  emptyBody: `Turn on Automation in Projects to allow new runs and automatic merges.`,
  loading: `Loading runs`,
  error: `Couldn't load runs. Check your connection, then try again.`,
  refused: `The server refused to show these runs. Sign in again, or try again later.`,
  retry: `Try again`,
  more: `Show more`,
  loadingMore: `Loading more runs…`,
  moreError: `Couldn't load more runs. Check your connection, then try again.`,
  count: (n: string, one: boolean) => `${n} ${one ? `run` : `runs`}`,
} as const

/** Where "Show more" stands: nothing asked, reading, or the last one failed. */
export type RunsMoreState = `idle` | `loading` | `failed`

/**
 * On a phone only the Run column shows, its second line carrying the rest, so nothing scrolls
 * sideways; every row is positioned, so its title link's `::after` covers the whole row.
 */
const TABLE =
  `[&_tbody_tr]:relative max-sm:[&_th:not(:first-child)]:hidden max-sm:[&_td:not(:first-child)]:hidden max-sm:[&_td]:px-4 max-sm:[&_th]:px-4`

export interface RunsScreenProps {
  scope?: DashboardScope
  /** The runs read so far, in the list's order; `null` until the first page arrives. */
  runs: RunListRow[] | null
  /**
   * The filters `runs` were read for. They differ from `filters` while the next read is pending,
   * and they alone tell "no run yet" from "no run matches".
   */
  answered: RunFilters
  /** The last answer's total, each menu's counts and choices, and its next cursor. */
  meta: Omit<EngineRunList, `runs`> | null
  /** Why the last read failed: the server refused, or it could not be reached; `null`: it did not. */
  failure: `refused` | `unreachable` | null
  /** Reads the runs again. */
  onRetry: () => void
  filters: RunFilters
  /** Called with the filters a control asked for. */
  onFilters: (filters: RunFilters) => void
  /** Clears every filter and the search at once. */
  onClear: () => void
  /** Where "Show more" stands. */
  more: RunsMoreState
  /** Reads the next page; "Show more" and the end of the list coming into view call it. */
  onMore: () => void
  /** A run's page. */
  runHref: (id: string) => string
  navigate?: Navigate
  /**
   * When the device's copy shown was taken (ISO): the page says its rows are a copy, and a running
   * run's duration stops there. `null` or left out: the rows are the server's answer, or none.
   */
  readAt?: string | null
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

/** Nothing for a fast read, then skeletons shaped like the rows. */
function Loading(): JSX.Element {
  const shown = useWaited(true)
  return (
    <div role="status" aria-label={RUNS_TEXT.loading} data-e2e="runs-loading">
      {shown ? <LoadingSkeleton rows={8} /> : null}
    </div>
  )
}

/** The read failed: a refusal's words or the connection's, and Try again. */
function ReadError(
  { failure, onRetry }: { failure: `refused` | `unreachable`; onRetry: () => void },
): JSX.Element {
  return (
    <ReadFailure
      message={failure === `refused` ? RUNS_TEXT.refused : RUNS_TEXT.error}
      onRetry={onRetry}
      retryLabel={RUNS_TEXT.retry}
      dataE2E="runs-error"
    />
  )
}

/** The notice that the rows are the device's copy, else the last read's failure, if any. */
function Problem(
  { readAt = null, failure, onRetry }: Pick<RunsScreenProps, `readAt` | `failure` | `onRetry`>,
): JSX.Element | null {
  if (readAt !== null) {
    return <OfflineCopy page={OfflinePage.Runs} at={readAt} dataE2E="runs-offline" />
  }
  return failure !== null ? <ReadError failure={failure} onRetry={onRetry} /> : null
}

/** The Runs page; see the module's comment. */
export function RunsScreen(props: RunsScreenProps): JSX.Element {
  const { runs, failure, onRetry, navigate } = props
  let body: JSX.Element
  if (runs === null) {
    body = failure === null ? <Loading /> : <ReadError failure={failure} onRetry={onRetry} />
  } // The server answers only the runs the filters keep: none under filters is "no match", with the
  // filters still there to change. The shown answer's filters decide, not the address's, so clearing
  // a no-match filter keeps the filter bar and the search's focus until the new answer arrives.
  else if (runs.length === 0 && !hasFilters(props.answered)) {
    body = (
      <>
        <Problem {...props} />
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
      <DashboardGroups {...props.scope} />
      {body}
    </Stack>
  )
}

/** The search, the filters and the table over runs that exist. */
function RunsList(props: RunsScreenProps & { runs: RunListRow[] }): JSX.Element {
  const { runs, meta, filters, onFilters, onClear, runHref, navigate, singleKeys = true } = props
  const copyAt = props.readAt ?? null
  const format = useFormat()
  const t = useAppText()
  const bar = useRef<HTMLDivElement>(null)
  const when = (at: string) => `${format.dayMonth(at)} ${format.time(at)}`
  const total = meta?.total ?? runs.length
  const choices = meta?.choices ?? { status: [], project: [], kind: [] }
  // Own keys only: a project named like an object's method counts nothing.
  const count = (counts: Record<string, number> | undefined, value: string) =>
    counts && Object.hasOwn(counts, value) ? counts[value] : 0
  const set = (change: Partial<RunFilters>) => onFilters({ ...filters, ...change })
  // The row count when "Show more" was pressed: the first new row takes the focus once it arrives,
  // even when it was the last page and the button is gone. The table moves it when `focusKey`
  // changes, so each press clears the key: the same run can be asked for again after a new search.
  const focusFrom = useRef<number | null>(null)
  const [focusKey, setFocusKey] = useState<string>()
  useEffect(() => {
    const from = focusFrom.current
    if (from === null || runs.length <= from) return
    focusFrom.current = null
    setFocusKey(runs[from].id)
  }, [runs.length])
  useEffect(() => {
    if (props.more === `failed`) focusFrom.current = null
  }, [props.more])
  // A press belongs to the list it was made in.
  const query = JSON.stringify(filters)
  useEffect(() => {
    focusFrom.current = null
  }, [query])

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
      options: choices.status.map((status) => ({
        value: status,
        label: runStatus(status, t).text,
        count: count(meta?.counts.status, status),
      })),
    },
    {
      id: `project`,
      label: RUNS_TEXT.project,
      anyLabel: RUNS_TEXT.anyProject,
      value: filters.project,
      onChange: (project) => set({ project }),
      options: choices.project.map((project) => ({
        value: project,
        label: projectLabel(project),
        count: count(meta?.counts.project, project),
      })),
    },
    {
      id: `kind`,
      label: RUNS_TEXT.kind,
      anyLabel: RUNS_TEXT.anyKind,
      value: filters.kind,
      onChange: (kind) => set({ kind }),
      options: KINDS.filter((kind) => choices.kind.includes(kind.value)).map((kind) => ({
        value: kind.value,
        label: modeName(kind.mode, t),
        count: count(meta?.counts.kind, kind.value),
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

  // The windowed table sizes its columns by the first rows and lets a cell break anywhere. The
  // least widths leave room for a longer value further down, and `wrap-normal` keeps words whole.
  const columns: DataTableColumn<RunListRow, `id`>[] = [
    {
      id: `run`,
      header: RUNS_TEXT.run,
      render: (run) => (
        <div class="flex min-w-40 max-w-md flex-col gap-1 max-sm:min-w-0">
          <Link
            href={runHref(run.id)}
            navigate={navigate}
            class={ROW_LINK}
            data-e2e="runs-row-link"
          >
            <bdi>{runTitle(run, when(run.startedAt), t)}</bdi>
          </Link>
          {failedJob(run)
            ? <span class="text-sm text-muted wrap-anywhere">{runLabel(run, t).title}</span>
            : null}
          {/* One line on a phone: the project truncates, and the start stays on the run's page. */}
          <span
            class="flex min-w-0 items-center gap-x-2 whitespace-nowrap text-muted sm:hidden"
            data-e2e="runs-row-meta"
          >
            <span class="shrink-0">
              <EngineStatus label={runLabel(run, t)} />
            </span>
            <bdi class="w-0 min-w-0 flex-1 truncate">{projectLabel(run.project)}</bdi>
            <span class="shrink-0">
              <RunDuration run={run} copyAt={copyAt} />
            </span>
            <span class="shrink-0 tabular-nums">{usdMicros(run.costMicros)}</span>
          </span>
        </div>
      ),
    },
    {
      id: `project`,
      header: RUNS_TEXT.project,
      // Above the row's link, so a cut name's tooltip shows on hover.
      render: (run) => (
        <bdi
          class="relative inline-block max-w-36 truncate align-bottom"
          title={projectLabel(run.project)}
        >
          {projectLabel(run.project)}
        </bdi>
      ),
    },
    {
      id: `status`,
      header: RUNS_TEXT.status,
      // Above the row's link, so the meaning's tooltip shows on hover.
      render: (run) => (
        <span class="relative inline-block min-w-30 wrap-normal">
          <EngineStatus label={runLabel(run, t)} />
        </span>
      ),
    },
    {
      id: `started`,
      header: RUNS_TEXT.started,
      render: (run) => <span class="inline-block min-w-28 wrap-normal">{when(run.startedAt)}</span>,
    },
    {
      id: `duration`,
      header: RUNS_TEXT.duration,
      render: (run) => (
        <span class="inline-block min-w-20">
          <RunDuration run={run} copyAt={copyAt} />
        </span>
      ),
    },
    {
      id: `cost`,
      header: RUNS_TEXT.cost,
      align: `right`,
      render: (run) => (
        <span class="inline-block min-w-14 tabular-nums wrap-normal">
          {usdMicros(run.costMicros)}
        </span>
      ),
    },
  ]

  return (
    <>
      <Problem {...props} />
      <div ref={bar} data-e2e="runs-filters">
        {/* The library makes search, filters and clear all 32 px from `sm`, so they match. */}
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
              {RUNS_TEXT.count(format.number(total), total === 1)}
            </span>
          }
          onClear={onClear}
          clearLabel={RUNS_TEXT.clear}
        />
      </div>
      <DataTable
        class={TABLE}
        columns={columns}
        rows={runs}
        sort={[]}
        onSortChange={() => {}}
        caption={RUNS_TEXT.caption}
        captionHidden
        rowKey={(run) => run.id}
        rowDataE2E="runs-row"
        // An estimate for the rows not yet measured: an ordinary row is 77 px on a phone, 53 wide.
        windowing={{ rowHeight: 65, focusKey }}
        cursor={{
          onOpen: (run) => navigate?.(runHref(run.id)),
          enabled: singleKeys,
        }}
        empty={
          <div data-e2e="runs-no-match">
            <EmptyState
              title={RUNS_TEXT.noMatch}
              headingLevel={2}
              inset
              action={
                <Button variant="secondary" onClick={onClear} class={TOUCH_HEIGHT}>
                  {RUNS_TEXT.clear}
                </Button>
              }
            />
          </div>
        }
      />
      {meta?.next
        ? (
          <ShowMore
            more={props.more}
            onMore={props.onMore}
            onPress={() => {
              focusFrom.current = runs.length
              setFocusKey(undefined)
            }}
            rows={runs.length}
          />
        )
        : null}
    </>
  )
}

/**
 * "Show more" under the table: it reads the next page, and so does its coming into view while
 * nothing is being read. A failed read says so above it and does not start again on its own; the
 * button then tries again. Busy, the button keeps its focus; once the rows arrive, focus moves to
 * the first new row's link, so the keyboard carries on where the list grew, not at the top.
 */
function ShowMore(
  { more, onMore, onPress, rows }: {
    more: RunsMoreState
    onMore: () => void
    /** The button was pressed: the list moves the focus to the rows it brings. */
    onPress: () => void
    rows: number
  },
): JSX.Element {
  const area = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = area.current
    if (element === null || more !== `idle`) return
    const observer = createInViewObserver(element, (visible) => visible && onMore())
    return () => observer?.disconnect()
  }, [more, rows])

  return (
    <div ref={area} class="flex flex-col items-center gap-3" data-e2e="runs-more-area">
      {more === `failed`
        ? <ErrorState message={RUNS_TEXT.moreError} dataE2E="runs-more-error" />
        : null}
      <Button
        variant="secondary"
        class={`${TOUCH_HEIGHT} min-w-48`}
        busy={more === `loading`}
        busyLabel={RUNS_TEXT.loadingMore}
        onClick={() => {
          onPress()
          onMore()
        }}
        data-e2e="runs-more"
      >
        {more === `failed` ? RUNS_TEXT.retry : RUNS_TEXT.more}
      </Button>
    </div>
  )
}

/**
 * How long a run took, or has run so far, ticking while it is going; on the device's copy taken
 * at `copyAt`, a running run's duration stops there.
 */
function RunDuration({ run, copyAt }: { run: RunListRow; copyAt: string | null }): JSX.Element {
  // Isolated, so an RTL page keeps "10 h 1 min" in its own order.
  return (
    <bdi>
      <Elapsed
        start={run.startedAt}
        end={run.endedAt ?? copyAt ?? undefined}
        labels={{ duration: (ms) => duration(ms / 1000) }}
        class="whitespace-nowrap"
      />
    </bdi>
  )
}
