/**
 * Renamed repositories. A project is keyed by its repository's GitHub id, which a rename keeps;
 * every name it is known under (GitHub's current name, a shadow project's repository with the same
 * id) is an alias of the registered project's repository. Refs come under that one name before they
 * reach the queue, and queue rows left under an alias are moved to it.
 *
 * @module
 */
import type postgres from "postgres"
import { ownerRepo } from "@server/engine-settings/install.ts"
import type { Rows } from "./build.ts"
import { type GitHub, readRepos } from "./github.ts"
import type { Candidate } from "./plan.ts"
import { QueueStatus } from "./queue.ts"
import { ISSUE_REF, projectOf, repoOf, underRepo } from "./refs.ts"
import { keptLine, unlessChanged } from "./store.ts"

/** Brings a ref under its registered repository's name; any other ref stays as it is. */
export type Canon = (ref: string) => string

/** The {@link Canon} with no alias: every ref as it is. */
export const asIs: Canon = (ref) => ref

/** A registered repository with its GitHub id and current name, each null while unread. */
export interface Known {
  repo: string
  id: number | null
  name: string | null
}

/**
 * Each alias, lowercased, to the registered repository that owns it. The first repository of
 * `known` with an id owns that id, so callers list live projects first. Another registered
 * repository with the same id is an alias of the owner, and so is the id's current name unless a
 * registered project has that name as its own repository. A repository whose id is unread is never
 * aliased.
 */
export function aliasMap(known: readonly Known[]): Map<string, string> {
  const owners = new Map<number, string>()
  for (const { repo, id } of known) if (id !== null && !owners.has(id)) owners.set(id, repo)
  const registered = new Set(known.map(({ repo }) => repo.toLowerCase()))
  const aliases = new Map<string, string>()
  for (const { repo, id, name } of known) {
    const owner = id === null ? undefined : owners.get(id)
    if (!owner) continue
    if (owner !== repo) aliases.set(repo.toLowerCase(), owner)
    if (name && !registered.has(name.toLowerCase())) aliases.set(name.toLowerCase(), owner)
  }
  return aliases
}

/** The {@link Canon} of `aliases`: {@link asIs} when there is none. */
export function canonOf(aliases: ReadonlyMap<string, string>): Canon {
  if (aliases.size === 0) return asIs
  return (ref) => {
    if (!ISSUE_REF.test(ref)) return ref
    const repo = aliases.get(repoOf(ref).toLowerCase())
    return repo ? underRepo(ref, repo, repoOf(ref)) : ref
  }
}

/** `plan` with each issue under its registered name; a later candidate for the same issue goes. */
export function canonPlan(plan: readonly Candidate[], canon: Canon): Candidate[] {
  const seen = new Set<string>()
  return plan.map((candidate) => ({ ...candidate, issue: canon(candidate.issue) }))
    .filter(({ issue }) => !seen.has(issue) && seen.add(issue))
}

/** A repository id that {@link saveRepoIds} stores on `project`'s `queue_projects` row. */
export interface RepoId {
  project: string
  id: number
}

/**
 * The pass's {@link Canon}. Reads every registered project's repository id and current name once
 * per instance (`github` caches it), live projects first, then by name as the gate sweep orders
 * them. Answers in `ids` each id a `queue_projects` row still lacks; it writes nothing. A read that
 * fails adds a line to `lines` and leaves that project unaliased until a later pass reads it.
 */
export async function repoAliases(
  tx: postgres.TransactionSql,
  github: GitHub,
  lines: string[],
): Promise<{ canon: Canon; ids: RepoId[] }> {
  const rows = await tx<{ project: string; repoId: string | null; own: boolean }[]>`
    SELECT r.project, q.repo_id::TEXT AS "repoId", q.project IS NOT NULL AS own
      FROM (SELECT project FROM queue_projects UNION SELECT name FROM projects_added) r
      LEFT JOIN queue_projects q USING (project)
     ORDER BY COALESCE(q.shadow, TRUE), r.project`
  const known: Known[] = []
  const ids: RepoId[] = []
  const reads = readRepos(rows, ({ project }) => github.repoIdentity(ownerRepo(project)))
  for await (const [{ project, repoId, own }, result] of reads) {
    const repo = ownerRepo(project)
    if (result.status === `rejected`) {
      lines.push(`could not read the repository of ${repo}: ${result.reason.message}`)
    }
    const read = result.status === `fulfilled` ? result.value : null
    if (own && repoId === null && read) ids.push({ project, id: read.id })
    known.push({
      repo,
      id: repoId === null ? read?.id ?? null : Number(repoId),
      name: read?.name ?? null,
    })
  }
  return { canon: canonOf(aliasMap(known)), ids }
}

