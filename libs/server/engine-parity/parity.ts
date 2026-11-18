/**
 * The parity report for one UTC day (docs/engine-parity.md): the dashboard views on both sides,
 * that day's spend, and the queue's, the pushes', the red main's and the daily report's differences
 * each explained or not, with a verdict per section and one overall. Pure: what was read comes in,
 * the report goes out.
 *
 * @module
 */
import { differs, type ViewReport, type ViewRow } from "@server/engine-mirror/compare.ts"
import { compareDay, type ReportInputs } from "@server/engine-queue/shadow-report.ts"
import { classifyQueue, type LoadHolds, type ParityRelease, type QueueLine } from "./classify.ts"
import { type PushesSection, pushesSection, type PushInputs } from "./pushes.ts"
import { type RedMainInputs, type RedMainSection, redMainSection } from "./red-main.ts"
import { type DigestInputs, type ReportSection, reportSection } from "./report.ts"

/** The view the costs section reads, and the rows of it a report keeps per side. */
export const SPEND_VIEW = `v_daily_spend`

/** At most this many differing rows of a view are shown per side; the counts are always whole. */
export const SAMPLE_ROWS = 10

/** One view of the data section. */
export interface ViewLine {
  view: string
  sqlite: number
  postgres: number
  /** How many rows only one side has. */
  onlySqlite: number
  onlyPostgres: number
  /** Each side's columns, when they differ (the rows are then not compared), else `null`. */
  columns: { sqlite: string[]; postgres: string[] } | null
  /** The first {@link SAMPLE_ROWS} rows only one side has. */
  sample: { onlySqlite: ViewRow[]; onlyPostgres: ViewRow[] }
}

/** Every dashboard view, old SQLite against Postgres. */
export interface DataSection {
  /** When the comparison's snapshots were taken, ISO. */
  takenAt: string
  clean: boolean
  views: ViewLine[]
}

/** One kind's spend that day on one side. */
export interface Spend {
  sessions: number
  costUsd: number
}

/** One `v_daily_spend` kind of the day, side by side; a side without the row is `null`. */
export interface CostLine {
  kind: string
  old: Spend | null
  new: Spend | null
  same: boolean
}

/** `v_daily_spend` for the day, both sides. */
export interface CostsSection {
  /** The view's day: the homelab's local day with the report's date. */
  day: string
  clean: boolean
  /** Why the costs could not be compared, else `null`. */
  note: string | null
  lines: CostLine[]
}

/** The shadow comparison's differences, each classified. */
export interface QueueSection {
  clean: boolean
  window: { from: string; to: string } | null
  note: string | null
  /** Issues both engines chose. */
  both: number
  /** Old starts that day outside the window, which are not compared. */
  oldStartsOutside: number
  explained: number
  unexplained: number
  lines: QueueLine[]
}

/** The whole report. */
export interface ParityReport {
  day: string
  /**
   * Clean only when no view differs, the spend matches, every queue and push difference is
   * explained, no merge of a held PR is unexplained, and the old engine wrote a daily report that
   * day whose every difference is explained.
   */
  clean: boolean
  data: DataSection
  costs: CostsSection
  queue: QueueSection
  pushes: PushesSection
  redMain: RedMainSection
  report: ReportSection
}

/** What the report is built from. */
export interface ParityInputs {
  day: string
  takenAt: Date
  /** `compareViews`'s lines, with {@link SPEND_VIEW}'s rows of the day kept. */
  views: ViewReport[]
  shadow: ReportInputs
  /** The load holds around the day, which explain queue differences. */
  holds: LoadHolds
  /** Every mirrored release, which explains starts right after one ended. */
  releases: readonly ParityRelease[]
  pushes: PushInputs
  /** The holds, releases and merges around the day. */
  redMain: RedMainInputs
  report: DigestInputs
}

function dataSection(takenAt: Date, views: ViewReport[]): DataSection {
  return {
    takenAt: takenAt.toISOString(),
    clean: !views.some(differs),
    views: views.map((report) => ({
      view: report.view,
      sqlite: report.sqlite,
      postgres: report.postgres,
      onlySqlite: report.onlySqlite.length,
      onlyPostgres: report.onlyPostgres.length,
      columns: report.columns ?? null,
      sample: {
        onlySqlite: report.onlySqlite.slice(0, SAMPLE_ROWS),
        onlyPostgres: report.onlyPostgres.slice(0, SAMPLE_ROWS),
      },
    })),
  }
}

const spend = (row: ViewRow | undefined): Spend | null =>
  row ? { sessions: Number(row.sessions), costUsd: Number(row.cost_usd) } : null

function costsSection(day: string, views: ViewReport[]): CostsSection {
  const kept = views.find((report) => report.view === SPEND_VIEW)?.kept
  if (!kept) {
    return { day, clean: false, note: `${SPEND_VIEW} was not compared row by row`, lines: [] }
  }
  const kinds = [...new Set([...kept.sqlite, ...kept.postgres].map((row) => String(row.kind)))]
    .sort()
  const lines = kinds.map((kind) => {
    const old = spend(kept.sqlite.find((row) => row.kind === kind))
    const now = spend(kept.postgres.find((row) => row.kind === kind))
    return { kind, old, new: now, same: JSON.stringify(old) === JSON.stringify(now) }
  })
  return { day, clean: lines.every((line) => line.same), note: null, lines }
}

function queueSection(
  shadow: ReportInputs,
  holds: LoadHolds,
  releases: readonly ParityRelease[],
): QueueSection {
  const report = compareDay(shadow)
  const lines = classifyQueue(report, shadow.decisions, holds, releases)
  const unexplained = lines.filter((line) => !line.explained).length
  return {
    // A day the new engine decided nothing proves nothing.
    clean: report.window !== null && unexplained === 0,
    window: report.window,
    note: report.note,
    both: report.projects.reduce((sum, project) => sum + project.both.length, 0),
    oldStartsOutside: report.projects.reduce((sum, p) => sum + p.oldStartsOutside, 0),
    explained: lines.length - unexplained,
    unexplained,
    lines,
  }
}

/** The report for `inputs.day`. */
export function buildParity(inputs: ParityInputs): ParityReport {
  const data = dataSection(inputs.takenAt, inputs.views)
  const costs = costsSection(inputs.day, inputs.views)
  const queue = queueSection(inputs.shadow, inputs.holds, inputs.releases)
  const pushes = pushesSection(inputs.pushes)
  const redMain = redMainSection(inputs.redMain)
  const report = reportSection(inputs.report)
  const clean = data.clean && costs.clean && queue.clean && pushes.clean && redMain.clean &&
    report.clean
  return { day: inputs.day, clean, data, costs, queue, pushes, redMain, report }
}
