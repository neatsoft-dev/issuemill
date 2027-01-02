/**
 * The visual Day page (`/days/:date`): a calendar day's spend against its daily limit, per-provider
 * totals, projects worked on with closed vs remaining counts, and finished runs grouped by project.
 * Renders inside `AppFrame` `wide` (64 rem). Pure: props in, callbacks out.
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { isolate } from "@spy4x/preact-ui/bdi"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { PrevNext } from "@spy4x/preact-ui/prev-next"
import { Progress } from "@spy4x/preact-ui/progress"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import { UsageMeter } from "@spy4x/preact-ui/usage-meter"
import { WidgetCard, WidgetStat } from "@spy4x/preact-ui/widget-card"
import {
  type DailyDigestPage,
  type DailyDigestProject,
  type DailyDigestProvider,
  type DailyDigestRun,
  isIsoCalendarDate,
  MICROS_PER_USD,
} from "@domain/engine"
import { AGENT_NAMES } from "./account-label.tsx"
import { DashboardGroups, type DashboardScope } from "./dashboard-groups.tsx"
import { centsMicros, count, duration, runStatus, usd, usdMicros } from "./engine-overview-text.ts"
import { EngineStatus, INLINE_ROW_LINK, OfflineCopy, OfflinePage } from "./engine-parts.tsx"
import { HistoryError, HistoryLoading, useTitleFocus } from "./history-parts.tsx"
import { useAppText } from "./shell/i18n.ts"
import type { Navigate } from "./shell/progressive.tsx"

/** Default project count before the expand button shows the rest. */
const DEFAULT_PROJECTS = 6
/** Default finished run count per project before the expand button shows all runs. */
const DEFAULT_RUNS_PER_PROJECT = 3

/** Fixed strings for the Day page. */
export const DAY_TEXT = {
  heading: `Day`,
  loading: `Loading day`,
  error: `Couldn't load this day. Check your connection, then try again.`,
  invalidTitle: `Invalid date`,
  invalidBody: (date: string) =>
    `"${date}" is not a valid calendar date. Use YYYY-MM-DD, for example 2026-12-16.`,
  emptyTitle: (date: string) => `Nothing ran on ${date}`,
  emptyBody: `No runs started or finished during this day.`,
  spendTitle: `Spend and daily limit`,
  dailyLimit: `Daily limit`,
  noLimitSet: `No daily limit set`,
  apiValueLabel: (amount: string) => `Estimated API value: ${amount}`,
  billedCashLabel: (amount: string) => `Billed cash: ${amount}`,
  unknown: `unknown`,
  pendingEstimates: (n: number, amount: string) =>
    `${count(n)} pending ${n === 1 ? `estimate` : `estimates`} (${amount})`,
  sharedCaps: (accounts: readonly string[]) => `Shared cap: ${accounts.join(`, `)}`,
  sameAsYesterday: `Same as yesterday`,
  moreThanYesterday: (amount: string) => `${amount} more than yesterday`,
  lessThanYesterday: (amount: string) => `${amount} less than yesterday`,
  heldFrom: (time: string) => `Held from ${time}`,
  groupHeldFrom: (group: string, time: string) => `${group} group held from ${time}`,
  idleConnected: `Connected. No runs on this day.`,
  idleDisconnected: `Not connected. No runs on this day.`,
  providerSummary: (runs: number, closed: number) =>
    `${count(runs)} ${runs === 1 ? `run` : `runs`} · ${count(closed)} ${
      closed === 1 ? `issue` : `issues`
    } closed`,
  projectsTitle: `Projects`,
  projectCounts: (project: string, closed: number, remaining: number | null) =>
    remaining === null
      ? `${project}: ${count(closed)} closed, open count unknown`
      : `${project}: ${count(closed)} closed, ${count(remaining)} still open`,
  showMoreProjects: (n: number) => `Show ${count(n)} more ${n === 1 ? `project` : `projects`}`,
  runsTitle: `Finished runs`,
  showAllRuns: (n: number) => `Show all ${count(n)} runs`,
  showMoreRunProjects: (n: number) =>
    `Show runs of ${count(n)} more ${n === 1 ? `project` : `projects`}`,
  estimateSuffix: ` (est.)`,
  runFallback: (issue: string | null, id: string) => issue ?? `Run ${id.slice(0, 8)}`,
  meterOver: (over: string) =>
    `${over} over the daily limit. Runs already going when it was reached finished.`,
  meterValueOver: (used: string, limit: string) => `${used} of ${limit} daily limit`,
} as const

