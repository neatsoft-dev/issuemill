/**
 * The gate sweep, ported from the old engine's `adoptGatePassed` (`src/merge-ready.ts`,
 * docs/queue-pass.md): every open PR the owner opened in any of the owner's repositories whose
 * reviewer gate passed on its head commit is handed to "merge on green", even when no run of the
 * old engine holds its item. The tick records each one as a decision row and hands the PRs of live
 * projects to the dispatcher, which merges them once the tick has committed (`merge-green.ts`).
 *
 * Three steps. {@link sweepGates} reads GitHub, before the pass, at most every
 * {@link SWEEP_EVERY_MS} and never while paused. {@link adoptGates} decides each PR found, in the
 * pass's start reads, and {@link saveAdoptions} records the adopted ones in its save step. Every
 * comment body is untrusted: each is cut to {@link TEXT_MAX} and both patterns run in time linear
 * in its length. The sweep only reads GitHub.
 *
 * @module
 */
import type postgres from "postgres"
import { install, isOwnRef, ownerRepo } from "@server/engine-settings/install.ts"
import { asIs, type Canon } from "./aliases.ts"
import { type GateView, type GitHub, OPEN_PULLS_MAX } from "./github.ts"
import type { RunningRun } from "./mirror.ts"
import { readPassPause } from "./own-settings.ts"
import { type Decision, DecisionKind, type QueueItem } from "./queue.ts"
import { OWNER_LABELS } from "./owner-held.ts"
import { GATE_PASSED, ISSUE_REF, projectOf, pullUrl, repoOf, TEXT_MAX, underRepo } from "./refs.ts"

/** How often the gate sweep reads GitHub, at most: 10 minutes. */
export const SWEEP_EVERY_MS = 10 * 60_000

/** What starts every decision reason the gate sweep writes, and its lines. */
const GATE_SOURCE = `gate-sweep`

/** Hidden marker written into every automatic merge-train pull request body. */
export const TRAIN_MARKER = `<!-- issuemill-merge-train -->`

/** Whether a pull request is an automatic merge train. */
export const isMergeTrain = (title: string, branch?: string, body?: string | null): boolean =>
  title.includes(`[Train]`) || branch?.startsWith(`train/`) === true ||
  body?.includes(TRAIN_MARKER) === true

/** Never adopt or squash historical combined branches or merge-train PRs. */
export const requiresMergeCommit = (title: string, branch?: string) =>
  title.includes(`[Batch]`) || branch?.startsWith(`batch/`) === true ||
  isMergeTrain(title, branch)

/** The longest error kept for one failed read, in characters. */
const ERROR_MAX = 300

/** Bound the response size. Each PR can return 100 comments and 100 closing issues. */
export const GATES_PER_QUERY = 20

/** A PR comment, as much of it as the gate marker needs. */
type GateComment = Pick<NonNullable<GateView[`comments`]>[number], `author` | `body`>

/**
 * The body of `comment`, cut to {@link TEXT_MAX}, when the owner wrote it and it starts with
 * `<!-- agent -->`, else `null`: only such a comment counts for the gate.
 */
function gateBody({ author, body }: GateComment): string | null {
  if (author?.login !== install().owner) return null
  const cut = body.slice(0, TEXT_MAX)
  return cut.trimStart().startsWith(`<!-- agent -->`) ? cut : null
}

/**
 * The commit of the newest `<!-- gate-passed <commit> -->` marker in a comment by the owner that
 * starts with `<!-- agent -->`, or `null`. Other accounts' comments and the owner's own unmarked
 * ones are ignored; a newer `<!-- agent -->` comment saying the gate failed wins, so it is `null`
 * too. Each body is cut to {@link TEXT_MAX} first.
 */
export function gatePassedHead(comments: readonly GateComment[]): string | null {
  for (const comment of [...comments].reverse()) {
    const body = gateBody(comment)
    if (body === null) continue
    const marker = GATE_PASSED.exec(body)
    if (marker) return marker[1]
    // Revoking a merge is deliberately more conservative than scheduling a repair.
    if (
      /needs-fix/i.test(body) ||
      body.split(/[.\n]/).some((sentence) =>
        /\b(gate|review)\b/i.test(sentence) && /\bfail/i.test(sentence)
      )
    ) return null
  }
  return null
}

/**
 * When the reviewer gate first passed on `head`: the time of the first comment {@link gateBody}
 * accepts whose marker names it, or `null`.
 */
