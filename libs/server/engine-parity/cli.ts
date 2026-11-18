/**
 * `engine:parity --day <yyyy-mm-dd> [--markdown]`: reads the views on both sides and one UTC day's
 * shadow, load hold, push, red-main and daily report inputs and every mirrored release, read only,
 * and answers the parity report (`parity.ts`) as the exit code and one JSON body, or as Markdown.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import type { SqliteDriver } from "@spy4x/server/db/sqlite"
import { compareViews, ENGINE_VIEWS, type ViewReport } from "@server/engine-mirror/compare.ts"
import type { ReportInputs } from "@server/engine-queue/shadow-report.ts"
import { DayArgs, type ReportOutcome } from "@server/engine-queue/shadow-report-cli.ts"
import type { LoadHolds, ParityRelease } from "./classify.ts"
import { buildParity, SPEND_VIEW } from "./parity.ts"
import { parityMarkdown } from "./markdown.ts"
import type { PushInputs } from "./pushes.ts"
import type { RedMainInputs } from "./red-main.ts"
import type { DigestInputs } from "./report.ts"

/**
 * Every dashboard view on both sides, in one snapshot each, keeping `v_daily_spend`'s rows of the
 * homelab's local day `day`. Throws when a query fails.
 */
export async function readViews(
  source: SqliteDriver,
  sql: postgres.Sql,
  day: string,
): Promise<ViewReport[]> {
  const result = await compareViews(source, sql, ENGINE_VIEWS, {
    [SPEND_VIEW]: (row) => row.day === day,
  })
  if (result.error) throw new Error(result.error)
  return result.output
}

/** What the command reads with. */
export interface ParityDeps {
  now: () => Date
  views: (day: string) => Promise<ViewReport[]>
  shadow: (day: string) => Promise<ReportInputs>
  holds: (day: string) => Promise<LoadHolds>
  releases: () => Promise<readonly ParityRelease[]>
  pushes: (day: string) => Promise<PushInputs>
  redMain: (day: string) => Promise<RedMainInputs>
  report: (day: string) => Promise<DigestInputs>
}

const USAGE = `usage: engine:parity --day <yyyy-mm-dd> [--markdown]`

/**
 * Answers the report for `--day`, whatever its verdict, with 0. A missing, impossible or extra
 * argument answers 2 and reads nothing; a failed read (either database away, an unreadable row)
 * answers 1.
 */
export async function main(args: readonly string[], deps: ParityDeps): Promise<ReportOutcome> {
  const parsed = DayArgs([...args])
  if (parsed instanceof type.errors) return { code: 2, body: { success: false, error: USAGE } }
  const day = parsed[parsed.indexOf(`--day`) + 1]
  try {
    const takenAt = deps.now()
    const report = buildParity({
      day,
      takenAt,
      views: await deps.views(day),
      shadow: await deps.shadow(day),
      holds: await deps.holds(day),
      releases: await deps.releases(),
      pushes: await deps.pushes(day),
      redMain: await deps.redMain(day),
      report: await deps.report(day),
    })
    return {
      code: 0,
      body: { success: true, output: report },
      ...(parsed.includes(`--markdown`) ? { markdown: parityMarkdown(report) } : {}),
    }
  } catch (error) {
    return { code: 1, body: { success: false, error: (error as Error).message } }
  }
}
