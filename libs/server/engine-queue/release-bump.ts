/**
 * The first step of a recorded release (docs/engine-queue.md, "The release's bump PR"), ported
 * from the old engine's `openBump` (`src/release.ts`): a `queued` row of `queue_releases` takes its
 * version from JSR's latest of the recipe's first package plus its level, the recipe's `bump` runs
 * in the scratch worktree of `scratch-tree.ts` at `origin/main`, its change is committed as
 * `chore: release <version>`, pushed to `release/v<version>` and opened as a pull request; the row
 * then moves to `bump-pr`. Before it saves a version, it asks GitHub whether the tag of JSR's
 * latest already contains the merge commit of the row's `source`; if so the row settles `done` at
 * that version with no bump, push or pull request. It runs in the dispatcher after the tick
 * commits, so neither the bump nor the push holds a transaction open.
 *
 * Each part is saved as soon as it is done, so a rerun never repeats it: the version first, then
 * the pushed head, before any pull request call. A rerun adopts a pushed branch whose tip is the
 * bump commit, and a pull request on the branch at the saved head, so a crash never opens a second
 * one. Every save is guarded by the row still being `queued`. A stop at any step is retried on the
 * next pass, up to `MAX_ATTEMPTS` times, and a JSR or pull request list it cannot read waits up to
 * `PENDING_MS`; past either, or at a stop no retry fixes, the row is `failed` (`release-stop.ts`).
 *
 * The recipe was checked by `recipe.ts` when the row was recorded: its `bump` is an argv array,
 * run as a child of `timeout`, never through a shell. The version comes only from JSR's `latest`
 * matching {@link JsrLatest}, so the branch name is always safe.
 *
 * @module
 */
import { checkoutOf } from "@server/engine-settings/install.ts"
import { type } from "arktype"
import type postgres from "postgres"
import { readBoundedJson } from "@spy4x/net/bounded-body"
import type { GitHub } from "./github.ts"
import type { Recipe } from "./recipe.ts"
import { ISSUE_REF, projectOf } from "./refs.ts"
import {
  inScratchTree,
  pushHead,
  type ScratchPorts,
  type Steps,
  stepsOf,
  StepStop,
  type Tree,
} from "./scratch-tree.ts"
import {
  FinalStop,
  sqlStopSaves,
  type StoppableRelease,
  stopRelease,
  type StopSaves,
  waitRelease,
} from "./release-stop.ts"
import { liveProjects } from "./store.ts"
import { ANSWER_MAX_BYTES, JSR_TIMEOUT_MS } from "./wakes.ts"

/** How long the recipe's bump may run before `timeout` stops it. */
export const BUMP_MS = 600_000
/** The time past {@link BUMP_MS} the bump's step still waits for `timeout` to end it. */
const BUMP_GRACE_MS = 10_000
/** The stages of a release in flight: while one holds its repository, no other bump opens. */
export const IN_FLIGHT = [`bump-pr`, `checks`, `tag-build`, `publish`]
/** A commit id as `git rev-parse` prints it. */
export const SHA = /^[0-9a-f]{40}$/
/** A version as the bump writes it. */
export const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/

/** Throws a {@link FinalStop} when `repo` is no `owner/repo` the main checkout's path can take. */
export function checkRepo(repo: string): void {
  const checked = ISSUE_REF.exec(`${repo}#1`)?.[1]
  if (!checked || checked.split(`/`).some((part) => /^\.+$/.test(part))) {
    throw new FinalStop(`${repo.slice(0, 120)} is no owner/repo`)
  }
}

/** JSR's `meta.json` of a package, with its latest stable version. */
const JsrLatest = type({ latest: VERSION })

/** How big a release is. */
export type Level = `patch` | `minor` | `major`

/** A `queued` release, as {@link queuedToOpen} reads it. */
export interface QueuedRelease extends StoppableRelease {
  issue: string
  /** The merged pull request that asked for the release, `owner/repo#n`. */
  source: string
  level: Level
  recipe: Recipe
  version: string | null
  head: string | null
}

