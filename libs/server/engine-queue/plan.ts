/**
 * Which issues the queue holds, in which order, picked in code from GitHub's lists, and when to
 * pick them again: the old engine's `buildPlan`, `ordered`, `projectPlans` and `replanReason`
 * (`src/agent-queue.ts`). Pure: no I/O.
 *
 * @module
 */
import { accountOf } from "@domain/engine"
import { install } from "@server/engine-settings/install.ts"
import type { Canon } from "./aliases.ts"
import type { Issue, Milestone } from "./github.ts"
import type { Inputs } from "./mirror.ts"
import { type QueueItem, QueueStatus } from "./queue.ts"
import { repoOf } from "./refs.ts"

/** Labels that keep an issue out of the queue everywhere. */
const NEVER = [`manual`, `needs-decision`, `in-progress`]
/** The backlog's levels after `p3-medium`, in the order they are planned. */
const LATER = [`p4-low`, `p5-someday`]
/** The sources of {@link LATER}'s levels: a stored order never moves them ahead of the rest. */
const BACKLOG_LATER = LATER.map((level) => `backlog:${level}`)
/** Sources that stay ahead of every other candidate, in this order, whatever an order says. */
const FIRST = [`p1`, `p1-tooling`]
/** A plan this old is made again, whatever changed. */
export const PLAN_MAX_AGE_MS = 7 * 86_400_000
/**
 * A new candidate starts a planning run only once the last input is this old: code ranks it till
 * then.
 */
export const PLAN_MIN_GAP_MS = 12 * 3_600_000

/** One planned item: `owner/repo#n`, its title and the group that picked it. */
export interface Candidate {
  issue: string
  title: string
  source: string
}

/** A repository's open issues. */
export interface RepoIssues {
  repo: string
  issues: Issue[]
}

/** A focus repository's open issues, milestones and stale claims (`stale.ts`). */
export interface FocusState extends RepoIssues {
  milestones: Milestone[]
  /** Its `in-progress` issues whose claim is stale, `owner/repo#n`; none when missing. */
  stale?: string[]
}

/** Whether `issue` carries the label `name`. */
export function hasLabel(issue: Pick<Issue, `labels`>, name: string): boolean {
  return issue.labels.some((label) => label.name === name)
}

/** Open milestones, due first, undated last, then by number. */
export function byDue(milestones: readonly Milestone[]): Milestone[] {
  const due = (m: Milestone) => m.due_on === null ? Infinity : Date.parse(m.due_on)
  return [...milestones].sort((a, b) => due(a) - due(b) || a.number - b.number)
}

/**
 * Whether an issue may be queued: by the owner (`ENGINE_OWNER`), without `manual`,
 * `needs-decision` or `in-progress`, at any priority. `ours` passes over `in-progress`: the old
 * engine's own claim, or a stale one. `needs-consumer` (a library proposal no issue waits on)
 * keeps an issue out unless `wanted`: an issue waits on it.
 */
export function isCandidate(issue: Issue, ours = false, wanted = false): boolean {
  if (issue.author.login !== install().owner) return false
  const labels = issue.labels.map((label) => label.name)
  const never = (ours ? NEVER.filter((name) => name !== `in-progress`) : NEVER)
    .concat(wanted ? [] : [`needs-consumer`])
  return !labels.some((name) => never.includes(name))
}

const oldestFirst = <T extends { createdAt: string }>(list: readonly T[]) =>
  [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt))

/**
 * The plan, in order, each group oldest first and no issue twice: `p1-critical` in the focus and
 * tooling repositories; `p1-tooling` (obstacles) in the same repositories, with the source
 * `milestone:<title>` when in the milestone planned below; `p2-high` tooling fixes; the
 * due-first milestone that still has an issue not settled (later ones when it has none); only
 * when no milestone has such an issue, the focus repository's backlog: issues in no milestone at
 * `p2-high`, `p3-medium` or no priority (source `backlog`), then `p4-low` (`backlog:p4-low`),
 * then `p5-someday` (`backlog:p5-someday`). An issue in a milestone
 * that is not the current one is never planned. `settled` holds the issues no run can take now
 * ({@link settledIssues}); `ours` the issues whose `in-progress` label is passed over
 * (`resumable` in `stale.ts`).
 */
