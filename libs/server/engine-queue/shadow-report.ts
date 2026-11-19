/**
 * The shadow report (docs/engine-shadow-report.md): for one UTC day, which
 * issues the new engine's shadow tick would have started and which ones the old engine started,
 * per project, each with both engines' reasons. Pure: the rows come in, the report goes out.
 *
 * @module
 */
import { KINDS } from "./cli.ts"
import { GATE_SOURCE } from "./gate-sweep.ts"
import { CONTINUE_KINDS, DecisionKind, START_KINDS } from "./queue.ts"
import { type NoSlot, noSlotIn } from "./room.ts"

/** A new decision this long after the old start of the same issue still counts as both. */
export const MATCH_SLACK_MS = 10 * 60_000
const DAY_MS = 24 * 60 * 60_000

/** One `tick_decisions` row. */
export interface DecisionRow {
  tickId: string
  at: Date
  project: string | null
  issue: string | null
  kind: DecisionKind
  reason: string
  rank: number | null
  waitsOn: string[]
}

/** One lead run of the old engine's tick (`engine_runs` named `tick`), its project resolved. */
export interface OldRun {
  issue: string
  project: string
  startedAt: Date
  endedAt: Date | null
  status: string
}

/** One `engine_queue` row of the old engine, as it stands now. */
export interface OldQueueEntry {
  issue: string
  source: string
  rank: number
  status: string
  /** Whether the row has pending merges: the old engine merges their PRs in code, without a run. */
  merging: boolean
}

/**
 * What the report reads for `day`: that day's decisions; the old `tick` runs, started before the
 * day ends, of every issue either engine chose; and the old queue's entries for those issues.
 */
export interface ReportInputs {
  day: string
  decisions: DecisionRow[]
  runs: OldRun[]
  queue: OldQueueEntry[]
}

/** The decision row a line's `newReason` names, as data, for a reader that classifies the line. */
export interface DecisionRef {
  tickId: string
  /** ISO. */
  at: string
  project: string | null
  kind: DecisionKind
  rank: number | null
  /** Why the row's run had no lead slot, when its reason is exactly such a reason (`noSlotIn`). */
  noSlot: NoSlot | null
}

/** {@link DecisionRef} of `row`. */
export const decisionRef = (row: DecisionRow): DecisionRef => ({
  tickId: row.tickId,
  at: row.at.toISOString(),
  project: row.project,
  kind: row.kind,
  rank: row.rank,
  noSlot: noSlotIn(row.reason, row.project),
})

/** One issue in a bucket. */
export interface ReportLine {
  issue: string
  /** When the new engine first chose it, ISO, or `null`. */
  newAt: string | null
  /** When the old engine first started it, ISO, or `null`. */
  oldAt: string | null
  /** How often the old engine started it in the window. */
  oldStarts: number
  /** Every time the old engine started it in the window, ISO, earliest first; `[]` for only-new. */
  oldStartedAt: string[]
  /** The new engine's reason: its choice, else its latest decision on the issue. */
  newReason: string
  /** The old engine's reason: its queue entry, and what it did with the issue before. */
  oldReason: string
  /** Only-old lines: the row `newReason` names, or `null` when it says `no decision row`. */
  newDecision?: DecisionRef | null
  /** Only-new lines: since when the old engine ran the issue when the new one chose it, ISO. */
  oldRunningSince?: string | null
  /** Only-new lines: the new engine's choice is a gate-sweep start. */
  newGateSweep?: boolean
  /**
   * Only-new lines: the new engine's choice is a gate-sweep start and the old queue row has pending
   * merges or is `done`, so the old engine merges the PR in code, without a run.
   */
  oldMergedInCode?: boolean
}

/** One project's buckets. */
export interface ProjectReport {
  project: string
  both: ReportLine[]
  onlyNew: ReportLine[]
  onlyOld: ReportLine[]
  /** The old engine's starts that day outside the window, which the report does not compare. */
  oldStartsOutside: number
}

