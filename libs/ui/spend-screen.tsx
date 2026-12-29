/**
 * Spend (spy4x/ringmaster-prototype#199): is the lead worth what it costs? Today against the group limits and the
 * key figures, anchored to now, then the chosen month's spend per day, spend by project, the
 * slowest steps and time lost. The period picker leads and changes only the month's sections;
 * `[`, `]` and `t` step it. Under "Spent today" stands the sum of the groups' daily limits, read
 * only (spy4x/ringmaster#452): each group stops at its own. "All limits" under it opens
 * Limits, which sets every limit of the lead.
 *
 * @module
 */
import type { JSX } from "preact"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { IconChevronDown } from "@spy4x/preact-icons"
import { useEffect, useState } from "preact/hooks"
import { DEFAULT_CHART_PALETTE } from "@spy4x/preact-charts/colors"
import { Kpi } from "@spy4x/preact-charts/kpi"
import { LineChart } from "@spy4x/preact-charts/line-chart"
import { RankedBars } from "@spy4x/preact-charts/ranked-bars"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { Section, Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Notice } from "@spy4x/preact-ui/notice"
import { DashboardGroups, type DashboardScope } from "./dashboard-groups.tsx"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { PeriodStepper } from "@spy4x/preact-ui/period-stepper"
import { Table } from "@spy4x/preact-ui/table"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import type { Formatters } from "@spy4x/time/format"
import { type Period, periodLabel } from "@spy4x/time/period"
import { isoDateInTz } from "@spy4x/time/tz"
import {
  type EngineSpend,
  heldGroups,
  MICROS_PER_USD,
  projectLabel,
  type TimeLost,
} from "@domain/engine"
import { duration, KIND_ORDER, kindName, usd, usdMicros } from "./engine-overview-text.ts"
import { useAppText } from "./shell/i18n.ts"
import {
  LINK,
  OfflineCopy,
  OfflinePage,
  ReadFailure,
  SpentToday,
  unbroken,
} from "./engine-parts.tsx"
import { type Navigate, RINGMASTER_PATHS } from "./shell/progressive.tsx"
import { SKELETON_DELAY_MS, STALE_CHECK_MS } from "./now-text.ts"

/** One hue for every bar: each list ranks one measure, so a colour per rank would say nothing. */
const ONE_HUE = [DEFAULT_CHART_PALETTE[0]]

export interface SpendScreenProps {
  scope?: DashboardScope
  /** The last read, or `null` while none has arrived. Kept while offline. */
  spend: EngineSpend | null
  /** When the device saved the displayed copy, or null for a fresh answer or no data. */
  readAt: string | null
  /** Why the last read failed, or `null`. */
  error: string | null
  /** Whether the device is online. */
  online: boolean
  /** The month on screen. */
  period: Period
  /** Shows another month. */
  onPeriodChange: (period: Period) => void
  /** The current instant, for the period picker's "this month". */
  now: Date
  /** The engine's zone, whose calendar decides which month holds today. */
  timeZone: string
  /** Reads the page again. */
  onRetry: () => void
  /** Whether single-key shortcuts (`[`, `]`, `t`) are on. */
  singleKeys?: boolean
  navigate?: Navigate
}

/**
 * Merged issues per $100 spent, one decimal, as the locale writes it; a dash when nothing was
 * merged or spent, so a $0 week never divides by zero. `costMicros` is in millionths of a dollar.
 * The count picks the plural form; the translator writes its digits in the person's region format.
 */
export function perHundredText(
  merged: number,
  costMicros: number,
  format: Formatters,
  t: Translator<string>,
): { value: string; sub: string } {
  if (merged === 0 || costMicros === 0) {
    return { value: `–`, sub: t.t(`EngineOverview.noMerged`) }
  }
  return {
    value: format.number((merged / (costMicros / MICROS_PER_USD)) * 100, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }),
    sub: t.t(`Now.mergedFor`, { count: merged, cost: usdMicros(costMicros, format.locale) }),
  }
}

/** Whether the newest import is older than {@link STALE_CHECK_MS} at the read. */
export function importStale(spend: EngineSpend): boolean {
  return spend.lastImport !== null &&
    Date.parse(spend.now) - Date.parse(spend.lastImport) > STALE_CHECK_MS
}

/** Whether `spend` answers for the days `period` covers. */
const covers = (spend: EngineSpend, period: Period) =>
  spend.range.from === period.from && spend.range.to === period.to

