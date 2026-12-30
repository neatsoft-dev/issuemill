/**
 * The daily report's text (docs/engine-report.md), ported from the old engine's `digestText` in
 * `src/agent-run.ts`: the same facts give the same text, byte for byte. Pure: no I/O.
 *
 * @module
 */

import {
  countOutcomes,
  followUpGroups,
  type FollowUpRun,
  followUpsLine,
  OUTCOME_WORDS,
  outcomesLine,
} from "./outcomes.ts"
import { OBSTACLES_MAX } from "./obstacles.ts"
import type { MergeWait } from "./merge-waits.ts"
import type { DocsTrouble } from "./docs-troubles.ts"
import type { DigestStretch } from "./standstills.ts"
import { install } from "@server/engine-settings/install.ts"
import type { Rename, SeedLag } from "@server/engine-queue/+lib.ts"

/** Run statuses that count as a failed attempt, as in the old engine. */
export const FAILED = [`failed`, `timeout`, `budget`, `turns`]

/** The longest run text one line quotes. */
export const QUOTE_MAX = 300

/** The longest note under a done issue: its run's first sentence. */
export const NOTE_MAX = 160

/** What the report reads of a run's structured answer; a missing field is `null`. */
export interface RunAnswer {
  summary: string | null
  prs: string[]
  goodNews: string | null
  needsOwner: string | null
  injection: string | null
}

/** One run of the window. */
export interface ReportRun {
  id: string
  name: string
  issue: string | null
  status: string
  /** A top-level lead run: no parent, and the lead mode. */
  lead: boolean
  /** Ended parked with a non-empty `merge` list in its raw result (see `isHanded`). */
  handed: boolean
  /** What the run was doing last, while it runs. */
  activity: string | null
  /** API-price estimate in millionths of a dollar. */
  costMicros: number | null
  /** `null` when the run left no answer, or one the report cannot read. */
  answer: RunAnswer | null
}

/** A merged issue, as the dashboard counts them (`v_goal_merged_issues`). */
export interface DoneItem {
  issue: string
  title: string
  /** The PRs its last run reported. */
  prs: string[]
  /** The summary its last run wrote, or `null`. */
  summary: string | null
  /** The queue issues, except dropped ones, that are blocked by this one. */
  dependents: string[]
}

/** A blocked queue issue and why, in its run's words. */
export interface BlockedItem {
  issue: string
  reason: string | null
  runId: string | null
}

/** A waiting queue issue: why, what it waits on, and the PRs its last run reported. */
export interface WaitingItem extends BlockedItem {
  waitsOn: string[]
  prs: string[]
}

/** One row of the Now page's "Needs you" list: a question, a blocked issue or another ask. */
export interface NeedsYouItem {
  /** An ask's kind (`decision`, `question`, `manual`, …), or `blocked` for a queue item. */
  kind: string
  issue: string | null
  title: string
  /** An ask's context or why the issue is blocked; empty for a decision. */
  reason: string
}

/** One kind of open lesson: how many, their total cost, and the newest one's text and run. */
export interface LessonKind {
  kind: string
  open: number
  minutes: number
  tokens: number
  detail: string
  runId: string | null
}

/** One slow tool call. */
export interface SlowStep {
  tool: string
  summary: string
  sec: number
}

/** An open `p1-tooling` issue. */
export interface Obstacle {
  issue: string
  title: string
}