/** The whole report. */
export interface Report {
  /** `yyyy-mm-dd`, a UTC day from 00:00 to 24:00. */
  day: string
  /** From the day's first tick decision to its last, ISO; `null` for a day with none. */
  window: { from: string; to: string } | null
  note: string | null
  projects: ProjectReport[]
}

/** The start of `day`, 00:00 UTC. */
export const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`)
/** The end of `day`, 24:00 UTC. */
export const dayEnd = (day: string) => new Date(dayStart(day).getTime() + DAY_MS)

const CHOICES = [...START_KINDS, ...CONTINUE_KINDS]

/** `would_start, rank 3: next in the queue …`, with what a waiting row waits on. */
function decisionText(row: DecisionRow): string {
  const rank = row.rank === null ? `` : `, rank ${row.rank}`
  const waits = row.waitsOn.length ? ` (waits on ${row.waitsOn.join(`, `)})` : ``
  return `${KINDS[row.kind]}${rank}: ${row.reason}${waits}`
}

/**
 * Compares the two engines' choices over `inputs.day`, inside the window from the day's first tick
 * decision to its last. An issue the new engine chose (a `would_start`, `start` or `would_continue` row,
 * deduplicated by issue) and the old engine started in the window, or up to
 * {@link MATCH_SLACK_MS} before the new engine first chose it, is in `both`.
 */
export function compareDay(inputs: ReportInputs): Report {
  const { day, decisions } = inputs
  const start = dayStart(day).getTime()
  const end = dayEnd(day).getTime()
  const rows = [...decisions].sort((a, b) => a.at.getTime() - b.at.getTime())
  if (!rows.length) {
    return { day, window: null, note: `no tick decisions on ${day} (UTC)`, projects: [] }
  }
  const from = rows[0].at.getTime()
  const to = rows[rows.length - 1].at.getTime()
  const chosen = new Map<string, DecisionRow>()
  for (const row of rows) {
    if (row.issue && CHOICES.includes(row.kind) && !chosen.has(row.issue)) {
      chosen.set(row.issue, row)
    }
  }
  const runs = [...inputs.runs].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
  const counted = (run: OldRun) => {
    const at = run.startedAt.getTime()
    if (at >= from && at <= to) return true
    const pick = chosen.get(run.issue)
    return !!pick && at < from && at >= pick.at.getTime() - MATCH_SLACK_MS
  }
  const old = new Map<string, OldRun[]>()
  const outside = new Map<string, number>()
  for (const run of runs) {
    if (counted(run)) old.set(run.issue, [...old.get(run.issue) ?? [], run])
    else if (run.startedAt.getTime() >= start && run.startedAt.getTime() < end) {
      outside.set(run.project, (outside.get(run.project) ?? 0) + 1)
    }
  }
  const queue = new Map(inputs.queue.map((entry) => [entry.issue, entry]))
  const oldReason = (issue: string, at: number) => {
    const entry = queue.get(issue)
    const parts = [
      entry
        ? `old queue: ${entry.source}, rank ${entry.rank}, ${entry.status}` +
          (entry.merging ? `, merges pending` : ``)
        : `not in the old queue`,
    ]
    const before = runs.filter((run) => run.issue === issue && run.startedAt.getTime() < at).at(-1)
    if (before?.status === `parked`) parts.push(`after a parked run`)
    return parts
  }
  const running = (issue: string, at: number) =>
    runs.find((run) =>
      run.issue === issue && run.startedAt.getTime() <= at &&
      (run.endedAt === null || run.endedAt.getTime() > at)
    )
  /** The issue's latest row at or before `at`, else a `stopped` row of the tick before it. */
  const newDecision = (issue: string, project: string, at: number) => {
    const last = rows.filter((row) => row.issue === issue && row.at.getTime() <= at).at(-1)
    if (last) return last
    const tick = rows.filter((row) => row.at.getTime() <= at).at(-1)?.tickId
    return rows.find((row) =>
      row.tickId === tick && row.kind === DecisionKind.Stopped &&
      (row.project === null || row.project === project)
    ) ?? null
  }
  const projects = new Map<string, ProjectReport>()
  const of = (project: string) => {
    const report = projects.get(project) ??
      { project, both: [], onlyNew: [], onlyOld: [], oldStartsOutside: 0 }
    projects.set(project, report)
    return report
  }
  for (const [issue, pick] of chosen) {
    const starts = old.get(issue)
    const at = pick.at.getTime()
    if (starts) {
      of(pick.project ?? starts[0].project).both.push({
        issue,
        newAt: pick.at.toISOString(),
        oldAt: starts[0].startedAt.toISOString(),
        oldStarts: starts.length,
        oldStartedAt: starts.map((run) => run.startedAt.toISOString()),
        newReason: decisionText(pick),
        oldReason: oldReason(issue, starts[0].startedAt.getTime()).join(`; `),
      })
      continue
    }
    const run = running(issue, at)
    const entry = queue.get(issue)
    const gateSweep = pick.reason.startsWith(GATE_SOURCE)
    of(pick.project ?? run?.project ?? `other`).onlyNew.push({
      issue,
      newAt: pick.at.toISOString(),
      oldAt: null,
      oldStarts: 0,
      oldStartedAt: [],
      newReason: decisionText(pick),
      oldReason: [
        ...oldReason(issue, at),
        run
          ? `already running in the old engine since ${run.startedAt.toISOString()}`
          : `not running in the old engine`,
      ].join(`; `),
      oldRunningSince: run ? run.startedAt.toISOString() : null,
      newGateSweep: gateSweep,
      oldMergedInCode: gateSweep && (!!entry?.merging || entry?.status === `done`),
    })
  }
  for (const [issue, starts] of old) {
    if (chosen.has(issue)) continue
    const first = starts[0]
    const at = first.startedAt.getTime()
    const decision = newDecision(issue, first.project, at)
    of(first.project).onlyOld.push({
      issue,
      newAt: null,
      oldAt: first.startedAt.toISOString(),
      oldStarts: starts.length,
      oldStartedAt: starts.map((run) => run.startedAt.toISOString()),
      newReason: decision
        ? `${decisionText(decision)} (row at ${decision.at.toISOString()})`
        : `no decision row`,
      oldReason: oldReason(issue, at).join(`; `),
      newDecision: decision && decisionRef(decision),
    })
  }
  for (const [project, count] of outside) of(project).oldStartsOutside = count
  return {
    day,
    window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
    note: null,
    projects: [...projects.values()].sort((a, b) => a.project.localeCompare(b.project)),
  }
}

const cell = (text: string | null) => (text ?? `–`).replaceAll(`|`, `\\|`).replaceAll(`\n`, ` `)

/** The report as Markdown for a GitHub comment: one section per project, a table per bucket. */
export function reportMarkdown(report: Report): string {
  const out = [`# Shadow report for ${report.day} (UTC, 00:00 to 24:00)`, ``]
  if (!report.window) return [...out, report.note ?? ``, ``].join(`\n`)
  out.push(`Compared window: ${report.window.from} to ${report.window.to}.`, ``)
  const buckets = [
    [`both`, `Both engines chose`],
    [`onlyNew`, `Only the new engine chose`],
    [`onlyOld`, `Only the old engine started`],
  ] as const
  for (const project of report.projects) {
    out.push(`## ${project.project}`, ``)
    out.push(`Old starts outside the window, not compared: ${project.oldStartsOutside}.`, ``)
    for (const [key, title] of buckets) {
      const lines = project[key]
      out.push(`### ${title} (${lines.length})`, ``)
      if (!lines.length) {
        out.push(`None.`, ``)
        continue
      }
      out.push(
        `| Issue | New engine at | Old engine at | Old starts | New engine's reason | Old engine's reason |`,
        `| --- | --- | --- | --- | --- | --- |`,
      )
      for (const line of lines) {
        const cells = [line.issue, line.newAt, line.oldAt, String(line.oldStarts), line.newReason]
        out.push(`| ${[...cells, line.oldReason].map(cell).join(` | `)} |`)
      }
      out.push(``)
    }
  }
  return out.join(`\n`)
}
