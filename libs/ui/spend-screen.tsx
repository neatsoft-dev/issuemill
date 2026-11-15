/**
 * Spend (spy4x/ringmaster#199): is the lead worth what it costs? Today against the budget and the
 * key figures, anchored to now, then the chosen month's spend per day, spend by project, the
 * slowest steps and time lost. The period picker leads and changes only the month's sections;
 * `[`, `]` and `t` step it. The daily budget under "Spent today" changes in place
(spy4x/ringmaster#273); offline it shows as text with the reason.
 *
 * @module
 */
import type { JSX } from "preact"
import { IconChevronDown } from "@spy4x/preact-icons"
import { useEffect, useState } from "preact/hooks"
import { DEFAULT_CHART_PALETTE } from "@spy4x/preact-charts/colors"
import { Kpi, KpiGrid } from "@spy4x/preact-charts/kpi"
import { LineChart } from "@spy4x/preact-charts/line-chart"
import { RankedBars } from "@spy4x/preact-charts/ranked-bars"
import { Button } from "@spy4x/preact-ui/button"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { InlineEdit } from "@spy4x/preact-ui/inline-edit"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { Section, Stack } from "@spy4x/preact-ui/layout"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { PeriodStepper } from "@spy4x/preact-ui/period-stepper"
import { Table } from "@spy4x/preact-ui/table"
import { UsageMeter } from "@spy4x/preact-ui/usage-meter"
import type { Formatters } from "@spy4x/time/format"
import { type Period, periodLabel } from "@spy4x/time/period"
import { type EngineSpend, MAX_DAILY_BUDGET_USD, projectLabel, type TimeLost } from "@domain/engine"
import { duration, KIND_NAMES, TEXT, usd } from "./engine-overview-text.ts"
import { BUDGET_WARN_PERCENT, SKELETON_DELAY_MS, STALE_CHECK_MS } from "./now-text.ts"

/** Every fixed string of the Spend page, in the spec's words. */
export const SPEND_TEXT = {
  title: `Spend`,
  subtitle: `What runs cost, by day and by project`,
  keyFigures: `Today and recent weeks`,
  spentToday: `Spent today`,
  meterValue: (used: string, limit: string) => `${used} of ${limit}`,
  meterSpoken: (used: string, limit: string, left: string) => `${used} of ${limit}, ${left} left`,
  dailyBudget: `Daily budget`,
  budgetEdit: (amount: string) => `Change daily budget, now ${amount}`,
  budgetInput: `Daily budget in dollars`,
  /** The API's own words for a budget it refuses (`BUDGET_INVALID`). */
  budgetInvalid:
    `Choose a whole number of dollars from 0 to ${MAX_DAILY_BUDGET_USD}. Nothing was saved.`,
  budgetFailed: `Couldn't change the daily budget. Check your connection, then try again.`,
  budgetOffline: `Connect to change the daily budget.`,
  budgetSet: (amount: string) => `Daily budget set to ${amount}.`,
  budgetIs: (amount: string) => `Daily budget is ${amount}.`,
  budgetAlready: `It was set elsewhere already, so there is nothing to undo.`,
  budgetToday: (today: string) => `${today} spent today.`,
  budgetOver: (today: string) =>
    `Today's spend, ${today}, is at or over it: no new run starts today.`,
  undo: `Undo`,
  merged7: `Merged per $100, last 7 days`,
  merged30: `Merged per $100, last 30 days`,
  failed7: `Failed runs, last 7 days`,
  noMerged: `No merged issues yet`,
  /** The count decides the word; the text is as the locale writes the count. */
  mergedFor: (merged: number, mergedText: string, cost: string) =>
    `${mergedText} ${merged === 1 ? `issue` : `issues`} for ${cost}`,
  dailyTitle: `Spend per day`,
  dailyLabel: (month: string) => `Spend per day in ${month}, by kind of session`,
  dailyNumbers: `Show the numbers`,
  dailyCaption: (month: string) => `Spend per day in ${month}`,
  dayColumn: `Day`,
  byProjectTitle: `Spend by project`,
  byProjectLabel: (month: string) => `Spend by project in ${month}`,
  slowStepsTitle: `Slowest steps`,
  slowStepsLabel: (month: string) => `Slowest steps in ${month}`,
  timeLostTitle: `Time lost`,
  timeLostCaption: (month: string) => `Time lost in ${month}`,
  nothingInMonth: (month: string) => `Nothing was spent in ${month}.`,
  empty: `No spend yet. Costs show here once the first run ends.`,
  stale: (when: string) => `Nothing imported since ${when}. Spend from later sessions is missing.`,
  offline: (time: string) =>
    `You're offline. Showing spend as of ${time}. Live updates resume when you're back online.`,
  offlineEmpty: `You're offline. Spend shows here once you're back online.`,
  loading: `Loading spend`,
  error: `Couldn't load spend. Check your connection, then try again.`,
  retry: `Try again`,
} as const