export const gatePassedAt = (
  comments: readonly (GateComment & { createdAt: string })[],
  head: string,
): string | null =>
  comments.find((c) => GATE_PASSED.exec(gateBody(c) ?? ``)?.[1] === head)?.createdAt ?? null

/**
 * Whether the gate on `head` is older than the PR's last base change at `changedAt`, so it covered
 * another diff: no comment {@link gateBody} accepts whose marker names `head` was written after it.
 * A marker without a readable time, or written in the same second, counts as older.
 */
export const gateOutdated = (
  comments: readonly (GateComment & { createdAt?: string })[],
  head: string,
  changedAt: string | null,
): boolean =>
  changedAt !== null && !comments.some((c) =>
    GATE_PASSED.exec(gateBody(c) ?? ``)?.[1] === head &&
    Date.parse(c.createdAt ?? ``) > Date.parse(changedAt)
  )

/** A PR whose gate passed on its head, and the item merge on green takes it under. */
export interface GatePassed {
  /** `<owner>/repo#n`. */
  pr: string
  /** The head commit the gate passed on. */
  head: string
  /** The PR's one closing issue in its own repository, else the PR itself. */
  item: string
  title: string
  /**
   * When the PR's first gate marker was written, whatever commit it named, so a marker posted
   * after a base merge or a new review leaves the PR its place ({@link mergeGreen}'s order).
   */
  passedAt: string
  /**
   * The name GitHub lists the PR's repository under when GitHub renamed it, `owner/repo`; absent
   * when it is the registered one in `pr`. GitHub answers later reads (closing issues, other PRs)
   * under this name, and a run stored the PR under it ({@link underRepo}).
   */
  listedAs?: string
  /**
   * The PR's closing issues in its own repository when there are several; absent otherwise, as
   * `item` names the one.
   */
  closes?: string[]
  /** Local Refs links hold a PR without making it close those issues. */
  refs?: string[]
}

/** What the sweep found: the gate-passed PRs, and one line per failure. */
export interface SweepFound {
  found: GatePassed[]
  lines: string[]
  /** The PRs were never listed, so an empty `found` does not mean none passed. */
  failed?: true
  /** All open PRs, including those without a gate, when the search and name lookups completed. */
  open?: string[]
}

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, ERROR_MAX)

/** The issues in `pr`'s repository that `view` of `pr` closes, `owner/repo#n`, under `canon`. */
function closingOf(
  pr: string,
  view: Pick<GateView, `closingIssuesReferences`>,
  canon: Canon = asIs,
): string[] {
  const repo = repoOf(canon(pr)).toLowerCase()
  const seen = new Set<string>()
  return (view.closingIssuesReferences ?? []).flatMap((ref) => {
    const raw = `${ref.repository.owner.login}/${ref.repository.name}#${ref.number}`
    if (!ISSUE_REF.test(raw)) return []
    const issue = canon(raw)
    const key = issue.toLowerCase()
    if (repoOf(issue).toLowerCase() !== repo || seen.has(key)) return []
    seen.add(key)
    return [issue]
  })
}

/** The item `view` of `pr` is merged under: its one closing issue in `pr`'s repository, else `canon(pr)`. */
export function itemOf(
  pr: string,
  view: Pick<GateView, `closingIssuesReferences`>,
  canon: Canon = asIs,
): string {
  const closing = closingOf(pr, view, canon)
  return closing.length === 1 ? closing[0] : canon(pr)
}

/**
 * The name the engine registers each renamed repository under, by the name GitHub lists it under
 * now. Nothing is looked up when every listed repository is registered. Otherwise each registered
 * project listed under no hit is looked up once ({@link GitHub.repoName}), and kept only when its
 * current name is listed and registered under no project, so an answer can never move a registered
 * repository's PRs. When several registered projects were renamed to one repository, the first in
 * `registered` names its PRs. A failed lookup is a line in `lines` and ends the lookups: the
 * failed project may own a name a later one would claim, so the names found before it stay and the
 * rest keep their listed names until the next sweep.
 */
async function registeredNames(
  github: GitHub,
  listed: ReadonlySet<string>,
  registered: readonly string[],
  lines: string[],
): Promise<Map<string, string>> {
  const known = new Set(registered.map(ownerRepo))
  const names = new Map<string, string>()
  if ([...listed].every((repo) => known.has(repo))) return names
  for (const old of known) {
    if (listed.has(old)) continue
    try {
      const current = await github.repoName(old)
      if (listed.has(current) && !known.has(current) && !names.has(current)) {
        names.set(current, old)
      }
    } catch (error) {
      lines.push(`${GATE_SOURCE} could not look up ${old}: ${message(error)}`)
      break
    }
  }
  return names
}