export interface DayScreenProps {
  /** Active group scope control, matching Spend. */
  scope?: DashboardScope
  /** Calendar date requested (`YYYY-MM-DD`). */
  date: string
  /** Loaded Day page; `null` while loading, failed, or invalid date. */
  day: DailyDigestPage | null
  /** When a device copy was taken (ISO), or `null` for live data. */
  readAt?: string | null
  /** Why the last read failed, or `null`. */
  error: string | null
  /** True when `date` is not a valid `YYYY-MM-DD` calendar date. */
  invalidDate?: boolean
  /** Re-reads the day. */
  onRetry: () => void
  /** Address of another day's page. */
  dayHref: (date: string) => string
  /** Address of one run's page. */
  runHref: (id: string) => string
  navigate?: Navigate
  /** Whether single-key shortcuts (`[`, `]`) are on. */
  singleKeys?: boolean
}

function deltaLine(current: number, previous: number | null): string | null {
  if (previous === null) return null
  const diff = current - previous
  if (diff === 0) return DAY_TEXT.sameAsYesterday
  const formatted = isolate(usdMicros(Math.abs(diff)))
  return diff > 0 ? DAY_TEXT.moreThanYesterday(formatted) : DAY_TEXT.lessThanYesterday(formatted)
}

function SpendWidget({ day }: { day: DailyDigestPage }): JSX.Element {
  const format = useFormat()
  const { spend, groups, providers } = day
  const usedUsd = spend.spendMicros / MICROS_PER_USD
  const limitUsd = spend.limitUsd
  const delta = deltaLine(spend.spendMicros, spend.previousDaySpendMicros)
  const billedCash = spend.billedCashMicros === null
    ? DAY_TEXT.unknown
    : isolate(usdMicros(spend.billedCashMicros))
  const groupHolds = groups.filter((group) => group.heldAt !== null)
  const sharedCaps = [...new Set(providers.flatMap((provider) => provider.sharedCapAccounts))]

  return (
    <div dir="ltr">
      <WidgetCard
        title={DAY_TEXT.spendTitle}
        size="stat"
        status="ready"
        loadingLabel={DAY_TEXT.loading}
        dataE2E="day-spend"
      >
        <div class="flex flex-col gap-3">
          {limitUsd > 0
            ? (
              <UsageMeter
                used={usedUsd}
                limit={limitUsd}
                format={(value) => isolate(usd(value))}
                label={DAY_TEXT.dailyLimit}
                labels={{
                  valueOver: DAY_TEXT.meterValueOver,
                  over: DAY_TEXT.meterOver,
                }}
              />
            )
            : (
              <div class="flex flex-wrap items-baseline justify-between gap-2">
                <span class="text-2xl font-semibold tabular-nums">
                  {isolate(usdMicros(spend.spendMicros))}
                </span>
                <span class="text-sm text-muted">{DAY_TEXT.noLimitSet}</span>
              </div>
            )}
          <div class="flex flex-col gap-1 text-sm text-muted">
            <p class="tabular-nums">
              {DAY_TEXT.apiValueLabel(isolate(usdMicros(spend.spendMicros)))}
            </p>
            <p class="tabular-nums" data-e2e="day-billed-cash">
              {DAY_TEXT.billedCashLabel(billedCash)}
            </p>
            {spend.pendingEstimateCount > 0
              ? (
                <p class="tabular-nums" data-e2e="day-pending-estimates">
                  {DAY_TEXT.pendingEstimates(
                    spend.pendingEstimateCount,
                    isolate(usdMicros(spend.pendingEstimateMicros)),
                  )}
                </p>
              )
              : null}
            {delta ? <p data-e2e="day-spend-delta">{delta}</p> : null}
            {groupHolds.length > 0
              ? groupHolds.map((group) => (
                <p key={group.id} data-e2e="day-held">
                  {DAY_TEXT.groupHeldFrom(isolate(group.name), isolate(format.time(group.heldAt!)))}
                </p>
              ))
              : spend.heldAt
              ? <p data-e2e="day-held">{DAY_TEXT.heldFrom(isolate(format.time(spend.heldAt)))}</p>
              : null}
            {sharedCaps.length > 0
              ? <p data-e2e="day-shared-caps">{DAY_TEXT.sharedCaps(sharedCaps)}</p>
              : null}
          </div>
        </div>
      </WidgetCard>
    </div>
  )
}