/** What the report says, read from the mirror tables and `gh`. */
export interface Digest {
  since: Date
  runs: ReportRun[]
  /** Each run's notes of the window, oldest first, by run id. */
  notes: Map<string, string[]>
  done: DoneItem[]
  blocked: BlockedItem[]
  waiting: WaitingItem[]
  /** What waits unanswered on the owner when the report is made, oldest first, whatever the window. */
  needsYou: NeedsYouItem[]
  lessons: LessonKind[]
  slow: SlowStep[]
  /** Open `p1-tooling` issues in every repository of the owner's; `null` when gh could not list them. */
  obstacles: Obstacle[] | null
  /**
   * Per repository, the PRs merged in the window and their wait from passed gate to merge
   * (`readMergeWaits`); `null` when they could not be read, missing when not read or none.
   */
  mergeWaits?: MergeWait[] | null
  /** Latest scan in the window. Null means its status could not be read. */
  scan?: `none` | null | {
    week: string
    failed: boolean
    projects: { repo: string; scanned: boolean; failed: boolean; filed: number | null }[]
  }
  /** Elapsed hours by reason over seven days. A null repository marks a start delay. */
  weeklyIdle?: { repo: string | null; reason: string; hours: number }[]
  todayMicros: number
  /** The sum of the group limits in dollars (`readLimitsSum`). */
  limitsUsd: number
  paused: string | null
  /**
   * The ticks of the window that the load hold held, oldest first: the signal over its limit
   * (`cpu-pressure`, `ci-pending`, or `load` with no limit on rows from before the signals) and
   * how many finishing runs the tick still started.
   */
  loadHolds: { signal: string; value: number; limit: number | null; letThrough: number }[]
  /** The window's follow-up runs, in start order. */
  followUps: FollowUpRun[]
  /** Ids of the window's runs that parked on their deadline request. */
  parkedAtDeadline: string[]
  /** The memory checkout's state; `null` when git could not read it, missing when not read. */
  memory?: MemoryState | null
  /** A manual hold (empty reason or null if unreadable) takes priority over a timed stop. */
  deploys?: { manual: string | null } | { since: Date; why: string } | null
  /**
   * The red mains older than 3 hours, oldest first, each with since when and
   * how its fix stands (`readRedMains`); missing when not read or none.
   */
  redMains?: { since: Date; line: string }[]
  /**
   * The stretches of 3 hours or more in which a group started nothing, oldest first
   * (`readStretches`); missing when not read or none.
   */
  standstills?: DigestStretch[]
  /** The engine days with no retro, oldest first (`readMissedRetros`); missing when none. */
  missedRetros?: string[]
  /** The projects whose nightly docs check failed or is late (`readDocsTroubles`); missing when none. */
  docsTroubles?: DocsTrouble[]
  /**
   * Each app built on Seed with how many of Seed's commits it lacks, `null` when unread
   * (`readSeedLags`); missing when not read or none.
   */
  seedLags?: SeedLag[]
  /** The worktrees with no PR and no commit for 14 days, one line each; missing when not read. */
  worktrees?: string[]
  /**
   * One section per live group by name, then one for no group when it had a run or a merged
   * issue (`readGroupSections`); missing when not read.
   */
  groups?: GroupSection[]
}

/** One group's share of the window, for its section of the report. */
export interface GroupSection {
  /** The group's name; `null` for the projects and runs of no group. */
  name: string | null
  /** The window's runs of its projects. */
  runs: number
  /** The window's done queue issues of its projects. */
  merged: number
  /** What those runs cost, in millionths of a dollar; a run of unknown cost counts 0. */
  windowMicros: number
  /** Its spend today as its daily limit counts it, in millionths of a dollar; 0 for no group. */
  todayMicros: number
  /** Its daily limit in whole dollars; 0 for no group. */
  limitUsd: number
  /** Whether its spend today has reached its daily limit; false for no group. */
  held: boolean
}

/** The memory checkout's uncommitted changes and the commits it lacks from `origin/main`. */
export interface MemoryState {
  dirty: number
  behind: number
}

/**
 * The obstacle line for the memory checkout, naming only the counts above zero; `null` when it is
 * clean and current, or was not read. Names `ENGINE_MEMORY_DIR` when it points outside the default
 * `<codeRoot>/memory` folder.
 */
export function memoryLine(memory: MemoryState | null | undefined): string | null {
  if (memory === undefined) return null
  const { codeRoot, memoryDir } = install()
  const subject = memoryDir === `${codeRoot}/memory`
    ? `the memory checkout`
    : `the memory checkout ${memoryDir}`
  if (memory === null) return `${subject} could not be read`
  const { dirty, behind } = memory
  const parts = [
    dirty > 0 ? `has ${dirty} uncommitted ${dirty === 1 ? `change` : `changes`}` : null,
    behind > 0 ? `is ${behind} ${behind === 1 ? `commit` : `commits`} behind origin/main` : null,
  ].filter(Boolean)
  return parts.length > 0 ? `${subject} ${parts.join(` and `)}` : null
}

