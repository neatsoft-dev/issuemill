/**
 * The parity report as Markdown for a GitHub comment (docs/engine-parity.md).
 *
 * @module
 */
import { causeText, type QueueLine } from "./classify.ts"
import {
  type CostLine,
  type ParityReport,
  SAMPLE_ROWS,
  type Spend,
  type ViewLine,
} from "./parity.ts"
import type { PushesSection } from "./pushes.ts"
import type { RedMainSection } from "./red-main.ts"
import type { DigestLine, ReportSection } from "./report.ts"

/** A longer cell is cut here, so one huge value cannot swamp the comment. */
export const CELL_CHARS = 300

/**
 * What GitHub would link on posting: `@user`, `@org/team` (a ping) and `owner/repo#n` (a
 * "mentioned" event on the issue).
 */
const MENTION = /@[\w-]+(?:\/[\w.-]+(?:#\d+)?)?|[\w.-]+\/[\w.-]+#\d+/g

/**
 * `text` safe in a table cell: one line, at most {@link CELL_CHARS} characters, backslashes, pipes
 * and backticks escaped and `<` written as an entity, so a value cannot close the table, open an
 * HTML tag or a code span. Mentions and issue references become code spans, so posting the report
 * pings nobody and mentions no issue.
 */
function cell(text: string | null): string {
  const flat = (text ?? `–`).replaceAll(`\n`, ` `)
  const cut = flat.length > CELL_CHARS ? `${flat.slice(0, CELL_CHARS)}…` : flat
  return cut.replaceAll(`\\`, `\\\\`).replaceAll(`|`, `\\|`).replaceAll("`", "\\`")
    .replaceAll(`<`, `&lt;`).replace(MENTION, (ref) => `\`${ref}\``)
}

const row = (cells: (string | null)[]) => `| ${cells.map(cell).join(` | `)} |`
const verdict = (clean: boolean) => clean ? `clean` : `differs`

function viewLines(views: ViewLine[]): string[] {
  const out = [
    row([`View`, `SQLite rows`, `Postgres rows`, `Only in SQLite`, `Only in Postgres`]),
    `| --- | --- | --- | --- | --- |`,
    ...views.map((view) =>
      row([
        view.view,
        String(view.sqlite),
        String(view.postgres),
        view.columns ? `columns differ` : String(view.onlySqlite),
        view.columns ? `columns differ` : String(view.onlyPostgres),
      ])
    ),
    ``,
  ]
  for (const view of views) {
    if (view.columns) {
      out.push(
        `**${view.view}:** SQLite has ${view.columns.sqlite.join(`, `)}; Postgres has ` +
          `${view.columns.postgres.join(`, `)}. Its rows were not compared.`,
        ``,
      )
    }
    const shown = [
      ...view.sample.onlySqlite.map((r) => [`SQLite`, JSON.stringify(r)]),
      ...view.sample.onlyPostgres.map((r) => [`Postgres`, JSON.stringify(r)]),
    ]
    if (!shown.length) continue
    out.push(
      `<details><summary>${view.view}: rows only one side has (first ${shown.length})</summary>`,
      ``,
      row([`Side`, `Row`]),
      `| --- | --- |`,
      ...shown.map(row),
      ``,
      `</details>`,
      ``,
    )
  }
  return out
}

const money = (spend: Spend | null) => spend ? `$${spend.costUsd.toFixed(2)}` : null
const sessions = (spend: Spend | null) => spend ? String(spend.sessions) : null

function costLines(lines: CostLine[]): string[] {
  if (!lines.length) return [`No spend on either side that day.`, ``]
  return [
    row([`Kind`, `Old sessions`, `New sessions`, `Old cost`, `New cost`, `Same`]),
    `| --- | --- | --- | --- | --- | --- |`,
    ...lines.map((line) =>
      row([
        line.kind,
        sessions(line.old),
        sessions(line.new),
        money(line.old),
        money(line.new),
        line.same ? `yes` : `no`,
      ])
    ),
    ``,
  ]
}

function queueTable(title: string, lines: QueueLine[]): string[] {
  const out = [`### ${title} (${lines.length})`, ``]
  if (!lines.length) return [...out, `None.`, ``]
  return [
    ...out,
    row([`Project`, `Issue`, `Only`, `At`, `Cause`, `New engine's reason`, `Old engine's reason`]),
    `| --- | --- | --- | --- | --- | --- | --- |`,
    ...lines.map((line) =>
      row([
        line.project,
        line.issue,
        line.only,
        line.only === `old` ? line.oldAt : line.newAt,
        causeText(line),
        line.newReason,
        line.oldReason,
      ])
    ),
    ``,
  ]
}

function pushLines(pushes: PushesSection): string[] {
  const out = [
    `Pushes both engines sent: ${pushes.matched}; ${pushes.explained} differences explained, ` +
    `${pushes.unexplained} not.`,
    ``,
    row([`Kind`, `Old`, `New`]),
    `| --- | --- | --- |`,
    ...pushes.kinds.map((kind) => row([kind.kind, String(kind.old), String(kind.new)])),
    ``,
  ]
  if (!pushes.lines.length) return [...out, `No differences.`, ``]
  return [
    ...out,
    row([`At`, `Only`, `Kind`, `Title`, `Explained`, `Cause`]),
    `| --- | --- | --- | --- | --- | --- |`,
    ...pushes.lines.map((line) =>
      row([
        line.at,
        line.only,
        line.kind,
        line.title,
        line.explained ? `yes` : `no`,
        line.cause,
      ])
    ),
    ``,
  ]
}

function redMainLines(section: RedMainSection): string[] {
  const out = [
    `PRs the new engine held that day: ${section.held}. Merges of held PRs: ${section.agreed} ` +
    `agreed, ${section.explained} explained, ${section.unexplained} not.`,
    ``,
  ]
  if (!section.lines.length) return out
  return [
    ...out,
    row([`PR`, `Merged`, `First hold`, `Last hold`, `Explained`, `Cause`]),
    `| --- | --- | --- | --- | --- | --- |`,
    ...section.lines.map((line) =>
      row([
        line.pr,
        line.mergedAt,
        line.firstHold,
        line.lastHold,
        line.explained ? `yes` : `no`,
        line.cause,
      ])
    ),
    ``,
  ]
}

/** `lines` as a table under `title`, at most {@link SAMPLE_ROWS} rows, the count always whole. */
function digestTable(title: string, lines: DigestLine[]): string[] {
  const out = [`#### ${title} (${lines.length})`, ``]
  if (!lines.length) return [...out, `None.`, ``]
  const shown = lines.slice(0, SAMPLE_ROWS)
  return [
    ...out,
    ...lines.length > shown.length ? [`The first ${shown.length}:`, ``] : [],
    row([`Section`, `Only`, `Line`, `Cause`]),
    `| --- | --- | --- | --- |`,
    ...shown.map((line) => row([line.section, line.only, line.text, line.cause])),
    ``,
  ]
}

function reportLines(report: ReportSection): string[] {
  if (report.note) return [report.note, ``]
  const out: string[] = []
  for (const digest of report.digests) {
    const bad = digest.lines.filter((line) => !line.explained)
    const good = digest.lines.filter((line) => line.explained)
    out.push(
      `### The report written at ${digest.at}`,
      ``,
      `Window from ${digest.since}. Lines both engines wrote: ${digest.matched}; ` +
        `${digest.explained} differences explained, ${digest.unexplained} not.`,
      ``,
      ...digestTable(`Unexplained`, bad),
      `<details><summary>Explained (${good.length})</summary>`,
      ``,
      ...digestTable(`Explained`, good),
      `</details>`,
      ``,
    )
  }
  return out
}

/**
 * The report as Markdown: the overall verdict, then data, costs, queue, pushes, red main and the
 * daily report with a verdict each.
 */
export function parityMarkdown(report: ParityReport): string {
  const { data, costs, queue, pushes, redMain, report: digests } = report
  const out = [
    `# Parity report for ${report.day} (UTC, 00:00 to 24:00)`,
    ``,
    `**Verdict: ${verdict(report.clean)}.** Data ${verdict(data.clean)}, costs ` +
    `${verdict(costs.clean)}, queue ${verdict(queue.clean)}, pushes ${verdict(pushes.clean)}, ` +
    `red main ${verdict(redMain.clean)}, report ${verdict(digests.clean)}.`,
    ``,
    `## Data: ${verdict(data.clean)}`,
    ``,
    `Every dashboard view, old SQLite against Postgres, snapshots taken at ${data.takenAt}.`,
    ``,
    ...viewLines(data.views),
    `## Costs: ${verdict(costs.clean)}`,
    ``,
    `\`v_daily_spend\` for ${costs.day}, the engine's day (ENGINE_TIME_ZONE).`,
    ``,
    ...costs.note ? [costs.note, ``] : costLines(costs.lines),
    `## Queue: ${verdict(queue.clean)}`,
    ``,
  ]
  if (!queue.window) out.push(queue.note ?? ``, ``)
  else {
    out.push(
      `Compared window: ${queue.window.from} to ${queue.window.to}. Both engines chose ` +
        `${queue.both}; ${queue.explained} differences explained, ${queue.unexplained} not. ` +
        `Old starts outside the window, not compared: ${queue.oldStartsOutside}.`,
      ``,
      ...queueTable(`Unexplained`, queue.lines.filter((line) => !line.explained)),
      ...queueTable(`Explained`, queue.lines.filter((line) => line.explained)),
    )
  }
  out.push(`## Pushes: ${verdict(pushes.clean)}`, ``, ...pushLines(pushes))
  out.push(`## Red main: ${verdict(redMain.clean)}`, ``, ...redMainLines(redMain))
  out.push(
    `## Report: ${verdict(digests.clean)}`,
    ``,
    `Each daily report the old engine wrote that day against the new engine's text of its window.`,
    ``,
    ...reportLines(digests),
  )
  return out.join(`\n`)
}
