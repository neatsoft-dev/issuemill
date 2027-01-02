import type postgres from "postgres"
import { PROJECT_LIVE_SET_EVENT } from "@domain/engine"

/** One `queue_projects` row as alias resolution reads it. */
export interface ProjectAliasRow {
  project: string
  shadow: boolean
  repoId: string | null
  repoName: string | null
}

/**
 * Resolved repository rename aliases from `queue_projects`: every unambiguous alias and verified
 * current short name folds to one canonical owner registration. Ambiguous `repo_id` groups (2+
 * live rows, or 2+ shadow rows with no `PROJECT_LIVE_SET_EVENT` tie-breaker) have no owner and
 * stay separate.
 */
export interface ProjectAliases {
  /** The canonical owner name for `name`, or `name` itself when it has no verified alias. */
  ownerOf(name: string): string
  /** The verified current short display name for `owner`, or `owner` itself. */
  displayNameOf(owner: string): string
  /** The verified current `owner/name` repository for `owner`, or `null` when unknown/colliding. */
  repoOf(owner: string): string | null
  /** Union of `names` and all alias keys so `slugProject` matches worktree slugs under any name. */
  knownNames(names: readonly string[]): string[]
  /** Other names (old registrations and verified short name) that resolve to `owner`. */
  aliasesOf(owner: string): string[]
}

/** No aliases: every name maps to itself. */
export const EMPTY_PROJECT_ALIASES: ProjectAliases = {
  ownerOf: (name) => name,
  displayNameOf: (owner) => owner,
  repoOf: () => null,
  knownNames: (names) => [...names],
  aliasesOf: () => [],
}

/**
 * Builds a {@link ProjectAliases} resolver from `queue_projects` rows and optional
 * `repoId -> project` tie-breakers (newest `PROJECT_LIVE_SET_EVENT` with `new = 'false'` for
 * all-shadow shared `repo_id` groups).
 */
