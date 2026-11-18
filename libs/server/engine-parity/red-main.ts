/**
 * The red-main section of the parity report (docs/engine-parity.md, "Red main"): each PR the new
 * engine held that the old engine merged that UTC day, judged against when main went green. Pure:
 * what was read comes in, the section goes out.
 *
 * @module
 */
import { heldPr, releasedRepo } from "@server/engine-queue/red-main.ts"
import { dayEnd, dayStart } from "@server/engine-queue/shadow-report.ts"

/** How late the new engine may see a change of main: the mirror's 5 minutes and a 10-minute pass. */
export const HOLD_LAG_MS = 15 * 60_000

/** How long before the day holds and releases are read, for a streak the day inherits. */
export const LOOKBACK_MS = 24 * 60 * 60_000

/** A `tick_decisions` row, as far as this section reads it. */
export interface ReasonRow {
  at: Date
  reason: string
}

/** One PR the new engine held, with the time of each hold row. */
export interface HeldPr {
  /** `owner/repo#n`. */
  pr: string
  holds: Date[]
}

/** One `WouldRelease` row: main of `repo` went green. */
export interface Release {
  at: Date
  repo: string
}

/** When the old engine merged a held PR. */
export interface Merge {
  pr: string
  at: Date
}

/** What the section is built from: holds and releases from {@link LOOKBACK_MS} before the day. */
export interface RedMainInputs {
  day: string
  held: HeldPr[]
  releases: Release[]
  merges: Merge[]
}

/** One merge of a held PR the two engines did not plainly agree on. */
export interface RedMainLine {
  pr: string
  mergedAt: string
  firstHold: string
  lastHold: string
  explained: boolean
  /** Why, in plain words. */
  cause: string
}

/** The merges of held PRs that day. */
export interface RedMainSection {
  /** Clean when no merge is unexplained; a day with no holds is clean. */
  clean: boolean
  /** PRs with a hold row inside the day. */
  held: number
  /** Merges of the day that went against no hold. */
  agreed: number
  explained: number
  unexplained: number
  lines: RedMainLine[]
}

/** The PR of each readable hold reason with its times; any other reason is skipped. */
export function heldPrs(rows: readonly ReasonRow[]): HeldPr[] {
  const held = new Map<string, Date[]>()
  for (const { at, reason } of rows) {
    const pr = heldPr(reason)
    if (pr === null) continue
    const holds = held.get(pr)
    if (holds) holds.push(at)
    else held.set(pr, [at])
  }
  return [...held].map(([pr, holds]) => ({ pr, holds }))
}

/** The repository of each readable release reason; any other reason is skipped. */
export const releases = (rows: readonly ReasonRow[]): Release[] =>
  rows.flatMap(({ at, reason }) => {
    const repo = releasedRepo(reason)
    return repo === null ? [] : [{ at, repo }]
  })

/** The `engine_pr_stats.url` of `owner/repo#n`. */
export const prUrl = (pr: string) => `https://github.com/${pr.replace(`#`, `/pull/`)}`

/** Why a merge is listed, or `null` when the engines agree. See the table in the doc. */
function judge(
  merged: number,
  holds: readonly number[],
  green: readonly number[],
): Pick<RedMainLine, `explained` | `cause`> | null {
  const prior = holds.findLast((at) => at <= merged)
  if (prior === undefined) {
    const next = holds.find((at) => at > merged)
    if (next === undefined || next - merged > HOLD_LAG_MS) return null
    return { explained: true, cause: `merged just before the new engine saw the red main` }
  }
  const end = green.find((at) => at > prior)
  if (end !== undefined && end <= merged) return null
  if (end !== undefined && end <= merged + HOLD_LAG_MS) {
    return { explained: true, cause: `the old engine saw green first; the mirror lags` }
  }
  return { explained: false, cause: `merged while the new engine held it` }
}

const iso = (ms: number) => new Date(ms).toISOString()
const sorted = (times: readonly Date[]) => times.map((at) => at.getTime()).sort((a, b) => a - b)

/** The red-main section for `inputs.day`. Only merges inside that UTC day are judged. */
export function redMainSection(inputs: RedMainInputs): RedMainSection {
  const from = dayStart(inputs.day).getTime()
  const to = dayEnd(inputs.day).getTime()
  const inDay = (ms: number) => ms >= from && ms < to
  const mergedAt = new Map(inputs.merges.map((merge) => [merge.pr, merge.at.getTime()]))
  let agreed = 0
  const lines: RedMainLine[] = []
  for (const { pr, holds } of inputs.held) {
    const merged = mergedAt.get(pr)
    if (merged === undefined || !inDay(merged)) continue
    const repo = pr.split(`#`)[0]
    const green = inputs.releases.filter((release) => release.repo === repo)
    const times = sorted(holds)
    const verdict = judge(merged, times, sorted(green.map((release) => release.at)))
    if (!verdict) {
      agreed++
      continue
    }
    lines.push({
      pr,
      mergedAt: iso(merged),
      firstHold: iso(times[0]),
      lastHold: iso(times[times.length - 1]),
      ...verdict,
    })
  }
  lines.sort((a, b) => a.mergedAt.localeCompare(b.mergedAt) || a.pr.localeCompare(b.pr))
  const unexplained = lines.filter((line) => !line.explained).length
  return {
    clean: unexplained === 0,
    held: inputs.held.filter(({ holds }) => holds.some((at) => inDay(at.getTime()))).length,
    agreed,
    explained: lines.length - unexplained,
    unexplained,
    lines,
  }
}