/**
 * Saves one finished part of a bump, or its stop; each answers whether the row was still `queued`.
 * The version and the head clear the wait's clock, since the next wait is another one.
 */
export interface BumpSaves extends StopSaves {
  version(id: string, version: string): Promise<boolean>
  head(id: string, head: string): Promise<boolean>
  /**
   * The bump PR `pr` at `head`: the row moves to `bump-pr`, `since` now, `attempts` 0, its error
   * cleared.
   */
  opened(id: string, pr: string, head: string): Promise<boolean>
  /**
   * The release's fix already shipped in the published `version`: the row moves to `done` with no
   * bump, `since` now, `attempts` 0, its error cleared.
   */
  published(id: string, version: string): Promise<boolean>
}

/** What a bump needs from the host. */
export interface BumpPorts {
  scratch: ScratchPorts
  github: Pick<GitHub, `bumpView` | `tagContains` | `pullsOnBranch` | `createPull`>
  fetch: (input: string, init: RequestInit) => Promise<Response>
  saves: BumpSaves
  now: () => Date
}

/** Opens the bump PR of every release that may open one now; answers what happened, in lines. */
export type ReleaseBumps = () => Promise<string[]>

/** The next version after `latest` (`x.y.z`) at `level`. */
export function nextVersion(latest: string, level: Level): string {
  const [major, minor, patch] = latest.split(`.`).map(Number)
  if (level === `major`) return `${major + 1}.0.0`
  if (level === `minor`) return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

/**
 * The latest stable version of the JSR package `name` (`@scope/pkg`), or `null` when it cannot be
 * read: a fetch error, a timeout, an answer other than 200, one over {@link ANSWER_MAX_BYTES}, no
 * JSON, or no `latest` of the form `x.y.z`.
 */
export async function jsrLatest(fetch: BumpPorts[`fetch`], name: string): Promise<string | null> {
  try {
    const response = await fetch(`https://jsr.io/${name}/meta.json`, {
      signal: AbortSignal.timeout(JSR_TIMEOUT_MS),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return null
    }
    const meta = JsrLatest(await readBoundedJson(response, { maxBytes: ANSWER_MAX_BYTES }))
    return meta instanceof type.errors ? null : meta.latest
  } catch {
    return null
  }
}

/**
 * The `queued` releases that may open their bump now, at most one per repository, by repository:
 * of the rows whose issue's project is live, the oldest (by `created_at`, then `id`) of each
 * repository with no release {@link IN_FLIGHT} or `failed`: a failed one holds its repository
 * until `resolveFailed` (`release-stop.ts`) resolves it.
 */
export async function queuedToOpen(sql: postgres.Sql): Promise<QueuedRelease[]> {
  const live = await liveProjects(sql)
  const holding = [...IN_FLIGHT, `failed`]
  const rows = await sql<QueuedRelease[]>`
    SELECT id, repo, issue, source, level, recipe, version, head, attempts, since FROM queue_releases r
     WHERE stage = 'queued' AND NOT EXISTS (
       SELECT 1 FROM queue_releases o WHERE o.repo = r.repo AND o.stage IN ${sql(holding)})
     ORDER BY repo, created_at, id`
  const seen = new Set<string>()
  return rows.filter((row) => {
    if (!live.has(projectOf(row.issue)) || seen.has(row.repo)) return false
    seen.add(row.repo)
    return true
  })
}

/** {@link BumpSaves} on `queue_releases`, each guarded by the row still being `queued`. */
export function sqlBumpSaves(sql: postgres.Sql, now: () => Date): BumpSaves {
  const changed = (result: { count: number }) => result.count > 0
  return {
    ...sqlStopSaves(sql, now),
    version: async (id, version) =>
      changed(
        await sql`UPDATE queue_releases SET version = ${version}, since = NULL,
            updated_at = ${now()}
          WHERE id = ${id} AND stage = 'queued'`,
      ),
    head: async (id, head) =>
      changed(
        await sql`UPDATE queue_releases SET head = ${head}, since = NULL, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'queued'`,
      ),
    opened: async (id, pr, head) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'bump-pr', pr = ${pr}, head = ${head},
            bump = ${sql.json({ pr, head })}, error = NULL, attempts = 0, since = ${now()},
            updated_at = ${now()}
          WHERE id = ${id} AND stage = 'queued'`,
      ),
    published: async (id, version) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'done', version = ${version}, error = NULL,
            attempts = 0, since = ${now()}, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'queued'`,
      ),
  }
}

/** The bump commit's subject, which also marks a pushed branch as the tick's own. */
export const bumpSubject = (version: string): string => `chore: release ${version}`

/** The bump PR's body. */
export const bumpBody = (issue: string): string =>
  `<!-- agent -->\nThe tick's release in code for ${issue}: the recipe's version bump.`

/** The trimmed stdout of a step that must print one commit id. */
async function commitOf(steps: Steps, tree: Tree): Promise<string> {
  const head = (await steps.step(`reading the commit`, tree.git(`rev-parse`, `HEAD`))).trim()
  if (!SHA.test(head)) throw new StepStop(`git rev-parse HEAD printed no commit id`)
  return head
}

/**
 * The pushed head of `r`'s bump on `branch`. When the branch already exists on origin, its tip is
 * adopted if its subject is {@link bumpSubject}, the leftover of a crash after the push, and
 * otherwise the bump stops: the tick never overwrites a branch it did not push. Else the recipe's
 * bump runs at `origin/main`, its change is committed and pushed, never forced.
 */
async function pushedHead(ports: ScratchPorts, r: QueuedRelease, version: string, branch: string) {
  const steps = stepsOf(ports.run)
  const main = checkoutOf(r.repo)
  const listed = await steps.step(
    `reading the release branch`,
    [`git`, `-C`, main, `ls-remote`, `origin`, `refs/heads/${branch}`],
  )
  const tip = listed.split(`\n`).map((line) => line.split(`\t`))
    .find(([, name]) => name === `refs/heads/${branch}`)?.[0]
  const ref = `refs/ringmaster-next/release/${r.id}`
  const subject = bumpSubject(version)
  if (tip !== undefined) {
    const spec = {
      repo: r.repo,
      fetch: [`+refs/heads/${branch}:${ref}`],
      refs: [ref],
      at: ref,
      fetchStep: `fetching the release branch`,
    }
    return await inScratchTree(ports, steps, spec, async (tree) => {
      const found = await steps.step(
        `reading the branch's commit`,
        tree.git(`log`, `-1`, `--format=%s`),
      )
      if (found.trim() !== subject) {
        throw new FinalStop(`${branch} exists on origin with a commit the tick did not make`)
      }
      return await commitOf(steps, tree)
    })
  }
  const spec = {
    repo: r.repo,
    fetch: [`+refs/heads/main:${ref}`],
    refs: [ref],
    at: ref,
    fetchStep: `fetching main`,
  }
  return await inScratchTree(ports, steps, spec, async (tree) => {
    const bump = r.recipe.bump.map((word) => word.replaceAll(`{version}`, version))
    const bounded = [`timeout`, `--kill-after=5s`, `${BUMP_MS / 1000}s`, ...bump]
    await steps.step(`running the bump`, bounded, BUMP_MS + BUMP_GRACE_MS, tree.dir)
    const status = await steps.step(`reading the bump's changes`, tree.git(`status`, `--porcelain`))
    if (!status.trim()) throw new StepStop(`the bump changed no file`)
    await steps.step(`staging the bump`, tree.git(`add`, `-A`))
    await steps.step(`committing the bump`, tree.git(`commit`, `-m`, subject))
    await pushHead(ports, steps, tree, branch, `pushing the bump`)
    return await commitOf(steps, tree)
  })
}

/**
 * Whether the published version `latest` already holds `r`'s fix: whether GitHub's tag of `latest`
 * (the recipe's `tag`) contains the merge commit of `r.source`. A source with no merge commit or a
 * tag GitHub does not have answers `false`, since neither changes on a later pass; a read that
 * fails answers why, for a wait, since the next pass may read it.
 */
async function shippedIn(
  github: BumpPorts[`github`],
  r: QueuedRelease,
  latest: string,
): Promise<boolean | string> {
  let commit
  try {
    commit = (await github.bumpView(r.source)).mergeCommit?.oid
  } catch {
    return `could not read the merge commit of ${r.source}`
  }
  if (!commit) return false
  const tag = r.recipe.tag.replaceAll(`{version}`, latest)
  try {
    return await github.tagContains(r.repo, tag, commit) === true
  } catch {
    return `could not compare ${tag} with the merge commit of ${r.source}`
  }
}

/**
 * Moves the `queued` release `r` to `bump-pr`, from wherever an earlier pass left it, or to `done`
 * when the latest published version already holds its fix ({@link shippedIn}), and answers what
 * happened, in lines. Never throws: a JSR, merge commit, compare or pull request list it cannot
 * read is a wait, which fails the row past `PENDING_MS`; a branch the tick did not push or a malformed saved version
 * fails it at once, and a stop at any other step is retried, up to `MAX_ATTEMPTS` times
 * (`release-stop.ts`).
 */
export async function openBump(ports: BumpPorts, r: QueuedRelease): Promise<string[]> {
  const { saves, github } = ports
  const moved = [`release of ${r.repo} left queued meanwhile, so no bump opens`]
  // A save that moves the row on clears its clock, so a later wait in this pass starts a new one.
  let row = r
  const wait = (why: string, line: string) =>
    waitRelease(saves, row, `queued`, ports.now(), why, [line])
  try {
    checkRepo(r.repo)
    let version = r.version
    if (version === null) {
      const name = r.recipe.jsr[0]
      const latest = await jsrLatest(ports.fetch, name)
      if (!latest) {
        const why = `JSR gives no latest version of ${name}`
        return await wait(why, `release of ${r.repo} waits: ${why}`)
      }
      const shipped = await shippedIn(github, r, latest)
      if (typeof shipped === `string`) {
        return await wait(shipped, `release of ${r.repo} waits: ${shipped}`)
      }
      if (shipped) {
        if (!await saves.published(r.id, latest)) return moved
        return [
          `release of ${r.repo}: ${r.source} already shipped in ${latest}, settled done without a bump`,
        ]
      }
      version = nextVersion(latest, r.level)
      if (!await saves.version(r.id, version)) return moved
      row = { ...row, since: null }
    }
    if (!VERSION.test(version)) throw new FinalStop(`the saved version is no x.y.z`)
    const branch = `release/v${version}`
    let head = r.head
    if (head === null) {
      head = await pushedHead(ports.scratch, r, version, branch)
      if (!await saves.head(r.id, head)) return moved
      row = { ...row, since: null }
    }
    let pulls
    try {
      pulls = await github.pullsOnBranch(r.repo, branch)
    } catch {
      const why = `could not list its pull requests`
      return await wait(why, `release of ${r.repo} ${version}: ${why}`)
    }
    const found = pulls.find((pull) => pull.headRefOid === head)
    const pr = found
      ? `${r.repo}#${found.number}`
      : await github.createPull(r.repo, `main`, branch, bumpSubject(version), bumpBody(r.issue))
    if (!await saves.opened(r.id, pr, head)) return moved
    return [`release of ${r.repo} ${version}: opened ${pr}`]
  } catch (error) {
    return await stopRelease(saves, row, `queued`, error)
  }
}

/**
 * This host's release bumps: each pass opens the bump of every release {@link queuedToOpen}
 * answers, one repository after another, through `ports` and the saves on `sql`. Never throws: a
 * failed read is one line.
 */
export function releaseBumper(
  sql: postgres.Sql,
  ports: Omit<BumpPorts, `saves` | `now`>,
  now: () => Date,
): ReleaseBumps {
  const saves = sqlBumpSaves(sql, now)
  return async () => {
    let rows: QueuedRelease[]
    try {
      rows = await queuedToOpen(sql)
    } catch (error) {
      return [`releases not read: ${error instanceof Error ? error.message : String(error)}`]
    }
    const lines: string[] = []
    for (const row of rows) lines.push(...await openBump({ ...ports, saves, now }, row))
    return lines
  }
}