function ProviderCard({ provider }: { provider: DailyDigestProvider }): JSX.Element {
  const name = AGENT_NAMES[provider.provider] ?? provider.provider
  const idle = provider.runCount === 0 && provider.spendMicros === 0
  const lines: string[] = []
  if (idle) {
    lines.push(provider.connected ? DAY_TEXT.idleConnected : DAY_TEXT.idleDisconnected)
  } else {
    lines.push(DAY_TEXT.providerSummary(provider.runCount, provider.closedIssueCount))
  }
  const billedCash = provider.billedCashMicros === null
    ? DAY_TEXT.unknown
    : isolate(usdMicros(provider.billedCashMicros))
  lines.push(DAY_TEXT.billedCashLabel(billedCash))
  if (provider.pendingEstimateCount > 0) {
    lines.push(
      DAY_TEXT.pendingEstimates(
        provider.pendingEstimateCount,
        isolate(usdMicros(provider.pendingEstimateMicros)),
      ),
    )
  }
  if (provider.sharedCapAccounts.length > 0) {
    lines.push(DAY_TEXT.sharedCaps(provider.sharedCapAccounts))
  }

  return (
    <div dir="ltr">
      <WidgetCard
        title={name}
        size="stat"
        status="ready"
        loadingLabel={DAY_TEXT.loading}
        dataE2E={`day-provider-${provider.provider}`}
      >
        <WidgetStat value={isolate(usdMicros(provider.spendMicros))} lines={lines} />
      </WidgetCard>
    </div>
  )
}

function ProjectsCard({ projects }: { projects: readonly DailyDigestProject[] }): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const focusMore = useRef(false)
  const visible = expanded ? projects : projects.slice(0, DEFAULT_PROJECTS)
  const remaining = projects.length - visible.length

  useEffect(() => {
    if (!expanded || !focusMore.current) return
    focusMore.current = false
    listRef.current?.querySelectorAll<HTMLElement>(`[data-e2e="day-project-row"]`)[DEFAULT_PROJECTS]
      ?.focus()
  }, [expanded])

  return (
    <div dir="ltr">
      <WidgetCard
        title={DAY_TEXT.projectsTitle}
        size="stat"
        status="ready"
        loadingLabel={DAY_TEXT.loading}
        dataE2E="day-projects"
      >
        <div ref={listRef} class="flex flex-col gap-4">
          {visible.map((project) => {
            const label = DAY_TEXT.projectCounts(
              isolate(project.project),
              project.closedCount,
              project.remainingCount,
            )
            return (
              <div
                key={project.project}
                tabIndex={-1}
                class="flex flex-col gap-1"
                data-e2e="day-project-row"
              >
                <p class="text-sm wrap-anywhere">{label}</p>
                {project.remainingCount !== null
                  ? (
                    <Progress
                      ariaLabel={label}
                      value={project.closedCount}
                      max={Math.max(project.closedCount + project.remainingCount, 1)}
                      tone="success"
                      showValue={false}
                    />
                  )
                  : null}
              </div>
            )
          })}
          {remaining > 0
            ? (
              <div>
                <Button
                  variant="secondary"
                  type="button"
                  class={TOUCH_HEIGHT}
                  onClick={() => {
                    focusMore.current = true
                    setExpanded(true)
                  }}
                  data-e2e="day-projects-more"
                >
                  {DAY_TEXT.showMoreProjects(remaining)}
                </Button>
              </div>
            )
            : null}
        </div>
      </WidgetCard>
    </div>
  )
}

function RunRow(
  { run, runHref, navigate }: {
    run: DailyDigestRun
    runHref: (id: string) => string
    navigate?: Navigate
  },
): JSX.Element {
  const t = useAppText()
  const label = runStatus(run.status, t)
  const title = run.title ?? DAY_TEXT.runFallback(run.issue, run.id)
  const cost = run.costMicros === null
    ? DAY_TEXT.unknown
    : `${isolate(centsMicros(run.costMicros))}${run.costIsEstimate ? DAY_TEXT.estimateSuffix : ``}`
  const length = run.durationSec === null
    ? DAY_TEXT.unknown
    : isolate(duration(run.durationSec, t.language))

  return (
    <li
      class="grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-2 sm:grid-cols-[minmax(6rem,auto)_minmax(0,1fr)_auto]"
      data-e2e="day-run-row"
    >
      <EngineStatus label={label} />
      <Link
        href={runHref(run.id)}
        navigate={navigate}
        class={`${INLINE_ROW_LINK} inline-flex min-h-11 min-w-0 items-center sm:min-h-9`}
        data-e2e="day-run-link"
      >
        <span class="min-w-0 wrap-anywhere" dir="auto">{title}</span>
      </Link>
      <span class="col-start-2 text-sm text-muted tabular-nums sm:col-start-auto sm:text-end">
        {cost} · {length}
      </span>
    </li>
  )
}