/** `$12.34` from millionths of a dollar; `$?` for an unknown cost. */
export function dollars(micros: number | null): string {
  return micros === null ? `$?` : `$${(micros / 1e6).toFixed(2)}`
}

/**
 * Text a run (or any agent) wrote, marked as its words and not the report's: on one line, cut to
 * {@link QUOTE_MAX} characters, in quotes, after the run id when there is one. A newline or quote
 * in it cannot start a fake line.
 */
export function quoted(id: string | null, text: string): string {
  const line = text.replace(/\s+/g, ` `).trim()
  const short = line.length > QUOTE_MAX ? `${line.slice(0, QUOTE_MAX - 1)}…` : line
  return id ? `run ${id} wrote ${JSON.stringify(short)}` : JSON.stringify(short)
}

/** A GitHub PR address as `owner/repo#n`; anything else quoted (see {@link quoted}). */
function prRef(url: string): string {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(url)
  return match ? `${match[1]}#${match[2]}` : quoted(null, url)
}

/** The goal metric, named and scaled as on the dashboard: merged issues per $100 spent. */
export function goalText(span: string, merged: number, micros: number): string {
  const value = merged === 0 || micros <= 0 ? `–` : (merged / (micros / 1e6) * 100).toFixed(1)
  return `Merged issues per $100, ${span}: ${value} (${merged} merged for ${dollars(micros)})`
}

/** A lesson kind's count and cost, as `3 open, 40 min, 5000 tokens`. */
function lessonCost(kind: LessonKind): string {
  return [
    `${kind.open} open`,
    kind.minutes ? `${kind.minutes} min` : null,
    kind.tokens ? `${kind.tokens} tokens` : null,
  ].filter(Boolean).join(`, `)
}

/** Done items grouped by repository, the repository with the most first, each in done order. */
function byRepo(done: DoneItem[]): [string, DoneItem[]][] {
  const groups = new Map<string, DoneItem[]>()
  for (const item of done) {
    const repo = item.issue.split(`#`)[0]
    groups.set(repo, [...(groups.get(repo) ?? []), item])
  }
  return [...groups].sort((a, b) => b[1].length - a[1].length)
}

/**
 * A run's summary as a short note under its done item: one line without links, its first sentence,
 * cut to {@link NOTE_MAX} characters. It stays indented, so it can never start a report line.
 */
export function firstSentence(text: string | null): string {
  const line = (text ?? ``).replace(/https?:\/\/\S+/g, ``).replaceAll(`${install().owner}/`, ``)
    .replace(/\s+/g, ` `).trim()
  const first = line.split(/(?<=[.!?])\s/)[0]
  return first.length > NOTE_MAX ? `${first.slice(0, NOTE_MAX - 1)}…` : first
}

/**
 * How the window's top-level lead runs ended, its follow-up runs by cause when there are any, and
 * the lead runs that ended at their deadline when there are any: `timeout`, or parked on the
 * deadline request.
 */
function outcomes(d: Digest): string[] {
  const leads = d.runs.filter((run) => run.lead)
  const out = [
    `Outcomes: ${outcomesLine(countOutcomes(leads.map((r) => r.handed ? `handed` : r.status)))}`,
  ]
  const groups = followUpGroups(d.followUps)
  if (groups.length > 0) out.push(`Follow-up runs: ${followUpsLine(groups)}`)
  const ended = leads.filter((run) =>
    run.status === `timeout` || run.status === `parked` && d.parkedAtDeadline.includes(run.id)
  )
  if (ended.length > 0) {
    const micros = ended.reduce((sum, run) => sum + (run.costMicros ?? 0), 0)
    out.push(
      `Deadline: ${ended.length} lead run${ended.length === 1 ? `` : `s`} ended at their ` +
        `deadline, ${dollars(micros)}`,
    )
  }
  return out
}

/**
 * The achievements: done issues under a header per repository, each with its run's first
 * sentence, then the runs' good news.
 */
