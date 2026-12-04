import type { JSX } from "preact"
import { Kpi, KpiGrid } from "@spy4x/preact-charts/kpi"
import { LineChart } from "@spy4x/preact-charts/line-chart"
import { Button } from "@spy4x/preact-ui/button"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { useFormat, When } from "@spy4x/preact-ui/format"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { Progress } from "@spy4x/preact-ui/progress"
import { WidgetCard } from "@spy4x/preact-ui/widget-card"
import {
  type BannerItem,
  type EngineOverview,
  heldGroups,
  MICROS_PER_USD,
  needsYou,
  projectLabel,
  usdToMicros,
} from "@domain/engine"
import { EngineAcrossCards } from "./engine-overview-across.tsx"
import { spendTone } from "./engine-parts.tsx"
import {
  EngineQueueTable,
  EngineRunsTable,
  EngineWaitingCard,
  ProjectName,
  type ProjectPages,
  type RunLinks,
} from "./engine-overview-cards.tsx"
import { KIND_NAMES, queueCounts, runNameAt, TEXT, usd, usdMicros } from "./engine-overview-text.ts"
import { useAppText } from "./i18n.ts"
import { type Navigate, RINGMASTER_PATHS } from "./progressive.tsx"

/** The house focus ring for a link in running text. */
const LINK =
  `rounded-xs underline underline-offset-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-focus`

/** A link on its own line, not in running text: the house touch target (ui-layout rule 8). */
const TAP = `inline-flex min-h-11 items-center sm:min-h-9`

export interface EngineOverviewScreenProps {
  /** The overview, or `null` while it loads or when it could not be read. */
  overview: EngineOverview | null
  /** Why the overview could not be read, or `null`. */
  error: string | null
  /** Reads the overview again. */
  onRetry: () => void
  /** The overview's title; the admin app names it apart from its own home. */
  title?: string
  /** Where each lead run's row leads. */
  links: RunLinks
  /** The project whose page this is, or `null` for the overview of all projects. */
  project?: string | null
  /** No project of that name has a page. */
  notFound?: boolean
  /**
   * Follows a link to a project's page or back to the overview without a page load. Left out,
   * project names are not links, as in the admin app, which has no project pages.
   */
  navigate?: Navigate
  /**
   * The page header's primary action. On a project's page this is where its lead limit stepper
   * goes, the control that lets the lead start runs in a project added at lead limit 0
   * (docs/engine-projects.md). Left out, the header has none.
   */
  action?: JSX.Element
}

/**
 * The overview of all of the old engine's projects, or one project's page: what needs the owner,
 * today's spend against the group limits' sum (the overview only), the key figures, the lead runs, spend per
 * day, the queue and what waits on the owner; the overview adds spend by project, time lost, the
 * slowest steps and the runs' outcomes. On the overview each project name with a page links to it. Read-only: answering an ask happens in the old engine until the handover.
 */
export function EngineOverviewScreen(
  {
    overview,
    error,
    onRetry,
    title = TEXT.title,
    links,
    project = null,
    notFound = false,
    navigate,
    action,
  }: EngineOverviewScreenProps,
): JSX.Element {
  const back = project === null ? undefined : { href: RINGMASTER_PATHS.now, label: TEXT.title }
  if (project !== null && notFound) {
    return (
      <Stack gap="lg">
        <PageHeader
          title={TEXT.notFoundTitle}
          back={back}
          navigate={navigate}
          titleDataE2E="engine-overview-title"
        />
        <div class="flex max-w-prose flex-col gap-4" data-e2e="engine-project-missing">
          <p class="wrap-anywhere">{TEXT.notFoundBody(project)}</p>
          <Link class={`${LINK} ${TAP} self-start`} href={RINGMASTER_PATHS.now} navigate={navigate}>
            {TEXT.allProjects}
          </Link>
        </div>
      </Stack>
    )
  }
  return (
    <Stack gap="lg">
      <PageHeader
        title={project === null ? title : projectLabel(project)}
        subtitle={project === null ? TEXT.subtitle : TEXT.projectSubtitle(projectLabel(project))}
        back={back}
        navigate={navigate}
        action={action}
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
        : <OverviewBody overview={overview} links={links} navigate={navigate} />}
    </Stack>
  )
}

function OverviewBody(
  { overview, links, navigate }: {
    overview: EngineOverview
    links: RunLinks
    navigate?: Navigate
  },
): JSX.Element {
  const now = Date.parse(overview.now)
  const { project } = overview
  const pages: ProjectPages | undefined = navigate
    ? { pages: overview.projects, navigate }
    : undefined
  return (
    <>
      {project === null && pages && overview.projects.length > 0
        ? <ProjectLinks pages={pages} />
        : null}
      {overview.empty
        ? <Notice tone="info" title={TEXT.noRunsTitle}>{TEXT.noRunsBody}</Notice>
        : <NeedsYou overview={overview} />}
      <EngineWaitingCard waiting={overview.waiting} now={now} project={project} pages={pages} />
      {project === null ? <TodayCard overview={overview} /> : null}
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
        <EngineRunsTable
          runs={overview.runs}
          now={now}
          links={links}
          pages={project === null ? pages : null}
        />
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
      {overview.acrossProjects
        ? <EngineAcrossCards across={overview.acrossProjects} pages={pages} />
        : null}
    </>
  )
}