/** The Spend page; see the module's comment. */
export function SpendScreen(props: SpendScreenProps): JSX.Element {
  const { spend, readAt, error, online, period, onRetry } = props
  const format = useFormat()
  const t = useAppText()
  let body: JSX.Element
  if (spend === null) {
    body = !online
      ? <EmptyState title={t.t(`Spend.offlineEmpty`)} headingLevel={2} />
      : error !== null
      ? <ReadError onRetry={onRetry} />
      : <Loading />
  } else {
    const copiedAt = readAt ?? (online ? null : spend.now)
    body = (
      <>
        {copiedAt !== null
          ? <OfflineCopy page={OfflinePage.Spend} at={copiedAt} dataE2E="spend-offline" />
          : error !== null
          ? <ReadError onRetry={onRetry} />
          : null}
        {spend.empty
          ? (
            <div data-e2e="spend-empty">
              <EmptyState title={t.t(`Spend.empty`)} headingLevel={2} />
            </div>
          )
          : <SpendBody {...props} spend={spend} />}
      </>
    )
  }
  return (
    <Stack gap="lg">
      <PageHeader
        title={t.t(`Spend.title`)}
        subtitle={t.t(`Spend.subtitle`)}
        titleDataE2E="page-title"
      />
      <DashboardGroups {...props.scope} />
      <PeriodStepper
        period={period}
        onChange={props.onPeriodChange}
        now={props.now}
        timeZone={props.timeZone}
        locale={format.locale}
        singleKeys={props.singleKeys ?? true}
        class="self-start"
      />
      {body}
    </Stack>
  )
}

/** Nothing for {@link SKELETON_DELAY_MS}, then skeletons. */
function Loading({ rows = 6 }: { rows?: number }): JSX.Element {
  const t = useAppText()
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={t.t(`Spend.loading`)} data-e2e="spend-loading">
      {shown ? <LoadingSkeleton rows={rows} /> : null}
    </div>
  )
}

/** The read failed: the spec's words and Try again. */
function ReadError({ onRetry }: { onRetry: () => void }): JSX.Element {
  const t = useAppText()
  return (
    <ReadFailure
      message={t.t(`Spend.error`)}
      onRetry={onRetry}
      retryLabel={t.t(`Now.retry`)}
      dataE2E="spend-error"
    />
  )
}

/** A page with data: the stale line, the figures as of now, then the month's sections. */
function SpendBody(
  props: SpendScreenProps & { spend: EngineSpend },
): JSX.Element {
  const { spend, period, error } = props
  const format = useFormat()
  const t = useAppText()
  const month = periodLabel(period, format.locale)
  let sections: JSX.Element | null
  if (!covers(spend, period)) sections = error === null ? <Loading rows={4} /> : null
  else sections = <MonthSections spend={spend} month={month} />
  return (
    <>
      {importStale(spend)
        ? (
          <Notice tone="warning" live={false} data-e2e="spend-stale">
            {t.t(`Spend.stale`, {
              when: `${format.dayMonth(spend.lastImport!)} ${
                unbroken(format.time(spend.lastImport!))
              }`,
            })}
          </Notice>
        )
        : null}
      <KeyFigures
        spend={spend}
        navigate={props.navigate}
      />
      {sections}
    </>
  )
}

/** Today against the group limits' sum and the key figures over the last 7 and 30 days. */
function KeyFigures(
  { spend, navigate }:
    & Pick<SpendScreenProps, `navigate`>
    & { spend: EngineSpend },
): JSX.Element {
  const format = useFormat()
  const t = useAppText()
  const k = spend.kpis
  const week = perHundredText(k.merged7, k.cost7Micros, format, t)
  const month = perHundredText(k.merged30, k.cost30Micros, format, t)
  return (
    <section
      aria-label={t.t(`Spend.keyFigures`)}
      class="flex flex-col gap-6"
      data-e2e="spend-figures"
    >
      <div class="flex flex-col gap-1">
        <SpentToday
          usedMicros={spend.todayMicros}
          limitsUsd={spend.limitsUsd}
          heldGroups={heldGroups(spend).length}
          dataE2E="spend-group-limits"
          locale={format.locale}
        />
        <Link
          class={`${LINK} ${TOUCH_HEIGHT} inline-flex items-center self-start text-sm`}
          href={RINGMASTER_PATHS.limits}
          navigate={navigate}
          data-e2e="spend-limits-link"
        >
          {t.t(`Spend.allLimits`)}
        </Link>
      </div>
      {/* Two and one wide on a phone, three from `sm`: KpiGrid's auto-fit left the third alone. */}
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3" data-e2e="spend-kpis">
        <Kpi tone="neutral" label={t.t(`Spend.merged7`)} value={week.value} sub={week.sub} />
        <Kpi tone="neutral" label={t.t(`Spend.merged30`)} value={month.value} sub={month.sub} />
        <Kpi
          tone="neutral"
          label={t.t(`Spend.failed7`)}
          value={format.number(k.failed7)}
          class="col-span-2 sm:col-span-1"
        />
      </div>
    </section>
  )
}

/**
 * True when nothing in the range may only mean its sessions are not imported yet: the range holds
 * today's engine day and the lead's runs already cost something today.
 */
