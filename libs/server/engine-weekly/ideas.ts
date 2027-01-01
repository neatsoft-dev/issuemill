/**
 * Pure filtering, excerpt extraction, and fair round-robin selection of low-priority enhancement
 * ideas for a weekly message (spy4x/issuemill#3442).
 *
 * @module
 */
import { WEEKLY_IDEA_LIMIT, type WeeklyPriority } from "@domain/engine"

/** Labels that exclude an issue from being offered as a weekly idea (lowercased). */
const EXCLUDED_LABELS = new Set([`manual`, `needs-decision`, `in-progress`])

/** Milestone shape returned by GitHub (`state` is omitted by `gh issue list --json milestone`). */
export interface CandidateMilestone {
  title: string
  state?: string | null
}

/** One open candidate issue fetched from GitHub. */
export interface WeeklyIdeaCandidate {
  /** Issue reference, `<owner>/<repo>#<number>`. */
  issue: string
  /** Project name. */
  project: string
  /** Issue number within its repository. */
  number: number
  /** Issue title. */
  title: string
  /** Raw Markdown issue body. */
  body: string
  /** Issue author's GitHub login. */
  author: string
  /** Label names on the issue. */
  labels: string[]
  /** Assigned milestone, or `null` when none. */
  milestone: CandidateMilestone | null
  /** ISO timestamp when the issue was created. */
  createdAt: string
  /** GitHub issue URL. */
  url: string
}

/** Prior weekly-message history for one issue (keyed by lowercased issue ref). */
export interface IdeaHistoryEntry {
  /** Most recent time this issue was included in a weekly message, or `null`. */
  lastOfferedAt: Date | null
  /** Latest active/past skip expiration, or `null`. */
  skipUntil: Date | null
  /** True when the owner approved this issue and the sync did not fail. */
  approved: boolean
}

/** Options controlling {@link selectWeeklyIdeas}. */
export interface SelectWeeklyIdeasOptions {
  /** Trusted GitHub login; only issues authored by this login qualify (case-insensitive). */
  ownerLogin: string
  /** Current timestamp used to evaluate `skipUntil > now`. */
  now: Date
  /** Maximum number of ideas to return (defaults to {@link WEEKLY_IDEA_LIMIT}). */
  limit?: number
  /** Maximum excerpt length in characters (defaults to 240). */
  excerptMaxChars?: number
}

/** One selected idea ready to be inserted into `weekly_message_ideas`. */
export interface SelectedWeeklyIdea {
  position: number
  issue: string
  project: string
  title: string
  excerpt: string
  url: string
  priority: WeeklyPriority
}

/**
 * Extracts the first one or two plain-text sentences from a Markdown issue body, stripping HTML
 * comments, `<details>` blocks, fenced code blocks, and headings. Returns `""` when nothing
 * readable remains.
 */
export function ideaExcerpt(body: string, maxChars = 240): string {
  const cleaned = body
    .replaceAll(/<!--[\s\S]*?-->/g, ` `)
    .replaceAll(/<details\b[\s\S]*?<\/details>/gi, ` `)
    .replaceAll(/```[\s\S]*?```/g, ` `)
    .replaceAll(/~~~[\s\S]*?~~~/g, ` `)
    .split(/\r?\n/)
    .filter((line) => !/^\s{0,3}#{1,6}\s+/.test(line))
    .join(` `)
    .replaceAll(/\s+/g, ` `)
    .trim()

  if (!cleaned) return ``

  const sentences = cleaned.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) ?? [cleaned]
  const firstTwo = sentences.slice(0, 2).join(` `).replaceAll(/\s+/g, ` `).trim()
  if (firstTwo.length <= maxChars) return firstTwo
  if (maxChars <= 1) return firstTwo.slice(0, maxChars)

  const slice = firstTwo.slice(0, maxChars - 1)
  const lastSpace = slice.lastIndexOf(` `)
  const clipped = lastSpace > Math.floor((maxChars - 1) * 0.5) ? slice.slice(0, lastSpace) : slice
  return `${clipped.trimEnd()}…`
}

function candidatePriority(labels: readonly string[]): WeeklyPriority | null {
  const lower = new Set(labels.map((label) => label.toLowerCase()))
  if (!lower.has(`enhancement`)) return null
  for (const excluded of EXCLUDED_LABELS) {
    if (lower.has(excluded)) return null
  }
  if (lower.has(`p4-low`)) return `p4-low`
  if (lower.has(`p5-someday`)) return `p5-someday`
  return null
}