function FinishedRunsCard(
  { projects, runHref, navigate }: {
    projects: readonly DailyDigestProject[]
    runHref: (id: string) => string
    navigate?: Navigate
  },
): JSX.Element {
  const [expandedProjects, setExpandedProjects] = useState(false)
  const [expandedRuns, setExpandedRuns] = useState<ReadonlySet<string>>(() => new Set())
  const listRef = useRef<HTMLDivElement>(null)
  const focusRunsProject = useRef<string | null>(null)
  const focusMoreProjects = useRef(false)
  const withRuns = projects.filter((project) => project.runs.length > 0)
  const visible = expandedProjects ? withRuns : withRuns.slice(0, DEFAULT_PROJECTS)
  const hiddenProjects = withRuns.length - visible.length

  const expandProjectRuns = (project: string) => {
    focusRunsProject.current = project
    setExpandedRuns((prev) => {
      const next = new Set(prev)
      next.add(project)
      return next
    })
  }

  useEffect(() => {
    const project = focusRunsProject.current
    if (!project || !expandedRuns.has(project)) return
    focusRunsProject.current = null
    const group = [
      ...listRef.current?.querySelectorAll<HTMLElement>(`[data-e2e="day-runs-group"]`) ?? [],
    ]
      .find((el) => el.dataset.project === project)
    group?.querySelectorAll<HTMLElement>(`[data-e2e="day-run-link"]`)[DEFAULT_RUNS_PER_PROJECT]
      ?.focus()
  }, [expandedRuns])

  useEffect(() => {
    if (!expandedProjects || !focusMoreProjects.current) return
    focusMoreProjects.current = false
    listRef.current?.querySelectorAll<HTMLElement>(`[data-e2e="day-runs-group"]`)[DEFAULT_PROJECTS]
      ?.querySelector<HTMLElement>(`[data-e2e="day-run-link"]`)
      ?.focus()
  }, [expandedProjects])

  return (
    <div dir="ltr">
      <WidgetCard
        title={DAY_TEXT.runsTitle}
        size="stat"
        status="ready"
        loadingLabel={DAY_TEXT.loading}
        dataE2E="day-runs"
      >
        <div ref={listRef} class="divide-y divide-subtle">
          {visible.map((project) => {
            const allShown = expandedRuns.has(project.project)
            const shown = allShown ? project.runs : project.runs.slice(0, DEFAULT_RUNS_PER_PROJECT)
            return (
              <div
                key={project.project}
                class="py-3 first:pt-0 last:pb-0"
                data-e2e="day-runs-group"
                data-project={project.project}
              >
                <h3 class="mb-1 font-medium wrap-anywhere">
                  <bdi>{project.project}</bdi>
                </h3>
                <ul class="divide-y divide-subtle">
                  {shown.map((run) => (
                    <RunRow key={run.id} run={run} runHref={runHref} navigate={navigate} />
                  ))}
                </ul>
                {!allShown && project.runs.length > DEFAULT_RUNS_PER_PROJECT
                  ? (
                    <div class="pt-2">
                      <Button
                        variant="secondary"
                        type="button"
                        class={TOUCH_HEIGHT}
                        onClick={() => expandProjectRuns(project.project)}
                        data-e2e="day-runs-more"
                      >
                        {DAY_TEXT.showAllRuns(project.runs.length)}
                      </Button>
                    </div>
                  )
                  : null}
              </div>
            )
          })}
          {hiddenProjects > 0
            ? (
              <div class="pt-3">
                <Button
                  variant="secondary"
                  type="button"
                  class={TOUCH_HEIGHT}
                  onClick={() => {
                    focusMoreProjects.current = true
                    setExpandedProjects(true)
                  }}
                  data-e2e="day-runs-more-projects"
                >
                  {DAY_TEXT.showMoreRunProjects(hiddenProjects)}
                </Button>
              </div>
            )
            : null}
        </div>
      </WidgetCard>
    </div>
  )
}

