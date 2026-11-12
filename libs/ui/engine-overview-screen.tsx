import type { JSX } from "preact"
import { Kpi, KpiGrid } from "@spy4x/preact-charts/kpi"
import { LineChart } from "@spy4x/preact-charts/line-chart"
import { Button } from "@spy4x/preact-ui/button"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { useFormat, When } from "@spy4x/preact-ui/format"
import { Stack } from "@spy4x/preact-ui/layout"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { Progress } from "@spy4x/preact-ui/progress"
import { WidgetCard } from "@spy4x/preact-ui/widget-card"
import { type BannerItem, type EngineOverview, needsYou } from "@domain/engine"
import { EngineQueueTable, EngineRunsTable, EngineWaitingCard } from "./engine-overview-cards.tsx"
import { KIND_NAMES, queueCounts, runNameAt, TEXT, usd } from "./engine-overview-text.ts"

export interface EngineOverviewScreenProps {
  /** The overview, or `null` while it loads or when it could not be read. */
  overview: EngineOverview | null
  /** Why the overview could not be read, or `null`. */
  error: string | null
  /** Reads the overview again. */
  onRetry: () => void
  /** The page's title; the admin app names it apart from its own home. */
  title?: string
}

/**
 * The overview of all of the old engine's projects: what needs the owner, today's spend against
 * the budget, the key figures, the lead runs, spend per day, the queue and what waits on the
 * owner. Read-only: answering an ask happens in the old engine until the handover.
 */
export function EngineOverviewScreen(
  { overview, error, onRetry, title = TEXT.title }: EngineOverviewScreenProps,
): JSX.Element {
  return (
    <Stack gap="lg">
      <PageHeader
        title={title}
        subtitle={TEXT.subtitle}
        titleDataE2E="engine-overview-title"
      />
      {overview === null
        ? error
          ? (
            <div class="flex flex-col items-start gap-3">
              <ErrorState message={`${TEXT.error} ${error}`} dataE2E="engine-overview-error" />
              <Button variant="secondary" onClick={onRetry}>{TEXT.retry}</Button>
            </div>
          )
          : (
            <div role="status" aria-label={TEXT.loading} data-e2e="engine-overview-loading">
              <LoadingSkeleton rows={8} />
            </div>
          )
        : <OverviewBody overview={overview} />}
    </Stack>
  )
}

function OverviewBody({ overview }: { overview: EngineOverview }): JSX.Element {
  const now = Date.parse(overview.now)
  return (
    <>
      {overview.empty
        ? <Notice tone="info" title={TEXT.noRunsTitle}>{TEXT.noRunsBody}</Notice>
        : <NeedsYou overview={overview} />}
      <EngineWaitingCard waiting={overview.waiting} now={now} />
      <WidgetCard
        title={TEXT.todayTitle}
        status="ready"
        size="stat"
        loadingLabel={TEXT.loading}
        dataE2E="engine-today"
      >
        <Progress
          id="engine-today-spent"
          label={TEXT.spent}
          value={overview.todayUsd}
          max={overview.banner.budgetUsd}
          showValue={false}
          tone={spendTone(overview.todayUsd, overview.banner.budgetUsd)}
        />
        <p class="mt-2 text-sm tabular-nums" data-e2e="engine-today-usd">
          {TEXT.spentOf(usd(overview.todayUsd), usd(overview.banner.budgetUsd))}
        </p>
      </WidgetCard>
      <Kpis overview={overview} />
      <WidgetCard
        title={TEXT.runsTitle}
        caption={TEXT.runsCaption}
        status={overview.runs.length === 0 ? `empty` : `ready`}
        size="full"
        loadingLabel={TEXT.loading}
        emptyLabel={TEXT.noRunsTitle}
        dataE2E="engine-runs"
      >
        <EngineRunsTable runs={overview.runs} now={now} />
      </WidgetCard>
      <DailyCard overview={overview} />
      <WidgetCard
        title={TEXT.queueTitle}
        caption={queueCounts(overview.queue.counts) || undefined}
        status={Object.keys(overview.queue.counts).length === 0 ? `empty` : `ready`}
        size="full"
        loadingLabel={TEXT.loading}
        emptyLabel={TEXT.noneOpen}
        dataE2E="engine-queue"
      >
        <EngineQueueTable items={overview.queue.open} />
      </WidgetCard>
    </>
  )
}

/** The meter's colour: warning from 75% of the budget, danger once it is spent. */
export function spendTone(used: number, budget: number): `primary` | `warning` | `danger` {
  if (used >= budget) return `danger`
  return used >= budget * 0.75 ? `warning` : `primary`
}

