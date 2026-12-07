/**
 * The project page's Relations section (spy4x/ringmaster#342): which open issues block which
 * of the queue's items, as the boxes and arrows of preact-charts' `DependencyGraph`, the same edges
 * as a list, and the blocker to finish first.
 *
 * @module
 */
import type { Translator } from "@spy4x/platform/universal/i18n"
import type { GraphEdge, GraphNode } from "@spy4x/preact-charts/dependency-graph"
import { type EngineQueueItem, issueNumber, issueUrl, projectOf } from "@domain/engine"
import { queueStatus } from "./engine-overview-text.ts"
import { PROJECT_TEXT, queueOrder } from "./project-text.ts"

/** The blocker that frees the most queue items once it closes. */
export interface FinishFirst {
  issue: string
  title: string | null
  /** How many queue items wait on it, directly or through other items. */
  holdsUp: number
}

/** One queue item that waits on blockers, as the list under the graph shows it. */
export interface RelationsRow {
  issue: string
  title: string
  /** Its blockers' issues, each once, in the order the API sent them. */
  blockers: string[]
}

/** What the Relations section draws. */
export interface QueueRelations {
  nodes: GraphNode[]
  edges: GraphEdge[]
  first: FinishFirst
  rows: RelationsRow[]
}

/**
 * The relations among `items`, the open queue of `project` (a short repository name): an arrow
 * from each blocker to the item it blocks, a box for each issue on an arrow, and the blocker that
 * holds up the most items, counted through chains and each item once. `null` when no item has a
 * blocker, so the section stays hidden. Issues compare without letter case, so a pair given twice
 * is one arrow.
 */
export function queueRelations(
  items: readonly EngineQueueItem[],
  project: string,
  t: Translator<string>,
): QueueRelations | null {
  const ordered = queueOrder(items)
  const key = (issue: string) => issue.toLowerCase()
  const queued = new Map(ordered.map((item, index) => [key(item.issue), { item, index }]))
  const dependents = new Map<string, string[]>()
  const outside = new Map<string, { issue: string; title: string | null }>()
  const edges: GraphEdge[] = []
  const rows: RelationsRow[] = []
  for (const item of ordered) {
    const to = key(item.issue)
    const blockers: string[] = []
    for (const blocker of item.blockers) {
      const from = key(blocker.issue)
      if (from === to || (dependents.get(from) ?? []).includes(to)) continue
      dependents.set(from, [...dependents.get(from) ?? [], to])
      edges.push({ from, to })
      blockers.push(blocker.issue)
      const known = outside.get(from)
      if (!queued.has(from) && (!known || known.title === null)) outside.set(from, blocker)
    }
    if (blockers.length > 0) rows.push({ issue: item.issue, title: item.title, blockers })
  }
  if (edges.length === 0) return null

  const onEdge = new Set(edges.flatMap((edge) => [edge.from, edge.to]))
  const holdsUp = (start: string): number => {
    const seen = new Set<string>()
    const next = [start]
    while (next.length > 0) {
      for (const dependent of dependents.get(next.pop()!) ?? []) {
        if (seen.has(dependent)) continue
        seen.add(dependent)
        next.push(dependent)
      }
    }
    seen.delete(start)
    return seen.size
  }
  const rank = (id: string) => queued.get(id)?.index ?? ordered.length
  const issueOf = (id: string) => queued.get(id)?.item.issue ?? outside.get(id)!.issue
  const best = [...dependents.keys()]
    .map((id) => ({ id, holdsUp: holdsUp(id) }))
    .sort((a, b) =>
      b.holdsUp - a.holdsUp || rank(a.id) - rank(b.id) ||
      issueOf(a.id).localeCompare(issueOf(b.id), `en`, { numeric: true })
    )[0]

  const ref = (issue: string) => {
    if (!issueUrl(issue)) return issue
    const repo = projectOf(issue, ``, ``)
    return repo === project ? issueNumber(issue) : `${repo}${issueNumber(issue)}`
  }
  const node = (id: string, issue: string, title: string | null): GraphNode => ({
    id,
    label: title ? `${ref(issue)} ${title}` : ref(issue),
    href: issueUrl(issue) ?? undefined,
    emphasis: id === best.id || undefined,
  })
  const nodes = [
    ...ordered.filter((item) => onEdge.has(key(item.issue))).map((item) => ({
      ...node(key(item.issue), item.issue, item.title),
      badge: queueStatus(item.status, item.reason, t).text,
      tone: item.status === `blocked`
        ? `warning`
        : item.status === `claimed`
        ? `accent`
        : `neutral`,
    } satisfies GraphNode)),
    ...[...outside].map(([id, blocker]) => ({
      ...node(id, blocker.issue, blocker.title),
      badge: PROJECT_TEXT.notInQueue,
      tone: `neutral`,
    } satisfies GraphNode)),
  ]
  const first = queued.get(best.id)?.item
  return {
    nodes,
    edges,
    first: {
      issue: issueOf(best.id),
      title: first ? first.title : outside.get(best.id)!.title,
      holdsUp: best.holdsUp,
    },
    rows,
  }
}