function isOpenMilestone(milestone: CandidateMilestone | null): boolean {
  return milestone !== null && milestone.state?.toLowerCase() !== `closed`
}

interface RankedCandidate {
  candidate: WeeklyIdeaCandidate
  priority: WeeklyPriority
  lastOfferedAt: Date | null
  createdMs: number
}

function priorityRank(priority: WeeklyPriority): number {
  return priority === `p4-low` ? 0 : 1
}

function compareWithinProject(a: RankedCandidate, b: RankedCandidate): number {
  if (a.lastOfferedAt === null && b.lastOfferedAt !== null) return -1
  if (a.lastOfferedAt !== null && b.lastOfferedAt === null) return 1
  if (a.lastOfferedAt !== null && b.lastOfferedAt !== null) {
    const offeredDiff = a.lastOfferedAt.getTime() - b.lastOfferedAt.getTime()
    if (offeredDiff !== 0) return offeredDiff
  }
  const prioDiff = priorityRank(a.priority) - priorityRank(b.priority)
  if (prioDiff !== 0) return prioDiff
  if (a.createdMs !== b.createdMs) return b.createdMs - a.createdMs
  return b.candidate.number - a.candidate.number
}

function roundRobin(
  buckets: readonly { project: string; items: RankedCandidate[] }[],
  limit: number,
  selected: RankedCandidate[],
): void {
  const maxLen = buckets.reduce((max, b) => Math.max(max, b.items.length), 0)
  for (let round = 0; round < maxLen && selected.length < limit; round++) {
    for (const bucket of buckets) {
      if (selected.length >= limit) return
      const item = bucket.items[round]
      if (item) selected.push(item)
    }
  }
}

/**
 * Filters, deduplicates, orders, and round-robins candidate issues across projects into at most
 * `options.limit` (default {@link WEEKLY_IDEA_LIMIT}) ideas.
 *
 * Pass 1 round-robins never-offered ideas across projects (sorted by project name ascending).
 * Pass 2 fills any remaining slots by round-robining previously-offered unanswered ideas, oldest
 * `lastOfferedAt` first.
 */
export function selectWeeklyIdeas(
  candidates: readonly WeeklyIdeaCandidate[],
  history: ReadonlyMap<string, IdeaHistoryEntry>,
  options: SelectWeeklyIdeasOptions,
): SelectedWeeklyIdea[] {
  const limit = options.limit ?? WEEKLY_IDEA_LIMIT
  if (limit <= 0) return []

  const ownerLower = options.ownerLogin.toLowerCase()
  const nowMs = options.now.getTime()
  const excerptMaxChars = options.excerptMaxChars ?? 240
  const seen = new Set<string>()
  const byProject = new Map<string, { fresh: RankedCandidate[]; offered: RankedCandidate[] }>()

  for (const candidate of candidates) {
    const key = candidate.issue.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)

    if (candidate.author.toLowerCase() !== ownerLower) continue
    if (isOpenMilestone(candidate.milestone)) continue
    const priority = candidatePriority(candidate.labels)
    if (priority === null) continue

    const entry = history.get(key)
    if (entry?.approved) continue
    if (entry?.skipUntil && entry.skipUntil.getTime() > nowMs) continue

    const ranked: RankedCandidate = {
      candidate,
      priority,
      lastOfferedAt: entry?.lastOfferedAt ?? null,
      createdMs: Date.parse(candidate.createdAt),
    }

    let bucket = byProject.get(candidate.project)
    if (!bucket) {
      bucket = { fresh: [], offered: [] }
      byProject.set(candidate.project, bucket)
    }
    if (ranked.lastOfferedAt === null) bucket.fresh.push(ranked)
    else bucket.offered.push(ranked)
  }

  const projects = [...byProject.keys()].sort((a, b) => a.localeCompare(b))
  const freshBuckets = projects.map((project) => ({
    project,
    items: byProject.get(project)!.fresh.sort(compareWithinProject),
  }))
  const offeredBuckets = projects.map((project) => ({
    project,
    items: byProject.get(project)!.offered.sort(compareWithinProject),
  }))

  const selected: RankedCandidate[] = []
  roundRobin(freshBuckets, limit, selected)
  if (selected.length < limit) {
    roundRobin(offeredBuckets, limit, selected)
  }

  return selected.map((item, position): SelectedWeeklyIdea => ({
    position,
    issue: item.candidate.issue,
    project: item.candidate.project,
    title: item.candidate.title,
    excerpt: ideaExcerpt(item.candidate.body, excerptMaxChars),
    url: item.candidate.url,
    priority: item.priority,
  }))
}