function awaitingImport(spend: EngineSpend): boolean {
  const today = isoDateInTz(new Date(spend.now), spend.timeZone)
  return spend.todayMicros > 0 && spend.range.from <= today && today <= spend.range.to
}

/**
 * The month's sections; one with no rows is left out, and a month with none says so once: that
 * nothing was spent, or that its spend waits for the import ({@link awaitingImport}).
 */
function MonthSections({ spend, month }: { spend: EngineSpend; month: string }): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  const { daily, byProject, slowSteps, timeLost } = spend
  const kinds = KIND_ORDER.filter((kind) => Object.hasOwn(daily.kinds, kind))
    .concat(Object.keys(daily.kinds).filter((kind) => !KIND_ORDER.includes(kind)))
  if (kinds.length + byProject.length + slowSteps.length + timeLost.length === 0) {
    return (
      <p class="text-muted" data-e2e="spend-nothing">
        {awaitingImport(spend)
          ? t.t(`Spend.notImported`, { month })
          : t.t(`Spend.nothingInMonth`, { month })}
      </p>
    )
  }
  return (
    <>
      {kinds.length > 0 ? <Daily spend={spend} kinds={kinds} month={month} /> : null}
      {byProject.length > 0
        ? (
          <Section
            title={t.t(`Spend.byProjectTitle`)}
            headingLevel={2}
            data-e2e="spend-by-project"
          >
            <RankedBars
              class="[&_tbody]:wrap-anywhere"
              colors={ONE_HUE}
              ariaLabel={t.t(`Spend.byProjectLabel`, { month })}
              format={(micros) => usdMicros(micros, format.locale)}
              columns={{
                label: t.t(`EngineOverview.projectColumn`),
                value: t.t(`EngineOverview.costColumn`),
                extra: [{
                  label: t.t(`EngineOverview.sessionsColumn`),
                  format: (n) => format.number(n),
                }],
              }}
              data={byProject.map((row) => ({
                label: projectLabel(row.project),
                value: row.micros,
                values: [row.sessions],
              }))}
            />
          </Section>
        )
        : null}
      {slowSteps.length > 0
        ? (
          <Section
            title={t.t(`Spend.slowStepsTitle`)}
            headingLevel={2}
            data-e2e="spend-slow-steps"
          >
            {
              /* A note is agent-written text and can hold one long unbroken word: only the rows
                wrap anywhere, so a header such as "Time" stays whole. */
            }
            <RankedBars
              class="[&_tbody]:wrap-anywhere"
              colors={ONE_HUE}
              ariaLabel={t.t(`Spend.slowStepsLabel`, { month })}
              format={(seconds) => duration(seconds, t.language)}
              columns={{
                label: t.t(`EngineOverview.stepColumn`),
                value: t.t(`EngineOverview.timeColumn`),
                extra: [{
                  label: t.t(`EngineOverview.resultColumn`),
                  format: (failed) =>
                    failed ? t.t(`EngineOverview.stepFailed`) : t.t(`EngineOverview.stepOk`),
                }],
              }}
              data={slowSteps.map((step) => ({
                label: step.tool,
                note: t.t(`EngineOverview.stepNote`, {
                  project: projectLabel(step.project),
                  run: step.run,
                }),
                value: step.sec,
                values: [step.failed ? 1 : 0],
              }))}
            />
          </Section>
        )
        : null}
      {timeLost.length > 0 ? <TimeLostTable spend={spend} month={month} /> : null}
    </>
  )
}

/** Cells of the tables: tighter on a phone, so nothing scrolls sideways at 375 px. */
const CELLS = `min-h-0! max-sm:[&_td]:px-3 max-sm:[&_th]:px-3`