export function buildProjectAliases(
  rows: readonly ProjectAliasRow[],
  tieBreakers: ReadonlyMap<string, string> = new Map(),
  extraProjects: readonly string[] = [],
): ProjectAliases {
  if (rows.length === 0) return EMPTY_PROJECT_ALIASES

  const shortOf = (repoName: string | null): string => {
    if (!repoName) return ``
    const slash = repoName.indexOf(`/`)
    return slash >= 0 ? repoName.slice(slash + 1) : repoName
  }
  const knownProjects = new Set(rows.map((r) => r.project))
  const byRepoId = new Map<string, ProjectAliasRow[]>()
  const repoIdsByLower = new Map<string, Set<string | null>>()
  const indexRepoId = (name: string, repoId: string | null) => {
    const lower = name.toLowerCase()
    const ids = repoIdsByLower.get(lower) ?? new Set<string | null>()
    ids.add(repoId)
    repoIdsByLower.set(lower, ids)
  }
  for (const name of extraProjects) {
    if (!knownProjects.has(name)) indexRepoId(name, null)
  }
  for (const row of rows) {
    indexRepoId(row.project, row.repoId)
    if (row.repoId === null) continue
    const group = byRepoId.get(row.repoId) ?? []
    group.push(row)
    byRepoId.set(row.repoId, group)
  }

  for (const row of rows) {
    const short = shortOf(row.repoName)
    if (short !== ``) indexRepoId(short, row.repoId)
  }

  const lowerConflicts = new Set<string>()
  for (const [lower, ids] of repoIdsByLower) {
    if (ids.size > 1) lowerConflicts.add(lower)
  }

  const ownerByName = new Map<string, string>()
  const ownerByLower = new Map<string, string>()
  const displayByOwner = new Map<string, string>()
  const repoByOwner = new Map<string, string>()
  const aliasesByOwner = new Map<string, string[]>()
  const extraKnown = new Set<string>()

  const setOwner = (alias: string, owner: string) => {
    ownerByName.set(alias, owner)
    const lower = alias.toLowerCase()
    if (!lowerConflicts.has(lower)) ownerByLower.set(lower, owner)
  }

  const resolved: {
    repoId: string
    group: ProjectAliasRow[]
    owner: ProjectAliasRow
    short: string
  }[] = []
  for (const [repoId, group] of byRepoId) {
    let owner: ProjectAliasRow | undefined
    if (group.length === 1) {
      owner = group[0]
    } else {
      const live = group.filter((r) => !r.shadow)
      if (live.length === 1) {
        owner = live[0]
      } else if (live.length === 0) {
        const tie = tieBreakers.get(repoId)
        if (tie !== undefined) owner = group.find((r) => r.project === tie)
      }
    }
    if (!owner) continue

    const short = shortOf(owner.repoName)
    resolved.push({ repoId, group, owner, short })
  }

  for (const { repoId, group, owner, short } of resolved) {
    const aliases = new Set<string>()
    for (const row of group) {
      setOwner(row.project, owner.project)
      if (row.project !== owner.project) aliases.add(row.project)
    }

    if (short !== ``) {
      const ownersOfShort = repoIdsByLower.get(short.toLowerCase())
      const collides = ownersOfShort !== undefined &&
        [...ownersOfShort].some((id) => id !== repoId)
      if (!collides) {
        setOwner(short, owner.project)
        if (short !== owner.project) aliases.add(short)
        displayByOwner.set(owner.project, short)
        repoByOwner.set(owner.project, owner.repoName!)
      } else {
        extraKnown.add(short)
      }
    }

    if (aliases.size > 0) aliasesByOwner.set(owner.project, [...aliases])
  }

  const aliasKeys = [...new Set([...ownerByName.keys(), ...extraKnown])]

  return {
    ownerOf: (name) => ownerByName.get(name) ?? ownerByLower.get(name.toLowerCase()) ?? name,
    displayNameOf: (owner) => displayByOwner.get(owner) ?? owner,
    repoOf: (owner) => repoByOwner.get(owner) ?? null,
    knownNames: (names) => [...new Set([...names, ...aliasKeys])],
    aliasesOf: (owner) => aliasesByOwner.get(owner) ?? [],
  }
}

/**
 * Reads {@link ProjectAliases} from `queue_projects`, resolving all-shadow shared `repo_id` groups
 * with the newest `PROJECT_LIVE_SET_EVENT` (`group_id IS NULL`, `details->>'new' = 'false'`), the
 * same owner rule as `writableProjects`.
 */
export async function readProjectAliases(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<ProjectAliases> {
  const rows = await sql<ProjectAliasRow[]>`
    SELECT project, shadow, repo_id::text AS "repoId", repo_name AS "repoName"
    FROM queue_projects`
  if (rows.length === 0) return EMPTY_PROJECT_ALIASES

  const byRepoId = new Map<string, ProjectAliasRow[]>()
  for (const row of rows) {
    if (row.repoId === null) continue
    const group = byRepoId.get(row.repoId) ?? []
    group.push(row)
    byRepoId.set(row.repoId, group)
  }

  const tieBreakers = new Map<string, string>()
  for (const [repoId, group] of byRepoId) {
    if (group.length <= 1 || group.some((r) => !r.shadow)) continue
    const names = group.map((r) => r.project)
    const [row] = await sql<{ project: string }[]>`
      SELECT details->>'project' AS project FROM audit_events
       WHERE group_id IS NULL AND event_kind = ${PROJECT_LIVE_SET_EVENT}
         AND details->>'project' = ANY(${names}::text[]) AND details->>'new' = 'false'
       ORDER BY id DESC LIMIT 1`
    if (row) tieBreakers.set(repoId, row.project)
  }

  const extra = await sql<{ name: string }[]>`
    SELECT name FROM projects_added UNION SELECT project AS name FROM project_accounts`
  return buildProjectAliases(rows, tieBreakers, extra.map((row) => row.name))
}