/** One calendar day's structured digest page; see the module's comment. */
export function DayScreen(props: DayScreenProps): JSX.Element {
  const {
    scope,
    date,
    day,
    readAt,
    error,
    invalidDate = false,
    onRetry,
    dayHref,
    runHref,
    navigate,
    singleKeys = true,
  } = props
  const utc = useFormat().utc()
  const root = useRef<HTMLDivElement>(null)
  const formatDay = (isoDate: string) =>
    isIsoCalendarDate(isoDate) ? utc.date(`${isoDate}T00:00:00Z`, `long`) : isoDate

  useTitleFocus(root, invalidDate ? `invalid:${date}` : day ? day.date : null)
  useHotkeys([
    { keys: `[`, handler: () => day?.previousDate && navigate?.(dayHref(day.previousDate)) },
    { keys: `]`, handler: () => day?.nextDate && navigate?.(dayHref(day.nextDate)) },
  ], { enabled: singleKeys })

  const onStepClick = (event: MouseEvent) => {
    if (
      !navigate || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey ||
      event.altKey
    ) {
      return
    }
    const anchor = (event.target as Element | null)?.closest(`a[href]`)
    const href = anchor?.getAttribute(`href`)
    if (!href) return
    event.preventDefault()
    navigate(href)
  }

  const title = invalidDate ? DAY_TEXT.invalidTitle : formatDay(date)
  const hasPrevNext = Boolean(day && (day.previousDate || day.nextDate))

  let body: JSX.Element
  if (invalidDate) {
    body = (
      <p dir="ltr" class="wrap-anywhere text-muted" data-e2e="day-invalid">
        {DAY_TEXT.invalidBody(date)}
      </p>
    )
  } else if (day === null) {
    body = error !== null
      ? (
        <div dir="ltr">
          <HistoryError dataE2E="day-error" message={DAY_TEXT.error} onRetry={onRetry} />
        </div>
      )
      : (
        <div dir="ltr">
          <HistoryLoading dataE2E="day-loading" label={DAY_TEXT.loading} rows={4} />
        </div>
      )
  } else if (day.empty) {
    body = (
      <Stack gap="lg">
        {error !== null
          ? (
            <div dir="ltr">
              <HistoryError dataE2E="day-error" message={DAY_TEXT.error} onRetry={onRetry} />
            </div>
          )
          : null}
        <div dir="ltr" data-e2e="day-empty">
          <Card>
            <EmptyState
              inset
              headingLevel={2}
              title={DAY_TEXT.emptyTitle(formatDay(day.date))}
              description={DAY_TEXT.emptyBody}
            />
          </Card>
        </div>
      </Stack>
    )
  } else {
    const hasRuns = day.projects.some((project) => project.runs.length > 0)
    body = (
      <Stack gap="lg">
        {error !== null
          ? (
            <div dir="ltr">
              <HistoryError dataE2E="day-error" message={DAY_TEXT.error} onRetry={onRetry} />
            </div>
          )
          : null}
        <div
          class={day.providers.length > 0
            ? `grid grid-cols-1 gap-4 lg:grid-cols-2`
            : `grid grid-cols-1 gap-4`}
          data-e2e="day-top-row"
        >
          <SpendWidget day={day} />
          {day.providers.length > 0
            ? (
              <div
                class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-1"
                data-e2e="day-providers"
              >
                {day.providers.map((provider) => (
                  <ProviderCard key={provider.provider} provider={provider} />
                ))}
              </div>
            )
            : null}
        </div>
        {day.projects.length > 0 ? <ProjectsCard projects={day.projects} /> : null}
        {hasRuns
          ? <FinishedRunsCard projects={day.projects} runHref={runHref} navigate={navigate} />
          : null}
      </Stack>
    )
  }

  return (
    <div ref={root}>
      <Stack gap="lg">
        <PageHeader
          title={title}
          titleDataE2E="day-title"
          navigate={navigate}
        />
        {scope ? <DashboardGroups {...scope} /> : null}
        {day && readAt
          ? <OfflineCopy page={OfflinePage.Page} at={readAt} dataE2E="day-copy" />
          : null}
        {hasPrevNext
          ? (
            <div onClick={onStepClick}>
              <PrevNext
                previous={day?.previousDate
                  ? { href: dayHref(day.previousDate), title: formatDay(day.previousDate) }
                  : undefined}
                next={day?.nextDate
                  ? { href: dayHref(day.nextDate), title: formatDay(day.nextDate) }
                  : undefined}
              />
            </div>
          )
          : null}
        {body}
      </Stack>
    </div>
  )
}