/** Spend per day by kind, the group limits' sum as its reference line, and its numbers in a closed table. */
function Daily(
  { spend, kinds, month }: { spend: EngineSpend; kinds: string[]; month: string },
): JSX.Element {
  // The days are the engine's calendar days, so each label is that day as it is written.
  const day = useFormat().utc()
  const { days } = spend.daily
  const dayText = (x: string) => day.dayMonth(`${x}T12:00:00Z`)
  const t = useAppText()
  const name = (kind: string) => kindName(kind, t)
  const dollars = (value: number) => usd(value, day.locale)
  const limits = spend.limitsUsd
  return (
    <Section title={t.t(`Spend.dailyTitle`)} headingLevel={2} data-e2e="spend-daily">
      <LineChart
        series={kinds.map((kind) => ({
          name: name(kind),
          points: days.map((x, i) => ({
            x,
            y: (spend.daily.kinds[kind][i] ?? 0) / MICROS_PER_USD,
          })),
        }))}
        xFormat={(x) => dayText(String(x))}
        yFormat={dollars}
        yDomain={[
          0,
          Math.max(
            limits * 1.2,
            ...kinds.flatMap((kind) => spend.daily.kinds[kind]).map((micros) =>
              micros / MICROS_PER_USD
            ),
          ),
        ]}
        // With no group limit the sum is 0: a "Group limits $0" line would read as a blown budget.
        referenceValue={limits > 0 ? limits : undefined}
        referenceLabel={limits > 0
          ? t.t(`EngineOverview.limitsLine`, { amount: dollars(limits) })
          : undefined}
        ariaLabel={t.t(`Spend.dailyLabel`, { month })}
        dataTable={false}
        height={220}
      />
      <details class="group/numbers mt-4" data-e2e="spend-daily-numbers">
        {/* The chevron stands in for the marker a flex summary loses, and turns when it opens. */}
        <summary class={`${TOUCH_HEIGHT} flex cursor-pointer items-center text-sm font-medium`}>
          {t.t(`Spend.dailyNumbers`)}
          <IconChevronDown
            aria-hidden="true"
            class="ms-2 size-4 shrink-0 transition-transform group-open/numbers:rotate-180"
          />
        </summary>
        <Table
          class={`mt-2 ${CELLS}`}
          caption={t.t(`Spend.dailyCaption`, { month })}
          captionClass="sr-only"
          headerSlot={[
            <th key="day" scope="col" class="text-start">{t.t(`Spend.dayColumn`)}</th>,
            ...kinds.map((kind) => <th key={kind} scope="col" class="text-end">{name(kind)}</th>),
          ]}
          bodyKeys={days}
          bodySlots={days.map((x, i) => [
            <th key="day" scope="row" class="text-start font-normal">{dayText(x)}</th>,
            ...kinds.map((kind) => (
              <td key={kind} class="text-end tabular-nums">
                {usdMicros(spend.daily.kinds[kind][i] ?? 0, day.locale)}
              </td>
            )),
          ])}
        />
      </details>
    </Section>
  )
}

/** Time lost, as a table in a closed `<details>`: what, how long, and its tokens and cost. */
function TimeLostTable({ spend, month }: { spend: EngineSpend; month: string }): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  const tokens = (n: number | null) => n === null ? `–` : format.number(n)
  const cost = (n: number | null) => n === null ? `–` : usdMicros(n, format.locale)
  const meta = (row: TimeLost) =>
    [
      row.tokens === null ? null : `${t.t(`EngineOverview.tokensColumn`)} ${tokens(row.tokens)}`,
      row.micros === null ? null : `${t.t(`EngineOverview.costColumn`)} ${cost(row.micros)}`,
    ].filter(Boolean).join(` · `)
  return (
    <details class="group/lost" data-e2e="spend-time-lost">
      <summary class={`${TOUCH_HEIGHT} flex cursor-pointer items-center gap-2`}>
        <h2 class="pc-h2">{t.t(`Spend.timeLostTitle`)}</h2>
        <IconChevronDown
          aria-hidden="true"
          class="size-4 shrink-0 transition-transform group-open/lost:rotate-180"
        />
      </summary>
      <Table
        class={`mt-2 ${CELLS}`}
        caption={t.t(`Spend.timeLostCaption`, { month })}
        captionClass="sr-only"
        headerSlot={[
          <th key="what" scope="col" class="text-start">{t.t(`EngineOverview.whatColumn`)}</th>,
          <th key="time" scope="col" class="text-end">{t.t(`EngineOverview.timeColumn`)}</th>,
          <th key="tokens" scope="col" class="text-end max-sm:hidden">
            {t.t(`EngineOverview.tokensColumn`)}
          </th>,
          <th key="cost" scope="col" class="text-end max-sm:hidden">
            {t.t(`EngineOverview.costColumn`)}
          </th>,
        ]}
        bodyKeys={spend.timeLost.map((row) => row.label)}
        bodySlots={spend.timeLost.map((row) => [
          <td key="what" class="whitespace-normal wrap-anywhere">
            <span class="block font-medium">{row.label}</span>
            <span class="block text-muted">{row.note}</span>
            {
              /* On a phone the tokens and cost columns hide, so their numbers sit here; a row
              with neither has no such line. */
            }
            {meta(row) === `` ? null : (
              <span
                class="block text-muted tabular-nums sm:hidden"
                data-e2e="spend-time-lost-meta"
              >
                {meta(row)}
              </span>
            )}
          </td>,
          <td key="time" class="text-end tabular-nums whitespace-nowrap">
            {duration(row.minutes * 60, t.language)}
          </td>,
          <td key="tokens" class="text-end tabular-nums whitespace-nowrap max-sm:hidden">
            {tokens(row.tokens)}
          </td>,
          <td key="cost" class="text-end tabular-nums whitespace-nowrap max-sm:hidden">
            {cost(row.micros)}
          </td>,
        ])}
      />
    </details>
  )
}
