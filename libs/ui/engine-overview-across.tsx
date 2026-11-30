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
import { count, duration, percent, runStatus, TEXT, usdMicros } from "./engine-overview-text.ts"
import { useAppText } from "./i18n.ts"
import { projectPath } from "./progressive.tsx"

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
  return (
    <>
      <Ranked
        title={TEXT.spendTitle}
        empty={TEXT.noSessions}
        dataE2E="engine-spend"
        bars={{
          ariaLabel: TEXT.spendLabel,
          format: usdMicros,
          navigate: pages?.navigate,
          columns: {
            label: TEXT.projectColumn,
            value: TEXT.costColumn,
            extra: [{ label: TEXT.sessionsColumn, format: count }],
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
        title={TEXT.timeLostTitle}
        empty={TEXT.noneThisWeek}
        dataE2E="engine-time-lost"
        bars={{
          ariaLabel: TEXT.timeLostLabel,
          format: (minutes) => duration(minutes * 60),
          columns: {
            label: TEXT.whatColumn,
            value: TEXT.timeColumn,
            extra: [
              { label: TEXT.tokensColumn, format: count },
              { label: TEXT.costColumn, format: usdMicros },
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
        title={TEXT.slowStepsTitle}
        empty={TEXT.noneThisWeek}
        dataE2E="engine-slow-steps"
        bars={{
          ariaLabel: TEXT.slowStepsLabel,
          format: duration,
          columns: {
            label: TEXT.stepColumn,
            value: TEXT.timeColumn,
            extra: [{
              label: TEXT.resultColumn,
              format: (failed) => failed ? TEXT.stepFailed : TEXT.stepOk,
            }],
          },
          data: across.slowSteps.map((step) => ({
            label: step.tool,
            note: TEXT.stepNote(projectLabel(step.project), step.run),
            value: step.sec,
            values: [step.failed ? 1 : 0],
          })),
        }}
      />
      <Ranked
        title={TEXT.outcomesTitle}
        empty={TEXT.noOutcomes}
        dataE2E="engine-outcomes"
        bars={{
          ariaLabel: TEXT.outcomesLabel,
          format: count,
          columns: {
            label: TEXT.outcomeColumn,
            value: TEXT.runsColumn,
            extra: [{ label: TEXT.shareColumn, format: percent }],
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
  return (
    <WidgetCard
      title={title}
      status={bars.data.length === 0 ? `empty` : `ready`}
      size="full"
      loadingLabel={TEXT.loading}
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