/** A link or button alone on its line: the house touch target (ui-layout rule 8). */
const TAP = `min-h-11 sm:min-h-9`

/** One hue for every bar: each list ranks one measure, so a colour per rank would say nothing. */
const ONE_HUE = [DEFAULT_CHART_PALETTE[0]]

/** The kinds of session in the order the legend and the table list them. */
const KIND_ORDER = Object.keys(KIND_NAMES)

export interface SpendScreenProps {
  /** The last read, or `null` while none has arrived. Kept while offline. */
  spend: EngineSpend | null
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
  /**
   * Saves `next` as the daily budget over the one shown. Resolves with the words of a refusal, which
   * keep the field open, or `null` once it landed.
   */
  onBudget: (next: number) => Promise<string | null>
  /** Whether single-key shortcuts (`[`, `]`, `t`) are on. */
  singleKeys?: boolean
}

/**
 * Merged issues per $100 spent, one decimal, as the locale writes it; a dash when nothing was
 * merged or spent, so a $0 week never divides by zero.
 */
export function perHundredText(
  merged: number,
  cost: number,
  format: Formatters,
): { value: string; sub: string } {
  if (merged === 0 || cost === 0) return { value: `–`, sub: SPEND_TEXT.noMerged }
  return {
    value: format.number((merged / cost) * 100, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }),
    sub: SPEND_TEXT.mergedFor(merged, format.number(merged), usd(cost)),
  }
}

/**
 * The whole dollars a typed budget means, from 0 to {@link MAX_DAILY_BUDGET_USD}: digits, with an
 * optional leading `$`, thousands commas and a zero fraction, as the page writes the budget
 * (`$1,000`). `null` for anything else.
 */
export function parseBudget(text: string): number | null {
  const digits = text.trim().replace(/^\$\s*/, ``).replaceAll(`,`, ``)
  if (!/^\d+(\.0*)?$/.test(digits)) return null
  const value = Number(digits)
  return value <= MAX_DAILY_BUDGET_USD ? value : null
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
  const { spend, error, online, period, onRetry } = props
  const format = useFormat()
  let body: JSX.Element
  if (spend === null) {
    body = !online
      ? <EmptyState title={SPEND_TEXT.offlineEmpty} headingLevel={2} />
      : error !== null
      ? <ReadError onRetry={onRetry} />
      : <Loading />
  } else {
    body = (
      <>
        {!online
          ? (
            <Notice tone="warning" data-e2e="spend-offline">
              {SPEND_TEXT.offline(format.time(spend.now))}
            </Notice>
          )
          : error !== null
          ? <ReadError onRetry={onRetry} />
          : null}
        {spend.empty
          ? (
            <div data-e2e="spend-empty">
              <EmptyState title={SPEND_TEXT.empty} headingLevel={2} />
            </div>
          )
          : <SpendBody {...props} spend={spend} />}
      </>
    )
  }
  return (
    <Stack gap="lg">
      <PageHeader
        title={SPEND_TEXT.title}
        subtitle={SPEND_TEXT.subtitle}
        titleDataE2E="page-title"
      />
      <PeriodStepper
        period={period}
        onChange={props.onPeriodChange}
        now={props.now}
        timeZone={props.timeZone}
        locale="en-GB"
        singleKeys={props.singleKeys ?? true}
        class="self-start"
      />
      {body}
    </Stack>
  )
}