/** Every project with a page, each linked to it. */
function ProjectLinks({ pages }: { pages: ProjectPages }): JSX.Element {
  return (
    <nav
      aria-labelledby="engine-projects-label"
      class="flex flex-wrap items-baseline gap-x-4 gap-y-2 text-sm"
      data-e2e="engine-projects"
    >
      <span id="engine-projects-label" class="font-medium text-muted">{TEXT.projects}</span>
      <ul class="flex flex-wrap gap-x-4 gap-y-2">
        {pages.pages.map((name) => (
          <li key={name} class="wrap-anywhere">
            <ProjectName name={name} pages={pages} class={`${LINK} ${TAP}`} />
          </li>
        ))}
      </ul>
    </nav>
  )
}

/**
 * Today's spend against the sum of the groups' daily limits; each group stops at its own. With no
 * group limit the sum is 0, so it shows only the amount: "of $0" and a bar would read as a blown
 * budget.
 */
function TodayCard({ overview }: { overview: EngineOverview }): JSX.Element {
  const spent = usdMicros(overview.todayMicros)
  const limitsUsd = overview.banner.limitsUsd
  return (
    <WidgetCard
      title={TEXT.todayTitle}
      status="ready"
      size="stat"
      loadingLabel={TEXT.loading}
      dataE2E="engine-today"
    >
      {limitsUsd <= 0 ? <p class="text-sm tabular-nums" data-e2e="engine-today-usd">{spent}</p> : (
        <>
          <Progress
            id="engine-today-spent"
            label={TEXT.spent}
            value={overview.todayMicros}
            max={usdToMicros(limitsUsd)}
            showValue={false}
            tone={spendTone(heldGroups(overview.banner).length)}
          />
          <p class="mt-2 text-sm tabular-nums" data-e2e="engine-today-usd">
            {TEXT.spentOf(spent, usd(limitsUsd))}
          </p>
        </>
      )}
    </WidgetCard>
  )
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
  const t = useAppText()
  switch (item.kind) {
    case `paused`:
      return (
        <>
          <strong>{TEXT.pausedLead}</strong> {item.reason}. {TEXT.pausedTail}
        </>
      )
    case `run`: {
      const when = `${format.dayMonth(item.run.startedAt)} ${format.time(item.run.startedAt)}`
      return (
        <>
          {runNameAt(item.run, when, t)} {item.failed ? TEXT.failed : null}
          {item.failed && item.expensive ? TEXT.and : null}
          {item.expensive ? TEXT.cost(usdMicros(item.run.costMicros)) : null}.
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

/** Merged issues per $100 spent, with its line under it; `costMicros` is in millionths of a dollar. */
export function perHundred(
  merged: number,
  costMicros: number,
  money: (micros: number) => string = usdMicros,
): { value: string; sub: string } {
  return merged === 0 || costMicros === 0 ? { value: `–`, sub: TEXT.noMerged } : {
    value: ((merged / (costMicros / MICROS_PER_USD)) * 100).toFixed(1),
    sub: TEXT.mergedFor(merged, money(costMicros)),
  }
}

function Kpis({ overview }: { overview: EngineOverview }): JSX.Element {
  const k = overview.kpis
  const week = perHundred(k.merged7, k.cost7Micros)
  const month = perHundred(k.merged30, k.cost30Micros)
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
  const limits = overview.banner.limitsUsd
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
          points: days.map((x, i) => ({ x, y: (values[i] ?? 0) / MICROS_PER_USD })),
        }))}
        xFormat={(x) => day.dayMonth(typeof x === `string` ? `${x}T12:00:00Z` : x)}
        yFormat={usd}
        yDomain={[
          0,
          Math.max(
            limits * 1.2,
            ...Object.values(kinds).flat().map((micros) => micros / MICROS_PER_USD),
          ),
        ]}
        // With no group limit the sum is 0: a "Group limits $0" line would read as a blown budget.
        referenceValue={limits > 0 ? limits : undefined}
        referenceLabel={limits > 0 ? TEXT.limitsLine(usd(limits)) : undefined}
        ariaLabel={overview.project === null
          ? TEXT.dailyLabel
          : TEXT.dailyLabelOf(projectLabel(overview.project))}
        height={220}
      />
    </WidgetCard>
  )
}