export function buildPlan(
  focus: FocusState,
  tooling: readonly RepoIssues[],
  settled: ReadonlySet<string>,
  ours: ReadonlySet<string> = new Set(),
): Candidate[] {
  const plan: Candidate[] = []
  const seen = new Set<string>()
  const key = (repo: string, issue: Issue) => `${repo}#${issue.number}`
  const fits = (repo: string, issue: Issue) => isCandidate(issue, ours.has(key(repo, issue)))
  const add = (repo: string, issue: Issue, source: string) => {
    const id = key(repo, issue)
    if (seen.has(id)) return
    seen.add(id)
    plan.push({ issue: id, title: issue.title, source })
  }
  const tag = ({ repo, issues }: RepoIssues) =>
    issues.map((issue) => ({ repo, issue, createdAt: issue.createdAt }))
  const fixes = tooling.filter((group) => group.repo !== focus.repo).flatMap(tag)
  const urgent = oldestFirst([...tag(focus), ...fixes])
  for (const { repo, issue } of urgent) {
    if (hasLabel(issue, `p1-critical`) && fits(repo, issue)) add(repo, issue, `p1`)
  }
  for (const { repo, issue } of urgent) {
    if (hasLabel(issue, `p1-tooling`) && fits(repo, issue)) add(repo, issue, `p1-tooling`)
  }
  for (const { repo, issue } of oldestFirst(fixes)) {
    if (hasLabel(issue, `p2-high`) && fits(repo, issue)) add(repo, issue, `tooling`)
  }
  // A `p1-tooling` issue of the milestone planned below is milestone work: it counts as the
  // milestone's open work, and its source says so, so the tick never orders it behind its siblings
  // (`milestone-first.ts`). It keeps its place in the plan.
  const obstacles = new Set(plan.filter((c) => c.source === `p1-tooling`).map((c) => c.issue))
  for (const milestone of byDue(focus.milestones)) {
    const issues = oldestFirst(focus.issues).filter((issue) =>
      issue.milestone?.title === milestone.title && fits(focus.repo, issue)
    )
    const open = issues.some((issue) => {
      const id = key(focus.repo, issue)
      return (!seen.has(id) || obstacles.has(id)) && !settled.has(id)
    })
    if (!open) continue
    const source = `milestone:${milestone.title}`
    for (const issue of issues) add(focus.repo, issue, source)
    const ids = new Set(issues.map((issue) => key(focus.repo, issue)))
    for (const item of plan) {
      if (obstacles.has(item.issue) && ids.has(item.issue)) item.source = source
    }
    return plan
  }
  const backlog = oldestFirst(focus.issues).filter((issue) =>
    issue.milestone === null && fits(focus.repo, issue)
  )
  const level = (issue: Issue) => {
    const priority = issue.labels.find((label) => /^p\d-/.test(label.name))?.name
    return priority === undefined ? 0 : LATER.indexOf(priority) + 1
  }
  const sources = [`backlog`, ...BACKLOG_LATER]
  for (const rank of [0, 1, 2]) {
    for (const issue of backlog) if (level(issue) === rank) add(focus.repo, issue, sources[rank])
  }
  return plan
}

/**
 * `plan` in groups: `p1-critical` (`p1`), then `p1-tooling`, then the rest, then the backlog's
 * `p4-low` (`backlog:p4-low`), then its `p5-someday` (`backlog:p5-someday`). Within each group the
 * issues `order` names come first, in that order, then the others in their own order. A ref in
 * `order` that is not in `plan` is ignored: an order never adds an issue.
 */
export function ordered<T extends Candidate>(
  plan: readonly T[],
  order: readonly string[] = [],
): T[] {
  const group = (c: Candidate) => {
    const first = FIRST.indexOf(c.source)
    if (first !== -1) return first
    return FIRST.length + 1 + BACKLOG_LATER.indexOf(c.source)
  }
  const at = (c: Candidate) => {
    const index = order.indexOf(c.issue)
    return index === -1 ? order.length : index
  }
  // `sort` is stable: the issues the order leaves out keep their code order.
  return [...plan].sort((a, b) => group(a) - group(b) || at(a) - at(b))
}

/**
 * Each focus repository's plan, in the order listed: its {@link buildPlan}, ordered by its planning
 * run's stored order (`orders`, repository → refs), and no issue twice across repositories. Each
 * tooling group goes with the first focus repository on the same account (`accounts`,
 * repository → account; repositories with none, as in the mirror's shadow plan, count as one),
 * so a planning run, which signs in as its project's account, reads and orders only issues of its
 * own account; a group whose account has no focus repository is planned nowhere. A lead run signs in as its issue's own repository's
 * account whatever plan holds the issue (`lifecycle.ts`).
 */
export function projectPlans(
  focus: readonly FocusState[],
  tooling: readonly RepoIssues[],
  settled: ReadonlySet<string>,
  orders: ReadonlyMap<string, readonly string[]> = new Map(),
  ours: ReadonlySet<string> = new Set(),
  accounts: ReadonlyMap<string, string> = new Map(),
): { repo: string; plan: Candidate[] }[] {
  const seen = new Set<string>()
  const account = (repo: string) => accountOf(accounts, repo)
  const carrier = (repo: string) => focus.find((state) => account(state.repo) === account(repo))
  return focus.map((state) => {
    const fixes = tooling.filter((group) => carrier(group.repo) === state)
    const own = buildPlan(state, fixes, settled, ours)
    const plan = ordered(own, orders.get(state.repo)).filter((c) => !seen.has(c.issue))
    for (const candidate of plan) seen.add(candidate.issue)
    return { repo: state.repo, plan }
  })
}