function achievements(d: Digest): string[] {
  const out = [`Achievements`]
  for (const [repo, items] of byRepo(d.done)) {
    out.push(``, `${repo.slice(repo.indexOf(`/`) + 1)}:`)
    for (const item of items) {
      out.push(`#${item.issue.split(`#`)[1]} ${item.title}`)
      const note = firstSentence(item.summary)
      if (note) out.push(`  ${note}`)
    }
  }
  const good = d.runs.flatMap((run) =>
    run.answer?.goodNews ? [`- ${quoted(run.id, run.answer.goodNews)}`] : []
  )
  if (good.length > 0 && d.done.length > 0) out.push(``)
  out.push(...good)
  if (d.done.length === 0 && good.length === 0) out.push(`- none`)
  return out
}

/** Spend against the group limits' sum, the goal metric, and how the done issues count. */
function spend(d: Digest): string[] {
  const windowMicros = d.runs.reduce((sum, run) => sum + (run.costMicros ?? 0), 0)
  // With no group limit the sum is 0: "of $0" would read as a blown budget.
  const budget = d.limitsUsd > 0 ? ` of $${d.limitsUsd}` : ``
  const out = [
    `Spend: ${dollars(d.todayMicros)} today${budget}, ${
      dollars(windowMicros)
    } in the window, at API prices.`,
    goalText(`this window`, d.done.length, windowMicros),
  ]
  if (d.done.length > 0) {
    // A done issue that a queue issue waited on is a dependency, any other a feature.
    const features = d.done.filter((item) => item.dependents.length === 0).length
    out.push(
      `Done: ${d.done.length} issues: ${features} features, ${
        d.done.length - features
      } dependencies`,
    )
  }
  return out
}

/** Failed runs and blocked issues; empty when there are none. */
function failures(d: Digest): string[] {
  const failed = d.runs.filter((run) => FAILED.includes(run.status))
  if (failed.length === 0 && d.blocked.length === 0) return []
  const out = [``, `Failures`]
  for (const run of failed) {
    const what = [run.name, run.issue, run.status].filter(Boolean).join(` `)
    out.push(`- ${what}: ${run.answer?.summary ? quoted(run.id, run.answer.summary) : run.id}`)
  }
  for (const item of d.blocked) {
    out.push(
      `- blocked ${item.issue}: ${item.reason ? quoted(item.runId, item.reason) : `no reason`}`,
    )
  }
  return out
}

/** Waiting issues with their PRs and what they wait on; empty when there are none. */
function waiting(d: Digest): string[] {
  if (d.waiting.length === 0) return []
  const out = [``, `Waiting`]
  for (const item of d.waiting) {
    const parts = [
      item.prs.length > 0
        ? `${item.prs.length > 1 ? `PRs` : `PR`} ${item.prs.map(prRef).join(`, `)}`
        : null,
      item.waitsOn.length > 0 ? `waits on ${item.waitsOn.join(`, `)}` : null,
    ].filter(Boolean)
    const what = parts.length > 0 ? ` (${parts.join(`; `)})` : ``
    const reason = item.reason ? quoted(item.runId, item.reason) : `no reason`
    out.push(`- ${item.issue}${what}: ${reason}`)
  }
  return out
}

/**
 * The open `p1-tooling` issues, the first {@link OBSTACLES_MAX} and a line when there are more,
 * or that they could not be read, then the memory checkout's line, then each worktree with no PR
 * left idle; empty when there is none.
 */
function obstacles(d: Digest): string[] {
  const memory = memoryLine(d.memory)
  const cut = (d.obstacles?.length ?? 0) > OBSTACLES_MAX
  const lines = [
    ...d.obstacles === null
      ? [`- the open p1-tooling issues could not be read`]
      : d.obstacles.slice(0, OBSTACLES_MAX).map((o) => `- ${o.issue} ${quoted(null, o.title)}`),
    ...cut
      ? [
        `- more than ${OBSTACLES_MAX} open p1-tooling issues; only the first ${OBSTACLES_MAX} are listed`,
      ]
      : [],
    ...memory ? [`- ${memory}`] : [],
    ...(d.worktrees ?? []).map((line) => `- ${line}`),
  ]
  return lines.length > 0 ? [``, `Obstacles`, ...lines] : []
}

/** One line per app built on Seed with how far it is behind, or nothing when none was read. */
function seedLags(d: Digest): string[] {
  const behind = (n: number | null) =>
    n === null ? `could not be read` : n === 0 ? `up to date` : `${n} commit${n === 1 ? `` : `s`}`
  const lines = (d.seedLags ?? []).map((lag) => `- ${lag.repo}: ${behind(lag.behind)}`)
  return lines.length > 0 ? [``, `Behind Seed`, ...lines] : []
}

/** How the window's last load hold reads in the digest, as the old engine words it. */
export function lastHoldText(last: Digest[`loadHolds`][number]): string {
  if (last.signal === `cpu-pressure`) {
    return `the last on CPU pressure ${last.value}% over ${last.limit}%`
  }
  if (last.signal === `ci-pending`) {
    return `the last on CI backlog ${last.value} pending over ${last.limit}`
  }
  return `the last at load ${last.value}`
}

/** Load holds, lesson kinds and slow steps; empty when there are none. */
function bottlenecks(d: Digest): string[] {
  if (d.lessons.length === 0 && d.slow.length === 0 && d.loadHolds.length === 0) return []
  const out = [``, `Bottlenecks`]
  const last = d.loadHolds.at(-1)
  if (last) {
    const through = d.loadHolds.reduce((sum, hold) => sum + hold.letThrough, 0)
    out.push(
      `- load hold: ${d.loadHolds.length} tick(s) held new work and let ${through} repair or ` +
        `finishing run(s) through, ${lastHoldText(last)}`,
    )
  }
  for (const lesson of d.lessons) {
    out.push(`- ${lesson.kind} (${lessonCost(lesson)}): ${quoted(lesson.runId, lesson.detail)}`)
  }
  for (const step of d.slow) {
    out.push(
      `- slow ${step.tool} ${step.sec}s${step.summary ? `: ${quoted(null, step.summary)}` : ``}`,
    )
  }
  return out
}

/** A retry marker can mean either a failed stage or one still running. */
function scanLines(scan: Digest[`scan`]): string[] {
  if (scan === undefined) return []
  if (scan === null) return [``, `Weekly scan: unavailable`]
  if (scan === `none`) return [``, `Weekly scan: no scan in this period`]
  const failure = `failed or incomplete`
  const title = scan.failed ? `Weekly scan: ${failure}` : `Weekly scan`
  return [
    ``,
    `${title} · issues filed in week ${scan.week}`,
    ...scan.projects.map(({ repo, failed, scanned, filed }) => {
      const result = failed ? failure : scanned ? `succeeded` : `no changes`
      return `- ${repo}: ${result} · ${filed === null ? `count unknown` : `${filed} filed`}`
    }),
  ]
}

/** Start delays and merge waits can occupy the same time, so never add them together. */
function weeklyIdle(d: Digest): string[] {
  if (!d.weeklyIdle?.length) return []
  const starts: string[] = []
  const merges: string[] = []
  for (const { repo, reason, hours } of d.weeklyIdle) {
    const line = `${reason}: ${hours < 0.01 ? `<0.01` : hours.toFixed(2)} h`
    if (repo === null) starts.push(`- ${line}`)
    else merges.push(`- ${repo} · ${line}`)
  }
  return [
    ``,
    `Idle hours over the past 7 days (waits can overlap)`,
    ...starts.length ? [`Start delays`, ...starts] : [],
    ...merges.length ? [`Merge waits by repository`, ...merges] : [],
  ]
}

/** A wait as the report prints it: whole minutes under an hour, from there hours. */
function waited(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  return minutes < 60 ? `${minutes} min` : `${(minutes / 60).toFixed(1)} h`
}

/** Each repository's merged PRs and their wait from passed gate to merge, when any merged. */
function mergeWaits(d: Digest): string[] {
  const lines = d.mergeWaits === null
    ? [`- the merged pull requests could not be read`]
    : (d.mergeWaits ?? []).map(({ repo, merged, gated, medianMs, p90Ms }) => {
      if (medianMs === null || p90Ms === null) {
        return `- ${repo}: ${merged} merged, none with a passed gate`
      }
      const some = gated < merged ? `${gated} with a passed gate, ` : ``
      return `- ${repo}: ${merged} merged, ${some}median ${waited(medianMs)}, ` +
        `90th percentile ${waited(p90Ms)}`
    })
  return lines.length > 0 ? [``, `Wait from passed gate to merge`, ...lines] : []
}

/** A time as the report prints it, such as `2026-12-21 13:04 UTC`. */
function minute(at: Date): string {
  return `${at.toISOString().slice(0, 16).replace(`T`, ` `)} UTC`
}

/**
 * Each long stretch in which a group started nothing, with its times and causes in order; empty
 * when there are none. A cause can quote an agent, so it is quoted.
 */
function standstills(d: Digest): string[] {
  if (!d.standstills?.length) return []
  return [
    ``,
    `Stood still`,
    ...d.standstills.map(({ group, startedAt, endedAt, causes }) =>
      `- Group ${group.replace(/\s+/g, ` `).trim()}, ${
        endedAt
          ? `${minute(startedAt)} to ${minute(endedAt)}`
          : `since ${minute(startedAt)}, still going`
      }: ${causes.map((cause) => quoted(null, cause)).join(`, then `)}`
    ),
  ]
}

/**
 * One section per group: its header, then its runs, merged issues and spend of the window, then,
 * for a named group, its spend today against its daily limit and whether it is held. A group name
 * is the owner's, but whitespace in it reads as one space, so it cannot start a line of its own.
 * Empty when the groups were not read.
 */
export function groupSections(groups: readonly GroupSection[] | undefined): string[] {
  return (groups ?? []).flatMap((group) => [
    ``,
    group.name === null ? `No group` : `Group ${group.name.replace(/\s+/g, ` `).trim()}`,
    `- ${group.runs} run${group.runs === 1 ? `` : `s`}, ${group.merged} merged, ${
      dollars(group.windowMicros)
    } spent in the window`,
    ...group.name === null ? [] : [
      `- Today: ${dollars(group.todayMicros)} of $${group.limitUsd}${group.held ? `, held` : ``}`,
    ],
  ])
}

/** Each run of the window with its cost, answer, PRs, notes, asks and current activity. */
function runs(d: Digest): string[] {
  if (d.runs.length === 0) return []
  const out = [``, `Runs`]
  for (const run of d.runs) {
    out.push(
      `- ${
        [
          run.name,
          `(${run.handed ? OUTCOME_WORDS.handed : run.status})`,
          run.issue,
          dollars(run.costMicros),
        ].filter(Boolean).join(` `)
      }`,
    )
    const said = (label: string, text: string | null | undefined) => {
      if (text) out.push(`  ${label}${quoted(run.id, text)}`)
    }
    said(``, run.answer?.summary)
    const prs = run.answer?.prs ?? []
    if (prs.length > 0) out.push(`  ${prs.length > 1 ? `PRs` : `PR`} ${prs.map(prRef).join(`, `)}`)
    for (const note of d.notes.get(run.id) ?? []) said(`Note: `, note)
    said(`Needs you: `, run.answer?.needsOwner)
    said(`Injection reported: `, run.answer?.injection)
    if (run.status === `running`) said(`Now: `, run.activity)
  }
  return out
}

/**
 * `d` with renamed repositories under their current names in every field the engine wrote. What an
 * agent or a person wrote stays word for word, and `obstacles` and `mergeWaits` come from GitHub
 * under current names already.
 */
export function renameDigest(d: Digest, rename: Rename): Digest {
  const all = (texts: string[]) => texts.map(rename)
  const maybe = (text: string | null) => text === null ? null : rename(text)
  return {
    ...d,
    runs: d.runs.map((run) => ({
      ...run,
      name: rename(run.name),
      issue: maybe(run.issue),
      answer: run.answer && { ...run.answer, prs: all(run.answer.prs) },
    })),
    done: d.done.map((item) => ({
      ...item,
      issue: rename(item.issue),
      prs: all(item.prs),
      dependents: all(item.dependents),
    })),
    blocked: d.blocked.map((item) => ({ ...item, issue: rename(item.issue) })),
    waiting: d.waiting.map((item) => ({
      ...item,
      issue: rename(item.issue),
      waitsOn: all(item.waitsOn),
      prs: all(item.prs),
    })),
    needsYou: d.needsYou.map((item) => ({ ...item, issue: maybe(item.issue) })),
    ...d.redMains
      ? {
        // After ` is held: ` comes the queue's reason, which can quote an agent (`fixLine`).
        redMains: d.redMains.map((red) => ({
          ...red,
          line: red.line.replace(/^.*?(?= is held: |$)/s, rename),
        })),
      }
      : {},
    ...d.worktrees ? { worktrees: all(d.worktrees) } : {},
    ...d.scan && d.scan !== `none`
      ? {
        scan: {
          ...d.scan,
          projects: d.scan.projects.map((row) => ({ ...row, repo: rename(row.repo) })),
        },
      }
      : {},
    ...d.weeklyIdle
      ? { weeklyIdle: d.weeklyIdle.map((row) => ({ ...row, repo: maybe(row.repo) })) }
      : {},
    ...d.seedLags
      ? { seedLags: d.seedLags.map((lag) => ({ ...lag, repo: rename(lag.repo) })) }
      : {},
    ...d.docsTroubles
      ? { docsTroubles: d.docsTroubles.map((row) => ({ ...row, repo: rename(row.repo) })) }
      : {},
  }
}

/** What the nightly docs check of one project left undone. */
function docsTroubleLine({ repo, failed, detail, behindSince }: DocsTrouble): string {
  const parts = [
    ...failed > 0 ? [`${failed} failed, the last with ${quoted(null, detail)}`] : [],
    ...behindSince ? [`checked only up to ${minute(behindSince)}`] : [],
  ]
  return `Nightly docs check of ${repo}: ${parts.join(`; `)}.`
}

function deployNotice(stop: NonNullable<Digest[`deploys`]>): string {
  if (!(`manual` in stop)) return `Deploys stopped since ${minute(stop.since)}: ${stop.why}`
  if (stop.manual === null) {
    return `Could not read the manual update hold. Check whether updates are paused.`
  }
  return stop.manual
    ? `Updates paused manually: ${quoted(null, stop.manual)}`
    : `Updates paused manually. No reason was given.`
}

/**
 * The report: why deploys stopped, each main red for long, each day with no retro and each
 * project whose nightly docs check failed or is late, when read, then how the lead runs ended, then
 * achievements, spend against the group limits' sum and the goal metric, failures, waiting items
 * with what they wait on, open `p1-tooling` obstacles, how far each app is behind Seed,
 * bottlenecks, each repository's wait from passed gate to merge, the stretches in which a group
 * stood still, whether the loop is paused, one section per group when they were read, and each run
 * of the window with its notes. What a run wrote is quoted with its id (see {@link quoted}).
 */
export function digestText(d: Digest): string {
  return [
    ...d.deploys ? [deployNotice(d.deploys)] : [],
    ...(d.redMains ?? []).map((red) => `Main red since ${minute(red.since)}: ${red.line}`),
    ...(d.missedRetros ?? []).map((day) => `No retro ran on ${day}.`),
    ...(d.docsTroubles ?? []).map(docsTroubleLine),
    `Since ${minute(d.since)}`,
    ...outcomes(d),
    ``,
    ...achievements(d),
    ``,
    ...spend(d),
    ...failures(d),
    ...waiting(d),
    ...obstacles(d),
    ...seedLags(d),
    ...bottlenecks(d),
    ...scanLines(d.scan),
    ...weeklyIdle(d),
    ...mergeWaits(d),
    ...standstills(d),
    ``,
    d.paused ? `The loop is paused: ${quoted(null, d.paused)}` : `The loop is running.`,
    ...groupSections(d.groups),
    ...runs(d),
  ].join(`\n`)
}
