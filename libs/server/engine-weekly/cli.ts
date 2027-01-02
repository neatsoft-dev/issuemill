/**
 * CLI logic for `deno task engine:weekly [--dry-run] [--no-push]`.
 *
 * @module
 */
import type { EnvReader } from "@spy4x/platform/server/process"
import type { WeeklyCheckTimeProject, WeeklyShippedProject } from "@domain/engine"
import type { Pusher } from "@server/engine-pushes/+lib.ts"
import {
  type IdeaHistoryEntry,
  type SelectedWeeklyIdea,
  selectWeeklyIdeas,
  type WeeklyIdeaCandidate,
} from "./ideas.ts"
import { formatWeeklyPush, weeklyLink } from "./push.ts"
import type { StoreWeeklyMessageInput, StoreWeeklyMessageResult } from "./store.ts"
import { previousWeekBounds, type WeekBounds } from "./window.ts"

/** Dependencies injected into {@link weeklyCli}. */
export interface WeeklyCliDeps {
  now(): Date
  ownerLogin(): string
  env: EnvReader
  timeZone?: string
  readShipped(since: Date, until: Date): Promise<WeeklyShippedProject[]>
  readCheckTimes?(bounds: WeekBounds): Promise<WeeklyCheckTimeProject[]>
  readCandidates(): Promise<WeeklyIdeaCandidate[]>
  readHistory(): Promise<Map<string, IdeaHistoryEntry>>
  store(input: StoreWeeklyMessageInput): Promise<StoreWeeklyMessageResult>
  markPushed(id: string, at: Date): Promise<void>
  push: Pusher
}

/** Result returned by {@link weeklyCli}. */
export interface WeeklyCliOutcome {
  code: number
  text: string
}

function formatCheckTimeLine(row: WeeklyCheckTimeProject): string {
  if (row.status === `not_measured`) {
    return `  check ${row.project}: not measured${row.error ? ` (${row.error})` : ``}`
  }
  if (row.status === `no_runs`) {
    return `  check ${row.project}: no PR runs`
  }
  const min = (ms: number | null) => `${((ms ?? 0) / 60_000).toFixed(1)} min`
  const vs = row.baselineMedianMs !== null && row.deltaMs !== null && row.deltaPct !== null
    ? `${row.deltaMs >= 0 ? `+` : ``}${min(row.deltaMs)} (${
      row.deltaPct >= 0 ? `+` : ``
    }${row.deltaPct}%)`
    : `no baseline`
  const grew = row.grewMost ? `, grew most: ${row.grewMost.job} +${min(row.grewMost.deltaMs)}` : ``
  const flag = row.slower ? ` [slower]` : ``
  return `  check ${row.project}: median ${min(row.medianMs)}, p90 ${min(row.p90Ms)}, wait ${
    min(row.waitMs)
  }, vs 4-wk low ${vs}${flag}${grew}`
}

function summarize(
  weekStart: string,
  weekEnd: string,
  shipped: readonly WeeklyShippedProject[],
  ideaCount: number,
  ideas: readonly SelectedWeeklyIdea[] = [],
  checkTimes: readonly WeeklyCheckTimeProject[] = [],
): string {
  const shippedTotal = shipped.reduce(
    (sum, project) => sum + project.features.length + project.otherCount,
    0,
  )
  const lines = [
    `Weekly message ${weekStart}..${weekEnd}: ${shippedTotal} shipped across ${shipped.length} projects, ${ideaCount} ideas selected.`,
  ]
  if (checkTimes.length > 0) {
    lines.push(`Check times:`)
    for (const row of checkTimes) lines.push(formatCheckTimeLine(row))
  }
  for (const project of shipped) {
    lines.push(
      `  shipped ${project.project}: ${project.features.length} features, ${project.otherCount} other`,
    )
  }
  for (const idea of ideas) {
    lines.push(
      `  idea [${idea.position}] ${idea.project} ${idea.issue} (${idea.priority}): ${idea.title}`,
    )
  }
  return lines.join(`\n`)
}

/** Runs `engine:weekly` with `--dry-run` and `--no-push` flags. Unknown flags exit with code 2. */
export async function weeklyCli(
  args: readonly string[],
  deps: WeeklyCliDeps,
): Promise<WeeklyCliOutcome> {
  let dryRun = false
  let noPush = false
  for (const arg of args) {
    if (arg === `--dry-run`) dryRun = true
    else if (arg === `--no-push`) noPush = true
    else {
      return {
        code: 2,
        text: `Unknown flag: ${arg}\nUsage: engine:weekly [--dry-run] [--no-push]`,
      }
    }
  }

  const now = deps.now()
  const bounds = previousWeekBounds(now, deps.timeZone)
  const [shipped, candidates, history, checkTimes] = await Promise.all([
    deps.readShipped(bounds.since, bounds.until),
    deps.readCandidates(),
    deps.readHistory(),
    deps.readCheckTimes ? deps.readCheckTimes(bounds) : Promise.resolve([]),
  ])
  const ideas = selectWeeklyIdeas(candidates, history, {
    ownerLogin: deps.ownerLogin(),
    now,
  })
  const header = summarize(
    bounds.weekStart,
    bounds.weekEnd,
    shipped,
    ideas.length,
    ideas,
    checkTimes,
  )

  if (dryRun) {
    return { code: 0, text: `${header}\nDry run: nothing stored or pushed.` }
  }

  const stored = await deps.store({ bounds, shipped, checkTimes, ideas, now })
  const reportShipped = stored.created ? shipped : stored.shipped
  const reportCheckTimes = stored.created ? checkTimes : stored.checkTimes
  const reportIdeaCount = stored.created ? ideas.length : stored.ideaCount
  const reportHeader = stored.created ? header : summarize(
    bounds.weekStart,
    bounds.weekEnd,
    reportShipped,
    reportIdeaCount,
    [],
    reportCheckTimes,
  )
  const statusLine = stored.created
    ? `Stored weekly message ${stored.id}.`
    : `Weekly message ${stored.id} already exists for ${bounds.weekStart}.`

  if (noPush) {
    return { code: 0, text: `${reportHeader}\n${statusLine}\nPush skipped (--no-push).` }
  }

  if (stored.pushedAt !== null) {
    return {
      code: 0,
      text:
        `${reportHeader}\n${statusLine}\nPush already sent at ${stored.pushedAt.toISOString()}.`,
    }
  }

  const link = weeklyLink(deps.env, stored.id)
  const outcome = await deps.push(
    formatWeeklyPush(reportShipped, reportIdeaCount, link, reportCheckTimes),
    null,
  )
  if (outcome.sent) {
    await deps.markPushed(stored.id, deps.now())
    return { code: 0, text: `${reportHeader}\n${statusLine}\nPush sent: ${outcome.detail}` }
  }
  return { code: 0, text: `${reportHeader}\n${statusLine}\nPush not sent: ${outcome.detail}` }
}
