import type { JSX } from "preact"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { Kpi, KpiGrid } from "@spy4x/preact-charts/kpi"
import { LineChart } from "@spy4x/preact-charts/line-chart"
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
import { ReadFailure, spendTone } from "./engine-parts.tsx"
import {
  EngineQueueTable,
  EngineRunsTable,
  EngineWaitingCard,
  ProjectName,
  type ProjectPages,
  type RunLinks,
} from "./engine-overview-cards.tsx"
import { kindName, queueCounts, runNameAt, usd, usdMicros } from "./engine-overview-text.ts"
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
    title,
    links,
    project = null,
    notFound = false,
    navigate,
    action,
  }: EngineOverviewScreenProps,
): JSX.Element {
  const t = useAppText()
  const back = project === null
    ? undefined
    : { href: RINGMASTER_PATHS.now, label: t.t(`Now.title`) }
  if (project !== null && notFound) {
    return (
      <Stack gap="lg">
        <PageHeader
          title={t.t(`EngineOverview.notFoundTitle`)}
          back={back}
          navigate={navigate}
          titleDataE2E="engine-overview-title"
        />
        <div class="flex max-w-prose flex-col gap-4" data-e2e="engine-project-missing">
          <p class="wrap-anywhere">{t.t(`EngineOverview.notFoundBody`, { name: project })}</p>
          <Link class={`${LINK} ${TAP} self-start`} href={RINGMASTER_PATHS.now} navigate={navigate}>
            {t.t(`EngineOverview.allProjects`)}
          </Link>
        </div>
      </Stack>
    )
  }
  return (
    <Stack gap="lg">
      <PageHeader
        title={project === null ? title ?? t.t(`Now.title`) : projectLabel(project)}
        subtitle={project === null
          ? t.t(`Now.subtitle`)
          : t.t(`EngineOverview.projectSubtitle`, { project: projectLabel(project) })}
        back={back}
        navigate={navigate}
        action={action}
        titleDataE2E="engine-overview-title"
      />
      {overview === null
        ? error
          ? (
            <ReadFailure
              message={`${t.t(`Now.errorPage`)} ${error}`}
              onRetry={onRetry}
              retryLabel={t.t(`Now.retry`)}
              boxDataE2E="engine-overview-error"
            />
          )
          : (
            <div role="status" aria-label={t.t(`Now.loading`)} data-e2e="engine-overview-loading">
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
  const t = useAppText()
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
        ? (
          <Notice tone="info" title={t.t(`EngineOverview.noRunsTitle`)}>
            {t.t(`EngineOverview.noRunsBody`)}
          </Notice>
        )
        : <NeedsYou overview={overview} />}
      <EngineWaitingCard waiting={overview.waiting} now={now} project={project} pages={pages} />
      {project === null ? <TodayCard overview={overview} /> : null}
      <Kpis overview={overview} />
      <WidgetCard
        title={t.t(`EngineOverview.runsTitle`)}
        caption={t.t(`EngineOverview.runsCaption`)}
        status={overview.runs.length === 0 ? `empty` : `ready`}
        size="full"
        loadingLabel={t.t(`Now.loading`)}
        emptyLabel={t.t(`EngineOverview.noRunsTitle`)}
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
        title={t.t(`EngineOverview.queueTitle`)}
        caption={queueCounts(overview.queue.counts, t) || undefined}
        status={Object.keys(overview.queue.counts).length === 0 ? `empty` : `ready`}
        size="full"
        loadingLabel={t.t(`Now.loading`)}
        emptyLabel={t.t(`EngineOverview.noneOpen`)}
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
  const t = useAppText()
  return (
    <nav
      aria-labelledby="engine-projects-label"
      class="flex flex-wrap items-baseline gap-x-4 gap-y-2 text-sm"
      data-e2e="engine-projects"
    >
      <span id="engine-projects-label" class="font-medium text-muted">
        {t.t(`EngineOverview.projects`)}
      </span>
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
  const t = useAppText()
  const spent = usdMicros(overview.todayMicros)
  const limitsUsd = overview.banner.limitsUsd
  return (
    <WidgetCard
      title={t.t(`EngineOverview.todayTitle`)}
      status="ready"
      size="stat"
      loadingLabel={t.t(`Now.loading`)}
      dataE2E="engine-today"
    >
      {limitsUsd <= 0 ? <p class="text-sm tabular-nums" data-e2e="engine-today-usd">{spent}</p> : (
        <>
          <Progress
            id="engine-today-spent"
            label={t.t(`EngineOverview.spent`)}
            value={overview.todayMicros}
            max={usdToMicros(limitsUsd)}
            showValue={false}
            tone={spendTone(heldGroups(overview.banner).length)}
          />
          <p class="mt-2 text-sm tabular-nums" data-e2e="engine-today-usd">
            {t.t(`EngineOverview.spentOf`, { used: spent, limit: usd(limitsUsd) })}
          </p>
        </>
      )}
    </WidgetCard>
  )
}

function NeedsYou({ overview }: { overview: EngineOverview }): JSX.Element {
  const t = useAppText()
  const banner = needsYou(overview.banner)
  if (!banner) {
    return (
      <p class="text-sm text-muted" data-e2e="engine-needs-you">
        {t.t(`EngineOverview.nothingNeedsYou`)}
      </p>
    )
  }
  return (
    <Notice tone={banner.tone} title={t.t(`EngineOverview.needsYou`)} data-e2e="engine-needs-you">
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
          <strong>{t.t(`EngineOverview.pausedLead`)}</strong> {item.reason}.{` `}
          {t.t(`EngineOverview.pausedTail`)}
        </>
      )
    case `run`: {
      const when = `${format.dayMonth(item.run.startedAt)} ${format.time(item.run.startedAt)}`
      const name = runNameAt(item.run, when, t)
      const amount = usdMicros(item.run.costMicros)
      return (
        <>
          {item.failed && item.expensive
            ? t.t(`EngineOverview.runFailedCost`, { name, amount })
            : item.failed
            ? t.t(`EngineOverview.runFailed`, { name })
            : t.t(`EngineOverview.runCost`, { name, amount })}
        </>
      )
    }
    case `stalls`:
      return <>{t.t(`EngineOverview.stalls`, { count: item.count })}</>
    case `stale-import`:
      return item.lastImport
        ? (
          <>
            {t.t(`EngineOverview.nothingImportedSince`)} <When at={item.lastImport} now={now} />.
          </>
        )
        : <>{t.t(`EngineOverview.noSessions`)}</>
  }
}

/** Merged issues per $100 spent, with its line under it; `costMicros` is in millionths of a dollar. */
export function perHundred(
  merged: number,
  costMicros: number,
  t: Translator<string>,
  money: (micros: number) => string = usdMicros,
): { value: string; sub: string } {
  return merged === 0 || costMicros === 0 ? { value: `–`, sub: t.t(`EngineOverview.noMerged`) } : {
    value: ((merged / (costMicros / MICROS_PER_USD)) * 100).toFixed(1),
    sub: t.t(`Now.mergedFor`, { count: merged, cost: money(costMicros) }),
  }
}

function Kpis({ overview }: { overview: EngineOverview }): JSX.Element {
  const t = useAppText()
  const k = overview.kpis
  const week = perHundred(k.merged7, k.cost7Micros, t)
  const month = perHundred(k.merged30, k.cost30Micros, t)
  return (
    <section aria-label={t.t(`EngineOverview.keyFigures`)} data-e2e="engine-kpis">
      <KpiGrid minWidth="9rem">
        <Kpi tone="neutral" label={t.t(`Now.merged7`)} value={week.value} sub={week.sub} />
        <Kpi
          tone="neutral"
          label={t.t(`EngineOverview.merged30`)}
          value={month.value}
          sub={month.sub}
        />
        <Kpi
          tone="neutral"
          label={t.t(`EngineOverview.runsToday`)}
          value={k.runsToday}
          sub={k.runningNow > 0
            ? t.t(`EngineOverview.runningNow`, { count: k.runningNow })
            : t.t(`EngineOverview.noneRunning`)}
        />
        <Kpi
          tone="neutral"
          label={t.t(`EngineOverview.failed7`)}
          value={k.failed7}
          sub={t.t(`EngineOverview.failedHint`)}
        />
      </KpiGrid>
    </section>
  )
}

function DailyCard({ overview }: { overview: EngineOverview }): JSX.Element {
  // The days are the engine's calendar days, so each label is that day as it is written.
  const day = useFormat().utc()
  const t = useAppText()
  const { days, kinds } = overview.daily
  const limits = overview.banner.limitsUsd
  return (
    <WidgetCard
      title={t.t(`EngineOverview.dailyTitle`)}
      status={Object.keys(kinds).length === 0 ? `empty` : `ready`}
      size="full"
      loadingLabel={t.t(`Now.loading`)}
      emptyLabel={t.t(`EngineOverview.noSessions`)}
      dataE2E="engine-daily"
    >
      <LineChart
        series={Object.entries(kinds).map(([kind, values]) => ({
          name: kindName(kind, t),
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
        referenceLabel={limits > 0
          ? t.t(`EngineOverview.limitsLine`, { amount: usd(limits) })
          : undefined}
        ariaLabel={overview.project === null
          ? t.t(`EngineOverview.dailyLabel`)
          : t.t(`EngineOverview.dailyLabelOf`, { project: projectLabel(overview.project) })}
        height={220}
      />
    </WidgetCard>
  )
}