function NeedsYou({ overview }: { overview: EngineOverview }): JSX.Element {
  const banner = needsYou(overview.banner)
  if (!banner) {
    return <p class="text-sm text-muted" data-e2e="engine-needs-you">{TEXT.nothingNeedsYou}</p>
  }
  return (
    <Notice tone={banner.tone} title={TEXT.needsYou} data-e2e="engine-needs-you">
      <ul class="flex list-disc flex-col gap-1 ps-4">
        {banner.items.map((item, i) => (
          <li key={i}>
            <BannerLine item={item} now={Date.parse(overview.now)} />
          </li>
        ))}
      </ul>
    </Notice>
  )
}

function BannerLine({ item, now }: { item: BannerItem; now: number }): JSX.Element {
  const format = useFormat()
  switch (item.kind) {
    case `paused`:
      return (
        <>
          <strong>{TEXT.pausedLead}</strong> {item.reason}. {TEXT.pausedTail}{" "}
          <code>{TEXT.unpause}</code>.
        </>
      )
    case `over-budget`:
      return (
        <>
          <strong>{TEXT.budgetSpent}</strong>{" "}
          {TEXT.spentOf(usd(item.todayUsd), usd(item.budgetUsd))}. {TEXT.budgetTail}
        </>
      )
    case `run`: {
      const when = `${format.dayMonth(item.run.startedAt)} ${format.time(item.run.startedAt)}`
      return (
        <>
          {runNameAt(item.run, when)} {item.failed ? TEXT.failed : null}
          {item.failed && item.expensive ? TEXT.and : null}
          {item.expensive ? TEXT.cost(usd(item.run.costUsd)) : null}.
        </>
      )
    }
    case `stalls`:
      return <>{TEXT.stalls(item.count)}</>
    case `stale-import`:
      return item.lastImport
        ? (
          <>
            {TEXT.nothingImportedSince} <When at={item.lastImport} now={now} />.
          </>
        )
        : <>{TEXT.noSessions}</>
  }
}

/** Merged issues per $100 spent, with its line under it. */
export function perHundred(merged: number, cost: number): { value: string; sub: string } {
  return merged === 0 || cost === 0 ? { value: `–`, sub: TEXT.noMerged } : {
    value: ((merged / cost) * 100).toFixed(1),
    sub: TEXT.mergedFor(merged, usd(cost)),
  }
}

function Kpis({ overview }: { overview: EngineOverview }): JSX.Element {
  const k = overview.kpis
  const week = perHundred(k.merged7, k.cost7)
  const month = perHundred(k.merged30, k.cost30)
  return (
    <section aria-label={TEXT.keyFigures} data-e2e="engine-kpis">
      <KpiGrid minWidth="9rem">
        <Kpi tone="neutral" label={TEXT.merged7} value={week.value} sub={week.sub} />
        <Kpi tone="neutral" label={TEXT.merged30} value={month.value} sub={month.sub} />
        <Kpi
          tone="neutral"
          label={TEXT.runsToday}
          value={k.runsToday}
          sub={k.runningNow > 0 ? TEXT.runningNow(k.runningNow) : TEXT.noneRunning}
        />
        <Kpi tone="neutral" label={TEXT.failed7} value={k.failed7} sub={TEXT.failedHint} />
      </KpiGrid>
    </section>
  )
}

function DailyCard({ overview }: { overview: EngineOverview }): JSX.Element {
  // The days are the engine's calendar days, so each label is that day as it is written.
  const day = useFormat().utc()
  const { days, kinds } = overview.daily
  const budget = overview.banner.budgetUsd
  return (
    <WidgetCard
      title={TEXT.dailyTitle}
      status={Object.keys(kinds).length === 0 ? `empty` : `ready`}
      size="full"
      loadingLabel={TEXT.loading}
      emptyLabel={TEXT.noSessions}
      dataE2E="engine-daily"
    >
      <LineChart
        series={Object.entries(kinds).map(([kind, values]) => ({
          name: Object.hasOwn(KIND_NAMES, kind) ? KIND_NAMES[kind] : kind,
          points: days.map((x, i) => ({ x, y: values[i] ?? 0 })),
        }))}
        xFormat={(x) => day.dayMonth(typeof x === `string` ? `${x}T12:00:00Z` : x)}
        yFormat={usd}
        yDomain={[0, Math.max(budget * 1.2, ...Object.values(kinds).flat())]}
        referenceValue={budget}
        referenceLabel={TEXT.budgetLine(usd(budget))}
        ariaLabel={TEXT.dailyLabel}
        height={220}
      />
    </WidgetCard>
  )
}
