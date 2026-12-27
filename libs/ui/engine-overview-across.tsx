import type { JSX } from "preact"
import { DEFAULT_CHART_PALETTE } from "@spy4x/preact-charts/colors"
import {
  type RankedBarColumns,
  type RankedBarRow,
  RankedBars,
} from "@spy4x/preact-charts/ranked-bars"
import { WidgetCard } from "@spy4x/preact-ui/widget-card"
import { type EngineAcrossProjects, projectLabel } from "@domain/engine"
import type { ProjectPages } from "./engine-overview-cards.tsx"
import { count, duration, percent, runStatus, usdMicros } from "./engine-overview-text.ts"
import { useAppText } from "./shell/i18n.ts"
import { projectPath } from "./shell/progressive.tsx"

/**
 * One hue for every bar: each card ranks one measure, so a colour per rank would say nothing, and
 * a row's colour would change when its rank does.
 */
const ONE_HUE = [DEFAULT_CHART_PALETTE[0]]

/**
 * The overview's cards across projects, as the old dashboard had them: spend by project, time
 * lost, the slowest steps, and how the week's runs ended. Each is a ranked table, which is its own
 * text equivalent: a screen reader reads every number in its row. A project name with a page links
 * to it when `pages` is given.
 */
export function EngineAcrossCards(
  { across, pages }: { across: EngineAcrossProjects; pages?: ProjectPages },
): JSX.Element {
  const t = useAppText()
  const ended = across.outcomes.reduce((sum, outcome) => sum + outcome.runs, 0)
  const noneThisWeek = t.t(`EngineOverview.noneThisWeek`)
  const costColumn = t.t(`EngineOverview.costColumn`)
  const timeColumn = t.t(`EngineOverview.timeColumn`)
  return (
    <>
      <Ranked
        title={t.t(`EngineOverview.spendTitle`)}
        empty={t.t(`EngineOverview.noSessions`)}
        dataE2E="engine-spend"
        bars={{
          ariaLabel: t.t(`EngineOverview.spendLabel`),
          format: usdMicros,
          navigate: pages?.navigate,
          columns: {
            label: t.t(`EngineOverview.projectColumn`),
            value: costColumn,
            extra: [{ label: t.t(`EngineOverview.sessionsColumn`), format: count }],
          },
          data: across.spend.map((row) => ({
            label: projectLabel(row.project),
            href: pages?.pages.includes(row.project) ? projectPath(row.project) : undefined,
            value: row.micros,
            values: [row.sessions],
          })),
        }}
      />
      <Ranked
        title={t.t(`EngineOverview.timeLostTitle`)}
        empty={noneThisWeek}
        dataE2E="engine-time-lost"
        bars={{
          ariaLabel: t.t(`EngineOverview.timeLostLabel`),
          format: (minutes) => duration(minutes * 60),
          columns: {
            label: t.t(`EngineOverview.whatColumn`),
            value: timeColumn,
            extra: [
              { label: t.t(`EngineOverview.tokensColumn`), format: count },
              { label: costColumn, format: usdMicros },
            ],
          },
          data: across.timeLost.map((row) => ({
            label: row.label,
            note: row.note,
            value: row.minutes,
            values: [row.tokens, row.micros],
          })),
        }}
      />
      <Ranked
        title={t.t(`EngineOverview.slowStepsTitle`)}
        empty={noneThisWeek}
        dataE2E="engine-slow-steps"
        bars={{
          ariaLabel: t.t(`EngineOverview.slowStepsLabel`),
          format: duration,
          columns: {
            label: t.t(`EngineOverview.stepColumn`),
            value: timeColumn,
            extra: [{
              label: t.t(`EngineOverview.resultColumn`),
              format: (failed) =>
                failed ? t.t(`EngineOverview.stepFailed`) : t.t(`EngineOverview.stepOk`),
            }],
          },
          data: across.slowSteps.map((step) => ({
            label: step.tool,
            note: t.t(`EngineOverview.stepNote`, {
              project: projectLabel(step.project),
              run: step.run,
            }),
            value: step.sec,
            values: [step.failed ? 1 : 0],
          })),
        }}
      />
      <Ranked
        title={t.t(`EngineOverview.outcomesTitle`)}
        empty={t.t(`EngineOverview.noOutcomes`)}
        dataE2E="engine-outcomes"
        bars={{
          ariaLabel: t.t(`EngineOverview.outcomesLabel`),
          format: count,
          columns: {
            label: t.t(`EngineOverview.outcomeColumn`),
            value: t.t(`EngineOverview.runsColumn`),
            extra: [{ label: t.t(`EngineOverview.shareColumn`), format: percent }],
          },
          data: across.outcomes.map((outcome) => ({
            label: runStatus(outcome.status, t).text,
            value: outcome.runs,
            values: [outcome.runs / ended],
          })),
        }}
      />
    </>
  )
}

/** One card: its ranked table, or its empty line when it has no rows. */
function Ranked(
  { title, empty, dataE2E, bars }: {
    title: string
    empty: string
    dataE2E: string
    bars: {
      ariaLabel: string
      format: (value: number) => string
      columns: RankedBarColumns
      data: RankedBarRow[]
      navigate?: (href: string) => void
    }
  },
): JSX.Element {
  const t = useAppText()
  return (
    <WidgetCard
      title={title}
      status={bars.data.length === 0 ? `empty` : `ready`}
      size="full"
      loadingLabel={t.t(`Now.loading`)}
      emptyLabel={empty}
      dataE2E={dataE2E}
    >
      {
        /* A note is agent-written text and can hold one long unbroken word, which the chart's note
          line does not break: without `wrap-anywhere` the card overflows. Only the rows wrap, so a
          column header such as "Cost" stays whole. */
      }
      <RankedBars class="[&_tbody]:wrap-anywhere" colors={ONE_HUE} {...bars} />
    </WidgetCard>
  )
}