/** Nothing for {@link SKELETON_DELAY_MS}, then skeletons. */
function Loading({ rows = 6 }: { rows?: number }): JSX.Element {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={SPEND_TEXT.loading} data-e2e="spend-loading">
      {shown ? <LoadingSkeleton rows={rows} /> : null}
    </div>
  )
}

/** The read failed: the spec's words and Try again. */
function ReadError({ onRetry }: { onRetry: () => void }): JSX.Element {
  return (
    <div class="flex flex-col items-start gap-3" data-e2e="spend-error">
      <ErrorState message={SPEND_TEXT.error} />
      <Button variant="secondary" onClick={onRetry} class={TAP}>{SPEND_TEXT.retry}</Button>
    </div>
  )
}

/** A page with data: the stale line, the figures as of now, then the month's sections. */
function SpendBody(
  props: SpendScreenProps & { spend: EngineSpend },
): JSX.Element {
  const { spend, period, error } = props
  const format = useFormat()
  const month = periodLabel(period, `en-GB`)
  let sections: JSX.Element | null
  if (!covers(spend, period)) sections = error === null ? <Loading rows={4} /> : null
  else sections = <MonthSections spend={spend} month={month} />
  return (
    <>
      {importStale(spend)
        ? (
          <Notice tone="warning" live={false} data-e2e="spend-stale">
            {SPEND_TEXT.stale(
              `${format.dayMonth(spend.lastImport!)} ${format.time(spend.lastImport!)}`,
            )}
          </Notice>
        )
        : null}
      <KeyFigures spend={spend} online={props.online} onBudget={props.onBudget} />
      {sections}
    </>
  )
}

/** Today against the budget and the key figures over the last 7 and 30 days. */
function KeyFigures(
  { spend, online, onBudget }: Pick<SpendScreenProps, `online` | `onBudget`> & {
    spend: EngineSpend
  },
): JSX.Element {
  const format = useFormat()
  const k = spend.kpis
  const week = perHundredText(k.merged7, k.cost7, format)
  const month = perHundredText(k.merged30, k.cost30, format)
  return (
    <section
      aria-label={SPEND_TEXT.keyFigures}
      class="flex flex-col gap-6"
      data-e2e="spend-figures"
    >
      <div class="flex flex-col gap-1">
        <UsageMeter
          label={SPEND_TEXT.spentToday}
          used={spend.todayUsd}
          limit={spend.budgetUsd}
          format={usd}
          warnAt={BUDGET_WARN_PERCENT}
          labels={{
            value: (used, limit) => SPEND_TEXT.meterValue(used, limit),
            valueText: (used, limit, _percent, left) => SPEND_TEXT.meterSpoken(used, limit, left),
            valueTextNear: (used, limit, _percent, left) =>
              SPEND_TEXT.meterSpoken(used, limit, left),
          }}
        />
        <Budget budgetUsd={spend.budgetUsd} online={online} onBudget={onBudget} />
      </div>
      <KpiGrid minWidth="9rem">
        <Kpi tone="neutral" label={SPEND_TEXT.merged7} value={week.value} sub={week.sub} />
        <Kpi tone="neutral" label={SPEND_TEXT.merged30} value={month.value} sub={month.sub} />
        <Kpi tone="neutral" label={SPEND_TEXT.failed7} value={format.number(k.failed7)} />
      </KpiGrid>
    </section>
  )
}

/**
 * "Daily budget $200" under the meter: the amount is an inline edit that saves a whole number of
 * dollars and keeps the field open with the reason when the text is no budget or the API refuses
 * it. Offline the amount is plain text with the reason, never a disabled button (ui-layout rule 3).
 */