/**
 * Lists the owner's open PRs and reads each one: a PR by the owner whose newest gate marker
 * ({@link gatePassedHead}) names its head is found. A hit that is no `<owner>/repo#n` is passed
 * over. A PR of a repository GitHub renamed is found under the name its `registered` project has
 * ({@link registeredNames}), so the red main, rules and queue items stored under that name match
 * it. A failed read of one PR is logged and the rest go on; a failed
 * search is a line. With `only`, registered repositories, only their PRs are read, and no `open`
 * list is answered, since it would not name every open PR. Never throws.
 */
export async function findGatePassed(
  github: GitHub,
  registered: readonly string[] = [],
  only?: readonly string[],
): Promise<SweepFound> {
  const out: SweepFound = { found: [], lines: [] }
  let hits
  try {
    hits = await github.ownOpenPulls(install().owner)
  } catch (error) {
    out.lines.push(`${GATE_SOURCE} could not list the open PRs: ${message(error)}`)
    return { ...out, failed: true }
  }
  let own = hits.filter((hit) => {
    const pr = `${hit.repository.nameWithOwner}#${hit.number}`
    return ISSUE_REF.test(pr) && isOwnRef(pr)
  })
  const listed = new Set(own.map((hit) => hit.repository.nameWithOwner))
  const names = await registeredNames(github, listed, registered, out.lines)
  if (only !== undefined) {
    own = own.filter(({ repository: { nameWithOwner } }) =>
      only.includes(names.get(nameWithOwner) ?? nameWithOwner)
    )
  } else if (hits.length < OPEN_PULLS_MAX && !out.lines.length) out.open = []
  // A failed gate read can hide a combined PR. Check it only if its repository has candidates.
  const inspect = new Map<string, string>()
  let views = new Map<string, GateView | Error | null>()
  for (const [i, hit] of own.entries()) {
    if (i % GATES_PER_QUERY === 0 && own.length > 1) {
      const page = own.slice(i, i + GATES_PER_QUERY)
        .map(({ repository, number }) => `${repository.nameWithOwner}#${number}`)
      try {
        views = await github.gateViews(page)
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error))
        views = new Map(page.map((pr) => [pr, failure]))
      }
    }
    const pr = `${hit.repository.nameWithOwner}#${hit.number}`
    const listedAs = hit.repository.nameWithOwner
    const old = names.get(listedAs)
    const registeredRef = (ref: string) => old ? underRepo(ref, old, listedAs) : ref
    out.open?.push(registeredRef(pr))
    try {
      const batch = own.length === 1 ? null : views.get(pr)
      const view = batch === null ? await github.gateView(pr) : batch
      if (!view) throw new Error(`no answer for ${pr}`)
      if (view instanceof Error) throw view
      if (requiresMergeCommit(view.title, view.headRefName)) {
        if (!isMergeTrain(view.title, view.headRefName) && view.author?.login === install().owner) {
          inspect.set(pr, old ?? listedAs)
        }
        continue
      }
      const head = view.headRefOid
      const comments = view.comments ?? []
      if (view.author?.login !== install().owner || gatePassedHead(comments) !== head) continue
      const item = registeredRef(itemOf(pr, view))
      // A passed head means some comment holds a marker.
      const passedAt = comments.find((c) => GATE_PASSED.test(gateBody(c) ?? ``))!.createdAt
      const closes = closingOf(pr, view).map(registeredRef)
      const refs = new Set<string>()
      for (const [, n] of (view.body ?? ``).slice(0, TEXT_MAX).matchAll(/\bRefs[ \t]+#(\d+)\b/gi)) {
        refs.add(registeredRef(`${listedAs}#${n}`))
      }
      const hit = {
        pr: registeredRef(pr),
        head,
        item,
        title: view.title,
        passedAt,
        ...closes.length > 1 && { closes },
        ...refs.size && { refs: [...refs] },
      }
      out.found.push(old ? { ...hit, listedAs } : hit)
    } catch (error) {
      inspect.set(pr, old ?? listedAs)
      out.lines.push(`${GATE_SOURCE} could not read ${pr}: ${message(error)}`)
    }
  }

  // A hold follows the source number across pushes. Inspect after the last page, in either order.
  const eligible = new Set(out.found.map(({ pr }) => repoOf(pr)))
  const held = new Set<string>()
  for (const [pr, repo] of inspect) {
    if (!eligible.has(repo)) continue
    try {
      const view = await github.mergeView(pr)
      if (view.state === `CLOSED` || view.state === `MERGED`) continue
      if (view.author?.login !== install().owner || view.isCrossRepository) continue
      if (
        !requiresMergeCommit(view.title, view.headRefName) ||
        isMergeTrain(view.title, view.headRefName)
      ) continue
      if (view.state !== `OPEN` || !view.labels) throw new Error(`missing state or labels`)
      if (!view.labels.some(({ name }) => OWNER_LABELS.includes(name))) continue
      const lines = view.body && view.body.length <= TEXT_MAX ? view.body.split(/\r?\n/) : []
      const [agent, review, blank, ...sources] = lines
      if (
        agent !== `<!-- agent -->` || blank !== `` || !sources.length ||
        !/^Independent review passed on [a-f0-9]{40}\.\.[a-f0-9]{40}\.$/.test(review)
      ) throw new Error(`missing combined PR sources`)
      for (const line of sources) {
        const source = /^- #([1-9]\d*) at [a-f0-9]{40}$/.exec(line)
        if (!source) throw new Error(`invalid combined PR source`)
        held.add(`${repo}#${source[1]}`)
      }
    } catch (error) {
      eligible.delete(repo)
      out.lines.push(`${GATE_SOURCE} held ${repo}: could not check ${pr}: ${message(error)}`)
    }
  }
  out.found = out.found.filter(({ pr }) => eligible.has(repoOf(pr)) && !held.has(pr))
  return out
}