/** Stores each id of {@link repoAliases}, on a row that still has none. */
export async function saveRepoIds(
  tx: postgres.TransactionSql,
  ids: readonly RepoId[],
): Promise<void> {
  for (const { project, id } of ids) {
    await unlessChanged(tx, (inner) =>
      inner`UPDATE queue_projects SET repo_id = ${id}
             WHERE project = ${project} AND repo_id IS NULL`)
  }
}

/** A row under an alias that {@link mergeAliases} renamed or dropped in memory only. */
export interface AliasMove {
  id: string
  /** The name the row is stored under. */
  alias: string
  /** Its registered name. */
  issue: string
  /** The row's `updated_at` as the pass read it, `null` for one new to the pass. */
  version: Date | null
  /** Delete the row, as the registered name has its own; else rename it. */
  drop: boolean
}

/**
 * Moves, in `rows` only, the rows left under an alias to the registered name, and rewrites aliased
 * refs in what each row waits on. A row under an alias is dropped when the registered name has a
 * row, which keeps its state; otherwise it is renamed. A claimed row waits until its run ends.
 * With every ref under its registered name this changes nothing, so a second run is a no-op.
 * Answers the moves for {@link saveAliasMoves} and one line per changed `waits_on`.
 */
export async function mergeAliases(
  tx: postgres.TransactionSql,
  rows: Rows,
  canon: Canon,
): Promise<{ lines: string[]; moves: AliasMove[] }> {
  const lines: string[] = []
  const moves: AliasMove[] = []
  if (canon === asIs) return { lines, moves }
  for (const item of [...rows.items.values()]) {
    if (item.status === QueueStatus.Claimed) continue
    const issue = canon(item.issue)
    if (issue !== item.issue) {
      const alias = item.issue
      // An earlier alias may hold the name in `rows` alone, and a registered terminal row aged out
      // of readItems still owns the unique key.
      const drop = rows.items.has(issue) ||
        (await tx`SELECT 1 FROM queue_items WHERE issue = ${issue}`).length > 0
      moves.push({ id: item.id, alias, issue, version: item.updatedAt, drop })
      rows.items.delete(alias)
      if (drop) continue
      Object.assign(item, { issue, project: projectOf(issue) })
      rows.items.set(issue, item)
    }
    const waitsOn = [...new Set(item.waitsOn.map(canon))]
    if (waitsOn.join(`\n`) === item.waitsOn.join(`\n`)) continue
    item.waitsOn = waitsOn
    rows.changed.add(item.issue)
    lines.push(`${item.issue} waits on ${waitsOn.join(`, `)}`)
  }
  return { lines, moves }
}

/**
 * Writes the moves of {@link mergeAliases}, each only while the row is the version the pass read,
 * or `now`, which the pass's earlier writes of it stamp ({@link unlessChanged}). A rename stamps
 * `now`. A refused move leaves its row as the later writer left it; after a refused rename the
 * next alias of the same issue is renamed, not deleted, as no row holds the registered name.
 * Answers one line per move, and the refused ones.
 */
export async function saveAliasMoves(
  tx: postgres.TransactionSql,
  moves: readonly AliasMove[],
  now: Date,
): Promise<{ lines: string[]; refused: AliasMove[] }> {
  const lines: string[] = []
  const refused: AliasMove[] = []
  /** Registered names whose rename was refused. */
  const unheld = new Set<string>()
  for (const move of moves) {
    const { id, alias, issue, version } = move
    const drop = move.drop && !unheld.has(issue)
    const written = await unlessChanged(
      tx,
      async (inner) =>
        drop
          ? await inner`DELETE FROM queue_items
            WHERE id = ${id} AND updated_at IN (${version ?? now}, ${now})`
          : await inner`UPDATE queue_items SET issue = ${issue}, project = ${projectOf(issue)},
            updated_at = ${now}
            WHERE id = ${id} AND updated_at IN (${version ?? now}, ${now})`,
    )
    if (!written?.count) {
      lines.push(keptLine(alias))
      refused.push({ ...move, drop })
      if (!drop) unheld.add(issue)
      continue
    }
    unheld.delete(issue)
    lines.push(drop ? `deleted ${alias}: ${issue} holds the issue` : `renamed ${alias} to ${issue}`)
  }
  return { lines, refused }
}