function Budget(
  { budgetUsd, online, onBudget }: Pick<SpendScreenProps, `online` | `onBudget`> & {
    budgetUsd: number
  },
): JSX.Element {
  const amount = usd(budgetUsd)
  async function save(text: string): Promise<void> {
    const next = parseBudget(text)
    if (next === null) throw new Error(SPEND_TEXT.budgetInvalid)
    if (next === budgetUsd) return
    const refused = await onBudget(next)
    if (refused !== null) throw new Error(refused)
  }
  return (
    <div class="flex flex-col gap-1" data-e2e="spend-budget">
      <div class="flex flex-wrap items-center gap-x-1 text-sm">
        <span class="text-muted">{SPEND_TEXT.dailyBudget}</span>
        {online
          ? (
            <InlineEdit
              value={amount}
              onSave={save}
              editLabel={SPEND_TEXT.budgetEdit}
              inputLabel={SPEND_TEXT.budgetInput}
              errorMessage={(error) =>
                error instanceof Error ? error.message : SPEND_TEXT.budgetFailed}
              dataE2E="spend-budget-edit"
              // The button's own padding lines its amount up with the label; 44 px on a phone.
              class="font-medium [&>button]:min-h-11 sm:[&>button]:min-h-9"
            />
          )
          : <span class="font-medium">{amount}</span>}
      </div>
      {online ? null : (
        <p class="text-sm text-muted" data-e2e="spend-budget-offline">
          {SPEND_TEXT.budgetOffline}
        </p>
      )}
    </div>
  )
}