/** The registered project names, those off shadow mode first ({@link findGatePassed}). */
export async function sweptProjects(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<string[]> {
  const rows = await sql<{ project: string }[]>`
    SELECT project FROM queue_projects ORDER BY shadow, project`
  return rows.map((row) => row.project)
}

/**
 * The GitHub half, as of `now`, outside any transaction: skipped while the pass is paused (the own
 * pause with a live project, else the old engine's), or when the last sweep started under
 * {@link SWEEP_EVERY_MS} ago. The sweep's time is stored first,
 * in one statement that only one of two overlapping ticks can win, so the other reads nothing.
 * Only the winner gets `reserved`, so a tick that stops, throws or finds the merges paused can give
 * its own sweep back.
 * Between sweeps, the repositories owed a search of their own ({@link oweSweeps}) are claimed, one
 * of two overlapping ticks getting them, and only they are searched: `searched` names them, and the
 * last sweep's time stays. A full sweep owes nothing any more.
 * While `restLow` says few GitHub requests are left, no full sweep starts and the owed searches,
 * which a merge waits for, go on.
 * The registered projects (`queue_projects`, shadow ones too) name renamed repositories' PRs, the
 * ones off shadow mode first: a repository two projects were renamed to is the live project's, so
 * its PRs are merged and not only judged.
 * Never throws: a database failure is a line too.
 */
export async function sweepGates(
  deps: { sql: postgres.Sql; github: GitHub; restLow?(): boolean },
  now: Date,
): Promise<SweepFound & { reserved?: boolean; searched?: string[] }> {
  let reserved = false
  let searched: string[] | undefined
  let registered: string[]
  try {
    if (await readPassPause(deps.sql) !== null) return { found: [], lines: [] }
    const since = new Date(now.getTime() - SWEEP_EVERY_MS)
    const won = deps.restLow?.()
      ? []
      : await deps.sql`INSERT INTO gate_sweep (swept_at) VALUES (${now})
      ON CONFLICT (id) DO UPDATE SET swept_at = excluded.swept_at, owed = excluded.owed
      WHERE gate_sweep.swept_at <= ${since}
      RETURNING swept_at`
    if (won.length === 0) {
      // The row lock makes a second claim read the emptied list.
      const [claim] = await deps.sql<{ owed: string[] }[]>`
        WITH was AS (SELECT owed FROM gate_sweep WHERE cardinality(owed) > 0 FOR UPDATE)
        UPDATE gate_sweep SET owed = '{}' FROM was RETURNING was.owed`
      if (!claim) return { found: [], lines: [] }
      searched = claim.owed
    }
    reserved = true
    registered = await sweptProjects(deps.sql)
  } catch (error) {
    const lines = [`${GATE_SOURCE} failed: ${message(error)}`]
    return { reserved, searched, failed: true, found: [], lines }
  }
  return { reserved, searched, ...await findGatePassed(deps.github, registered, searched) }
}

/**
 * Makes the gate search of `repos` due again, for a pass that searched at `asOf` and merged
 * nothing of them. A full sweep that started since covers them, and with no sweep stored a full
 * one is due anyway.
 */
export async function oweSweeps(
  sql: postgres.Sql,
  repos: readonly string[],
  asOf: Date,
): Promise<void> {
  if (!repos.length) return
  await sql`UPDATE gate_sweep
    SET owed = ARRAY(SELECT DISTINCT unnest(owed || ${repos as string[]}::text[]))
    WHERE swept_at <= ${asOf}`
}

/**
 * The reference a run holds for each PR, including work this pass is starting. Index every
 * naming row, since several issues can share one PR. Runs can name either side of a rename.
 */
export function gateHolds(
  running: readonly RunningRun[],
  rows: Iterable<Pick<QueueItem, `issue` | `merges`>>,
  starting: string[] = [],
) {
  const key = (ref: string) => ref.toLowerCase()
  const issues = new Set(starting.map(key))
  const linked = new Set<string>()
  for (const run of running) {
    if (run.issue) issues.add(key(run.issue))
    for (const pr of run.prs ?? []) linked.add(key(pullUrl(pr)))
  }
  const naming = new Map<string, string[]>()
  for (const row of rows) {
    for (const { pr } of row.merges ?? []) {
      const refs = naming.get(key(pr)) ?? []
      refs.push(row.issue)
      naming.set(key(pr), refs)
    }
  }
  return ({ pr, item, closes = [], refs = [], listedAs }: GatePassed) => {
    const registered = key(pr)
    const repo = repoOf(registered)
    const alias = listedAs?.toLowerCase()
    const listed = (ref: string) => alias ? underRepo(ref, alias, repo) : ref
    if (linked.has(pullUrl(registered)) || linked.has(pullUrl(listed(registered)))) return pr
    const held = (ref: string) =>
      issues.has(underRepo(key(ref), repo, alias)) || issues.has(listed(key(ref)))
    return [item, pr, ...closes, ...refs].find(held) ?? naming.get(registered)?.find(held) ??
      (alias ? naming.get(listed(registered))?.find(held) : undefined)
  }
}

/**
 * Decides each PR {@link sweepGates} found, writing nothing: a `pr@head` adopted before is left
 * alone; one held by a run ({@link gateHolds}) is a `skipped` row and is not adopted, so the next
 * sweep tries it again; any other is a `would_start` row at rank 0 and is answered in `adopted` for
 * {@link saveAdoptions}. The rows take no lead slot and change no queue item: the old engine merges
 * in code.
 */
export async function adoptGates(
  tx: postgres.TransactionSql,
  found: readonly GatePassed[],
  running: readonly RunningRun[],
  items: readonly QueueItem[],
): Promise<{ decisions: Decision[]; adopted: GatePassed[] }> {
  const heldBy = gateHolds(running, items)
  const decisions: Decision[] = []
  const adopted: GatePassed[] = []
  for (const each of found) {
    const { pr, head, item } = each
    const [before] = await tx`SELECT 1 FROM gate_adoptions WHERE pr = ${pr} AND head = ${head}`
    if (before) continue
    const row = { project: projectOf(item), issue: item, rank: 0, waitsOn: [] }
    const held = heldBy(each)
    if (held) {
      const reason = `${GATE_SOURCE} left ${pr}: a run holds ${held}`
      decisions.push({ kind: DecisionKind.Skipped, reason, ...row })
      continue
    }
    const reason = `${GATE_SOURCE}: ${pr} passed its gate on ${head.slice(0, 7)}, so merge on ` +
      `green takes ${item}`
    decisions.push({ kind: DecisionKind.WouldStart, reason, ...row })
    adopted.push(each)
  }
  return { decisions, adopted }
}

/** Records the PRs {@link adoptGates} adopted, so no later pass decides them again. */
export async function saveAdoptions(
  tx: postgres.TransactionSql,
  adopted: readonly GatePassed[],
  now: Date,
): Promise<void> {
  for (const { pr, head } of adopted) {
    await tx`INSERT INTO gate_adoptions (pr, head, adopted_at) VALUES (${pr}, ${head}, ${now})
      ON CONFLICT DO NOTHING`
  }
}
