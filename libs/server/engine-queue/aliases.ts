/**
 * Renamed repositories. A project is keyed by its repository's GitHub id, which a rename keeps;
 * every name it is known under (GitHub's current name, a shadow project's repository with the same
 * id) is an alias of the registered project's repository. Refs come under that one name before they
 * reach the queue, and queue rows left under an alias are moved to it.
 *
 * @module
 */
import type postgres from "postgres"
import { escape, ownerRepo } from "@server/engine-settings/install.ts"
import type { Rows } from "./build.ts"
import { type Exec, ghCli, type GitHub, readRepos, type RepoIdentity } from "./github.ts"
import type { Candidate } from "./plan.ts"
import { QueueStatus } from "./queue.ts"
import { ISSUE_REF, projectOf, repoOf, underRepo } from "./refs.ts"
import { keptLine, type LinkVersion } from "./store.ts"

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

/**
 * The {@link Canon} of the aliases `named`, which also writes each of `repos` as it is registered whatever
 * case a ref names it in: {@link asIs} when there is neither.
 */
export function canonOf(named: ReadonlyMap<string, string>, repos: readonly string[] = []): Canon {
  const aliases = new Map([
    ...repos.map((repo) => [repo.toLowerCase(), repo] as const),
    ...named,
  ])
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

/**
 * Every registered project with its stored repository id and name, and what GitHub answers for its
 * repository now, live projects first, then by name as the gate sweep orders them.
 */
async function* registryReads(sql: postgres.ISql, github: GitHub) {
  const rows = await sql<
    { project: string; repoId: string | null; repoName: string | null; own: boolean }[]
  >`
    SELECT r.project, q.repo_id::TEXT AS "repoId", q.repo_name AS "repoName",
        q.project IS NOT NULL AS own
      FROM (SELECT project FROM queue_projects UNION SELECT name FROM projects_added) r
      LEFT JOIN queue_projects q USING (project)
     ORDER BY COALESCE(q.shadow, TRUE), r.project`
  yield* readRepos(rows, ({ project }) => github.repoIdentity(ownerRepo(project)))
}

/** Puts the current name of each renamed repository into a text shown to a person. */
export type Rename = (text: string) => string

/** A registered repository, the id stored for it, and GitHub's answer for it, `null` if failed. */
export interface NameRead {
  repo: string
  storedId: number | null
  read: RepoIdentity | null
}

/**
 * What GitHub says of a registered repository: its own read, else the read of another registered
 * name that answers with its stored id. `null` when neither was read, or when the answer's id is
 * not the stored one (another repository took the old name).
 */
function verifiedRead(
  reads: readonly NameRead[],
  { storedId, read: own }: NameRead,
): RepoIdentity | null {
  const read = own ??
    reads.find((other) => storedId !== null && other.read?.id === storedId)?.read
  return !read || (storedId !== null && storedId !== read.id) ? null : read
}

/**
 * Each renamed registered repository, lowercased, to its current name. One keeps its registered
 * name when neither it nor another name with its stored id could be read, when the answer's id is
 * not its stored one (another repository took the old name), or when the current name is registered
 * under another or an unknown id.
 */
export function currentNames(reads: readonly NameRead[]): Map<string, string> {
  const names = new Map<string, string>()
  for (const entry of reads) {
    const { repo } = entry
    const read = verifiedRead(reads, entry)
    if (!read) continue
    const to = read.name.toLowerCase()
    const taken = reads.some((other) =>
      other.repo.toLowerCase() === to && (other.storedId ?? other.read?.id) !== read.id
    )
    if (repo !== read.name && !taken) names.set(repo.toLowerCase(), read.name)
  }
  return names
}

/**
 * The {@link Rename} of `names` (lowercased old name to new): whole `owner/repo` names, in any
 * case, replaced in one pass. A name inside a longer one, an absolute path or a package scope
 * stays; a `https://github.com/` link is renamed.
 */
export function renamer(names: ReadonlyMap<string, string>): Rename {
  if (names.size === 0) return (text) => text
  const pattern = new RegExp(
    String.raw`(?<=^|[^\w./@-]|https://github\.com/)` +
      `(?:${[...names.keys()].map(escape).join(`|`)})` +
      String.raw`(?![\w-]|\.+[\w-])`,
    `gi`,
  )
  return (text) => text.replace(pattern, (name) => names.get(name.toLowerCase())!)
}

/** How long all of {@link readCurrentNames}' GitHub reads may take together. */
const NAMES_MS = 30_000

/**
 * The {@link Rename} for what a person reads, from every registered project's repository as
 * GitHub answers it now, each read not done within `ms` counting as failed. It writes nothing;
 * queue rows keep their registered names.
 */
export async function readCurrentNames(
  sql: postgres.Sql,
  exec: Exec,
  ms = NAMES_MS,
): Promise<Rename> {
  const stop = AbortSignal.timeout(ms)
  const github = ghCli((argv, { signal }) =>
    exec(argv, { signal: AbortSignal.any([signal, stop]) })
  )
  const reads: NameRead[] = []
  for await (const [{ project, repoId }, result] of registryReads(sql, github)) {
    reads.push({
      repo: ownerRepo(project),
      storedId: repoId === null ? null : Number(repoId),
      read: result.status === `fulfilled` ? result.value : null,
    })
  }
  return renamer(currentNames(reads))
}

/** A repository id and current name that {@link saveRepoIds} stores on `project`'s row. */
export interface RepoId {
  project: string
  id: number
  name: string
  own: boolean
}

/**
 * The pass's {@link Canon}. Reads every registered project's repository id and current name once
 * per instance (`github` caches it), live projects first, then by name as the gate sweep orders
 * them. Returns for the save step each queue project whose id is missing or whose verified current
 * name is not the stored one, and the verified former names of queue projects.
 * A failed read adds a line to `lines` and leaves any stored identity in effect;
 * `identified` then names the registered repositories, lower-case, whose id is known: a ref of any
 * other may be a registered project's under a name not aliased yet. It is `null` when no read failed.
 */
export async function repoAliases(
  tx: postgres.ISql,
  github: GitHub,
  lines: string[],
): Promise<
  {
    canon: Canon
    ids: RepoId[]
    identified: ReadonlySet<string> | null
    aliases: Map<string, string>
  }
> {
  const known: Known[] = []
  const reads: (NameRead & { project: string; storedName: string | null; own: boolean })[] = []
  let unread = false
  for await (const [{ project, repoId, repoName, own }, result] of registryReads(tx, github)) {
    const repo = ownerRepo(project)
    if (result.status === `rejected`) {
      unread = true
      lines.push(`could not read the repository of ${repo}: ${result.reason.message}`)
    }
    const read = result.status === `fulfilled` ? result.value : null
    const storedId = repoId === null ? null : Number(repoId)
    reads.push({ repo, project, storedId, storedName: repoName, own, read })
    known.push({ repo, id: storedId ?? read?.id ?? null, name: read?.name ?? null })
  }
  // A sibling's read can stand in for a failed one, so this needs every read.
  const ids: RepoId[] = []
  const queueIds = new Set<number>()
  for (const entry of reads) {
    const { repo, project, storedId, storedName, own } = entry
    const id = storedId ?? entry.read?.id
    if (own && id !== undefined) queueIds.add(id)
    const read = verifiedRead(reads, entry)
    if (!read || (storedId !== null && storedName === read.name)) continue
    // The gate sweep gives a registered current name its own PRs. Only add former names.
    const former = repo.toLowerCase() !== read.name.toLowerCase()
    if (own || (former && queueIds.has(read.id))) {
      ids.push({ project, id: read.id, name: read.name, own })
    }
  }
  const identified = unread
    ? new Set(known.filter(({ id }) => id !== null).map(({ repo }) => repo.toLowerCase()))
    : null
  const aliases = aliasMap(known)
  return { canon: canonOf(aliases, known.map(({ repo }) => repo)), ids, identified, aliases }
}

/**
 * Fills missing ids and stores current names, never on a row that holds another id by now. Only a
 * still-registered alias may create a new shadow row.
 */
export async function saveRepoIds(
  tx: postgres.TransactionSql,
  ids: readonly RepoId[],
): Promise<void> {
  for (const { project, id, name, own } of ids) {
    if (own) {
      await tx`UPDATE queue_projects SET repo_id = ${id}, repo_name = ${name}
              WHERE project = ${project} AND (repo_id IS NULL OR repo_id = ${id})`
    } else {
      await tx`INSERT INTO queue_projects (project, repo_id, repo_name, updated_at)
        SELECT name, ${id}, ${name}, now() FROM projects_added WHERE name = ${project} FOR KEY SHARE
        ON CONFLICT (project) DO NOTHING`
    }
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
  sql: postgres.Sql | postgres.TransactionSql,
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
        (await sql`SELECT 1 FROM queue_items WHERE issue = ${issue}`).length > 0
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

/** The line of a pass that made `move`. */
export const moveLine = ({ alias, issue, drop }: Pick<AliasMove, `alias` | `issue` | `drop`>) =>
  drop ? `deleted ${alias}: ${issue} holds the issue` : `renamed ${alias} to ${issue}`

/**
 * Writes the moves of {@link mergeAliases}, each only while the row is the version the pass read,
 * or `now`, which the pass's earlier writes of it stamp. A rename stamps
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
    const written = drop
      ? await tx`DELETE FROM queue_items
        WHERE id = ${id} AND updated_at IN (${version ?? now}, ${now})`
      : await tx`UPDATE queue_items SET issue = ${issue}, project = ${projectOf(issue)},
        updated_at = ${now}
        WHERE id = ${id} AND updated_at IN (${version ?? now}, ${now})`
    if (written.count === 0) {
      lines.push(keptLine(alias))
      refused.push({ ...move, drop })
      if (!drop) unheld.add(issue)
      continue
    }
    unheld.delete(issue)
    lines.push(moveLine({ alias, issue, drop }))
  }
  return { lines, refused }
}

/** An `issue_links` row under an alias, with its registered `from` and `to`, `null` if it stays. */
export interface LinkMove extends LinkVersion {
  newFrom: string | null
  newTo: string | null
}

/** The links of `links` that `canon` names otherwise; letter case alone is no other name. */
export function aliasedLinks(links: readonly LinkVersion[], canon: Canon): LinkMove[] {
  const other = (ref: string) => {
    const next = canon(ref)
    return next.toLowerCase() === ref ? null : next
  }
  return links.flatMap((link) => {
    const newFrom = other(link.from)
    const newTo = other(link.to)
    return newFrom || newTo ? [{ ...link, newFrom, newTo }] : []
  })
}

/** The lower-cased `from` and `to` that `move` goes to. */
const movedPair = ({ from, to, newFrom, newTo }: LinkMove) => ({
  from: newFrom?.toLowerCase() ?? from,
  to: newTo?.toLowerCase() ?? to,
})

/**
 * The moves a pass makes now: a link to itself, a closed one, or one whose target is in `states`.
 * An open link whose target was not read waits for a later pass.
 */
export function readableLinks(
  moves: readonly LinkMove[],
  states: ReadonlyMap<string, unknown>,
): LinkMove[] {
  return moves.filter((move) => {
    const pair = movedPair(move)
    return pair.from === pair.to || !move.open || states.has(pair.to)
  })
}

export const movedLinksLine = (count: number) => `moved ${count} links to their registered names`

const linkKey = ({ from, to, kind }: Pick<LinkVersion, `from` | `to` | `kind`>) =>
  `${from} ${to} ${kind}`

/**
 * Writes `moves`: each pair and kind ends as one row under its registered names, with the `open`,
 * `title` and `at` of the newest of its rows, and a link from an issue to itself is deleted. A
 * group is left alone when one of its rows is no longer the version in `read`, or when another
 * process added the registered row since. Answers its lines, and `read` under the new names for
 * {@link saveBlockerStates}.
 */
export async function saveLinkMoves(
  tx: postgres.TransactionSql,
  read: readonly LinkVersion[],
  moves: readonly LinkMove[],
): Promise<{ lines: string[]; links: readonly LinkVersion[] }> {
  if (moves.length === 0) return { lines: [], links: read }
  const links = new Map(read.map((link) => [linkKey(link), link]))
  const groups = [...Map.groupBy(moves, (m) => linkKey({ ...movedPair(m), kind: m.kind }))].map(
    ([key, rows]) => {
      const pair = movedPair(rows[0])
      const self = pair.from === pair.to
      const registered = self ? undefined : links.get(key)
      const winner = [...rows, ...registered ? [registered] : []]
        .reduce((best, row) => row.at > best.at ? row : best)
      return { key, pair, self, rows, registered, winner }
    },
  )
  // Locked, so that no row changes between this check and the writes.
  const locked = await tx<Pick<LinkVersion, `from` | `to` | `kind`>[]>`
    SELECT was."from", was."to", was.kind FROM issue_links AS link
      JOIN jsonb_to_recordset(${
    tx.json(groups.flatMap((g) => [...g.rows, ...g.registered ? [g.registered] : []]) as never)
  }) AS was("from" text, "to" text, kind text, at timestamptz)
        ON lower(link.from_issue) = was."from" AND lower(link.to_issue) = was."to"
          AND link.kind = was.kind AND link.at = was.at
      FOR UPDATE OF link`
  const same = new Set(locked.map(linkKey))
  const unchanged = groups.filter((g) =>
    [...g.rows, ...g.registered ? [g.registered] : []].every((row) => same.has(linkKey(row)))
  )
  const over = unchanged.flatMap(({ pair, registered, winner }) =>
    registered && winner !== registered ? [{ ...winner, keyFrom: pair.from, keyTo: pair.to }] : []
  )
  await tx`UPDATE issue_links AS held SET open = link.open, title = link.title, at = link.at
    FROM jsonb_to_recordset(${tx.json(over as never)})
        AS won("from" text, "to" text, kind text, "keyFrom" text, "keyTo" text)
      JOIN issue_links AS link ON lower(link.from_issue) = won."from"
        AND lower(link.to_issue) = won."to" AND link.kind = won.kind
    WHERE lower(held.from_issue) = won."keyFrom" AND lower(held.to_issue) = won."keyTo"
      AND held.kind = won.kind`
  const added = unchanged.filter((g) => !g.self && !g.registered).map((g) => g.winner)
  // A row added since the read holds the pair: the insert leaves it, and the group stays.
  const inserted = await tx<Pick<LinkVersion, `from` | `to` | `kind`>[]>`
    INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
    SELECT COALESCE(won."newFrom", link.from_issue), COALESCE(won."newTo", link.to_issue),
        link.kind, link.open, link.title, link.at
      FROM jsonb_to_recordset(${tx.json(added as never)})
          AS won("from" text, "to" text, kind text, "newFrom" text, "newTo" text)
        JOIN issue_links AS link ON lower(link.from_issue) = won."from"
          AND lower(link.to_issue) = won."to" AND link.kind = won.kind
    ON CONFLICT (lower(from_issue), lower(to_issue), kind) DO NOTHING
    RETURNING lower(from_issue) AS from, lower(to_issue) AS to, kind`
  const landed = new Set(inserted.map(linkKey))
  const done = unchanged.filter((g) => g.self || g.registered || landed.has(g.key))
  const gone = done.flatMap((g) => g.rows)
  await tx`DELETE FROM issue_links AS link
    USING jsonb_to_recordset(${tx.json(gone as never)}) AS gone("from" text, "to" text, kind text)
    WHERE lower(link.from_issue) = gone."from" AND lower(link.to_issue) = gone."to"
      AND link.kind = gone.kind`
  for (const g of done) {
    for (const row of g.rows) links.delete(linkKey(row))
    if (g.self) continue
    const { kind, open, at } = g.winner
    links.set(g.key, { ...g.pair, kind, open, at })
  }
  const kept = moves.length - gone.length
  return {
    lines: [
      ...gone.length ? [movedLinksLine(gone.length)] : [],
      ...kept ? [`kept ${kept} links as they changed during the pass`] : [],
    ],
    links: [...links.values()],
  }
}