/** The month's sections; one with no rows is left out, and a month with none says so once. */
function MonthSections({ spend, month }: { spend: EngineSpend; month: string }): JSX.Element {
  const format = useFormat()
  const { daily, byProject, slowSteps, timeLost } = spend
  const kinds = KIND_ORDER.filter((kind) => Object.hasOwn(daily.kinds, kind))
    .concat(Object.keys(daily.kinds).filter((kind) => !KIND_ORDER.includes(kind)))
  if (kinds.length + byProject.length + slowSteps.length + timeLost.length === 0) {
    return <p class="text-muted" data-e2e="spend-nothing">{SPEND_TEXT.nothingInMonth(month)}</p>
  }
  return (
    <>
      {kinds.length > 0 ? <Daily spend={spend} kinds={kinds} month={month} /> : null}
      {byProject.length > 0
        ? (
          <Section title={SPEND_TEXT.byProjectTitle} headingLevel={2} data-e2e="spend-by-project">
            <RankedBars
              class="[&_tbody]:wrap-anywhere"
              colors={ONE_HUE}
              ariaLabel={SPEND_TEXT.byProjectLabel(month)}
              format={usd}
              columns={{
                label: TEXT.projectColumn,
                value: TEXT.costColumn,
                extra: [{ label: TEXT.sessionsColumn, format: (n) => format.number(n) }],
              }}
              data={byProject.map((row) => ({
                label: projectLabel(row.project),
                value: row.usd,
                values: [row.sessions],
              }))}
            />
          </Section>
        )
        : null}
      {slowSteps.length > 0
        ? (
          <Section title={SPEND_TEXT.slowStepsTitle} headingLevel={2} data-e2e="spend-slow-steps">
            {
              /* A note is agent-written text and can hold one long unbroken word: only the rows
                wrap anywhere, so a header such as "Time" stays whole. */
            }
            <RankedBars
              class="[&_tbody]:wrap-anywhere"
              colors={ONE_HUE}
              ariaLabel={SPEND_TEXT.slowStepsLabel(month)}
              format={duration}
              columns={{
                label: TEXT.stepColumn,
                value: TEXT.timeColumn,
                extra: [{
                  label: TEXT.resultColumn,
                  format: (failed) => failed ? TEXT.stepFailed : TEXT.stepOk,
                }],
              }}
              data={slowSteps.map((step) => ({
                label: step.tool,
                note: TEXT.stepNote(projectLabel(step.project), step.run),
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

/** Spend per day by kind, the budget as its reference line, and its numbers in a closed table. */
function Daily(
  { spend, kinds, month }: { spend: EngineSpend; kinds: string[]; month: string },
): JSX.Element {
  // The days are the engine's calendar days, so each label is that day as it is written.
  const day = useFormat().utc()
  const { days } = spend.daily
  const dayText = (x: string) => day.dayMonth(`${x}T12:00:00Z`)
  const name = (kind: string) => Object.hasOwn(KIND_NAMES, kind) ? KIND_NAMES[kind] : kind
  const budget = spend.budgetUsd
  return (
    <Section title={SPEND_TEXT.dailyTitle} headingLevel={2} data-e2e="spend-daily">
      <LineChart
        series={kinds.map((kind) => ({
          name: name(kind),
          points: days.map((x, i) => ({ x, y: spend.daily.kinds[kind][i] ?? 0 })),
        }))}
        xFormat={(x) => dayText(String(x))}
        yFormat={usd}
        yDomain={[0, Math.max(budget * 1.2, ...kinds.flatMap((kind) => spend.daily.kinds[kind]))]}
        referenceValue={budget}
        referenceLabel={TEXT.budgetLine(usd(budget))}
        ariaLabel={SPEND_TEXT.dailyLabel(month)}
        dataTable={false}
        height={220}
      />
      <details class="group/numbers mt-4" data-e2e="spend-daily-numbers">
        {/* The chevron stands in for the marker a flex summary loses, and turns when it opens. */}
        <summary class={`${TAP} flex cursor-pointer items-center text-sm font-medium`}>
          {SPEND_TEXT.dailyNumbers}
          <IconChevronDown
            aria-hidden="true"
            class="ms-2 size-4 shrink-0 transition-transform group-open/numbers:rotate-180"
          />
        </summary>
        <Table
          class={`mt-2 ${CELLS}`}
          caption={SPEND_TEXT.dailyCaption(month)}
          captionClass="sr-only"
          headerSlot={[
            <th key="day" scope="col" class="text-start">{SPEND_TEXT.dayColumn}</th>,
            ...kinds.map((kind) => <th key={kind} scope="col" class="text-end">{name(kind)}</th>),
          ]}
          bodyKeys={days}
          bodySlots={days.map((x, i) => [
            <th key="day" scope="row" class="text-start font-normal">{dayText(x)}</th>,
            ...kinds.map((kind) => (
              <td key={kind} class="text-end tabular-nums">
                {usd(spend.daily.kinds[kind][i] ?? 0)}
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
  const format = useFormat()
  const tokens = (n: number | null) => n === null ? `–` : format.number(n)
  const cost = (n: number | null) => n === null ? `–` : usd(n)
  const meta = (row: TimeLost) =>
    [
      row.tokens === null ? null : `${TEXT.tokensColumn} ${tokens(row.tokens)}`,
      row.usd === null ? null : `${TEXT.costColumn} ${cost(row.usd)}`,
    ].filter(Boolean).join(` · `)
  return (
    <details class="group/lost" data-e2e="spend-time-lost">
      <summary class={`${TAP} flex cursor-pointer items-center gap-2`}>
        <h2 class="pc-h2">{SPEND_TEXT.timeLostTitle}</h2>
        <IconChevronDown
          aria-hidden="true"
          class="size-4 shrink-0 transition-transform group-open/lost:rotate-180"
        />
      </summary>
      <Table
        class={`mt-2 ${CELLS}`}
        caption={SPEND_TEXT.timeLostCaption(month)}
        captionClass="sr-only"
        headerSlot={[
          <th key="what" scope="col" class="text-start">{TEXT.whatColumn}</th>,
          <th key="time" scope="col" class="text-end">{TEXT.timeColumn}</th>,
          <th key="tokens" scope="col" class="text-end max-sm:hidden">{TEXT.tokensColumn}</th>,
          <th key="cost" scope="col" class="text-end max-sm:hidden">{TEXT.costColumn}</th>,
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
            {duration(row.minutes * 60)}
          </td>,
          <td key="tokens" class="text-end tabular-nums whitespace-nowrap max-sm:hidden">
            {tokens(row.tokens)}
          </td>,
          <td key="cost" class="text-end tabular-nums whitespace-nowrap max-sm:hidden">
            {cost(row.usd)}
          </td>,
        ])}
      />
    </details>
  )
}