/**
 * The focus repositories of `plans` ({@link projectPlans}) with no queued item of their own in
 * `items` while their plan would add one: a candidate, under its `canon` name, with no row or a
 * dropped one. Another repository's queued item does not count, a tooling issue the plan carries
 * included.
 */
export function drainedProjects(
  plans: readonly { repo: string; plan: readonly Candidate[] }[],
  items: ReadonlyMap<string, QueueItem>,
  canon: Canon,
): string[] {
  const queued = new Set<string>()
  for (const item of items.values()) {
    if (item.status === QueueStatus.Queued) queued.add(repoOf(canon(item.issue)).toLowerCase())
  }
  return plans.filter(({ repo, plan }) =>
    !queued.has(repo.toLowerCase()) && plan.some(({ issue }) => {
      const row = items.get(canon(issue))
      return !row || row.status === QueueStatus.Dropped
    })
  ).map(({ repo }) => repo)
}

/**
 * The issues a milestone counts as settled, as the old engine's `SETTLED` statuses: waiting,
 * claimed, blocked or done in `items` (the new queue), claimed (`taken`, the old queue's `claimed` status, or a
 * running run works on it), or `blocked` or `done` in the old engine's queue. A milestone whose
 * open issues are all settled lets the plan move on ({@link buildPlan}).
 */
export function settledIssues(
  items: Iterable<QueueItem>,
  inputs: Pick<Inputs, `taken` | `running` | `blockedOrDone`>,
): Set<string> {
  const held = [...items].filter((item) =>
    item.status === QueueStatus.Waiting || item.status === QueueStatus.Claimed ||
    item.status === QueueStatus.Blocked || item.status === QueueStatus.Done
  )
  return new Set([
    ...held.map((item) => item.issue),
    ...inputs.taken,
    ...inputs.running.flatMap((run) => run.issue ?? []),
    ...inputs.blockedOrDone,
  ])
}

/** What a plan was made from, as hashes: see {@link planHashes}. */
export interface PlanHashes {
  focus: string
  milestone: string
  urgent: string
}

/** The last plan's hashes and when it was made. */
export interface PlanState extends PlanHashes {
  plannedAt: Date
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(`SHA-256`, new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, `0`)).join(``)
}

/** The current (due-first) milestone's title and the numbers of its open issues, or `none`. */
function milestoneKey(state: FocusState): string {
  const current = byDue(state.milestones)[0]
  if (!current) return `none`
  const numbers = state.issues.filter((issue) => issue.milestone?.title === current.title)
    .map((issue) => issue.number).sort((a, b) => a - b)
  return `${current.title}:${numbers.join(`,`)}`
}

/**
 * The old engine's three plan hashes: `focus` of the focus repositories in order, `milestone` of
 * each one's current milestone and its open issues, and `urgent` of the candidates that may join
 * the plan at any time (`p1-critical` and `p1-tooling` in the focus and tooling repositories,
 * `p2-high` in a tooling repository).
 */
export async function planHashes(
  focus: readonly FocusState[],
  tooling: readonly RepoIssues[],
): Promise<PlanHashes> {
  const urgent = [...focus, ...tooling].flatMap(({ repo, issues }) =>
    issues.filter((issue) =>
      isCandidate(issue) &&
      (hasLabel(issue, `p1-critical`) || hasLabel(issue, `p1-tooling`) ||
        (install().toolingRepos.includes(repo) && hasLabel(issue, `p2-high`)))
    ).map((issue) => `${repo}#${issue.number}`)
  )
  return {
    focus: await sha256(focus.map((state) => state.repo).join(`\n`)),
    milestone: (await Promise.all(focus.map((state) => sha256(milestoneKey(state))))).join(`,`),
    urgent: await sha256([...new Set(urgent)].sort().join(`,`)),
  }
}

/**
 * Why the queue must be planned again, or `null` to keep its order, as the old engine decides:
 * a `drained` project ({@link drainedProjects}); no plan yet; another list of focus repositories;
 * another current milestone or set of its issues; another set of urgent candidates; a plan
 * {@link PLAN_MAX_AGE_MS} old. Any other change, such as an issue whose `needs-decision` label is
 * removed, waits for one of these. The old engine looked for one queued item in the whole queue.
 */
export function replanReason(
  drained: readonly string[],
  last: PlanState | null,
  now: PlanHashes,
  at: Date,
): string | null {
  if (drained.length > 0) return `no queued item in ${drained.join(`, `)}`
  if (!last || last.focus !== now.focus) return `the project list changed`
  if (last.milestone !== now.milestone) return `the milestone's issues changed`
  if (last.urgent !== now.urgent) return `the p1-critical or tooling issues changed`
  if (at.getTime() - last.plannedAt.getTime() >= PLAN_MAX_AGE_MS) return `the plan is 7 days old`
  return null
}
