/**
 * The first step of a recorded release (docs/queue-releases.md, "The release's bump PR"), ported
 * from the old engine's `openBump` (`src/release.ts`): a `queued` row of `queue_releases` takes its
 * version from the highest stable number used by the recipe's first package, even if yanked,
 * plus its level or a higher queued level whose fix JSR's latest lacks. The recipe's `bump` runs
 * in the scratch worktree of `scratch-tree.ts` at `origin/main`, its change is committed as
 * `chore: release <version>`, pushed to `release/v<version>` and opened as a pull request; the row
 * then moves to `bump-pr`. When an open pull request of the owner's on another branch already
 * carries the subject, with or without `[WIP]`, the row follows that one instead: no second pull
 * request opens. The body of a pull request it opens lists the dependency floors (the
 * `npm:` and `jsr:` entries of `deno.jsonc` and every `deno.json` below it) the bump changes since the last
 * release tag on origin, majors first ({@link readFloors}); a read that fails says so and never
 * stops the bump. Before it saves a version, it asks GitHub whether the tag of JSR's
 * latest already contains the merge commit of the row's `source`; if so the row settles `done` at
 * that version with no bump, push or pull request. It runs in the dispatcher after the tick
 * commits, so neither the bump nor the push holds a transaction open.
 *
 * Each part is saved as soon as it is done, so a rerun never repeats it: the version first, then
 * the pushed head, before any pull request call. A rerun adopts a pushed branch whose tip is the
 * bump commit and holds only what the bump makes ({@link isPureBump}), or has a merged pull
 * request, and an open or merged pull request on the branch at the saved head, so a crash never
 * opens a second one. A closed pull request is never adopted: a branch with only that at its tip is
 * an abandoned release's leftover, deleted before a fresh bump ({@link deleteReleaseBranch}). The
 * other branches' pull requests are looked up before the bump and again right before a pull request
 * opens, since a bump takes minutes. Every save is guarded by the row still being
 * `queued`. A stop at any step is retried on the
 * next pass, up to `MAX_ATTEMPTS` times, and a JSR or pull request list it cannot read waits up to
 * `PENDING_MS`; past either, or at a stop no retry fixes, the row is `failed` (`release-stop.ts`).
 * While the project of the repository or of the issue is stopped, a row is held: no bump starts and
 * no pull request opens, and nothing fails (`releaseHold`).
 *
 * The recipe was checked by `recipe.ts` when the row was recorded: its `bump` is an argv array,
 * run as a child of `timeout`, never through a shell. Only numbers matching {@link VERSION}
 * enter the branch name.
 *
 * @module
 */
import { checkoutOf } from "@server/engine-settings/install.ts"
import { type } from "arktype"
import type postgres from "postgres"
import { readBoundedJson } from "@spy4x/net/bounded-body"
import type { GitHub } from "./github.ts"
import type { Recipe } from "./recipe.ts"
import { batchGate, readBatch, RELEASE_TITLE } from "./release-batch.ts"
import { recordBatches } from "./release-batch-record.ts"
import { baseTagOf, type Level, levelOf, order, rank, shippedIn, VERSION } from "./release-level.ts"
import { ISSUE_REF, projectOf } from "./refs.ts"
import {
  inScratchTree,
  pushHead,
  pushRef,
  type ScratchPorts,
  type Steps,
  stepsOf,
  StepStop,
  type Tree,
} from "./scratch-tree.ts"
import {
  announcing,
  FinalStop,
  reason,
  type ReleaseHold,
  releaseHold,
  sqlStopSaves,
  type StoppableRelease,
  stopRelease,
  type StopSaves,
  waitRelease,
} from "./release-stop.ts"
import { liveProjects } from "./store.ts"
import { ANSWER_MAX_BYTES, JSR_TIMEOUT_MS } from "./wakes.ts"

export { baseTagOf }

/** How long the recipe's bump may run before `timeout` stops it. */
export const BUMP_MS = 600_000
/** The time past {@link BUMP_MS} the bump's step still waits for `timeout` to end it. */
const BUMP_GRACE_MS = 10_000
/** The stages of a release in flight: while one holds its repository, no other bump opens. */
export const IN_FLIGHT = [`bump-pr`, `checks`, `tag-build`, `publish`]
/** A commit id as `git rev-parse` prints it. */
export const SHA = /^[0-9a-f]{40}$/

/** Throws a {@link FinalStop} when `repo` is no `owner/repo` the main checkout's path can take. */
export function checkRepo(repo: string): void {
  const checked = ISSUE_REF.exec(`${repo}#1`)?.[1]
  if (!checked || checked.split(`/`).some((part) => /^\.+$/.test(part))) {
    throw new FinalStop(`${repo.slice(0, 120)} is no owner/repo`)
  }
}

/** JSR's `meta.json` of a package, with its latest stable version. */
const JsrMeta = type({ latest: VERSION, "versions?": `unknown` })
const VersionMap = type(`object`).narrow((value) => !Array.isArray(value))

/** A `queued` release, as {@link queuedToOpen} reads it. */
export interface QueuedRelease extends StoppableRelease {
  issue: string
  /** The merged pull request that asked for the release, `owner/repo#n`. */
  source: string
  level: Level
  recipe: Recipe
  version: string | null
  head: string | null
  /**
   * The other `queued` rows of the repository, whatever their issue's project: `main` holds their
   * fixes too, so the bump ships them, a held one's included.
   */
  others: Pick<QueuedRelease, `source` | `level` | `repo` | `recipe`>[]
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
  /** The wait's clock stopped: a batch's wait never counts towards a limit. */
  unclock(id: string): Promise<boolean>
}

/** What a bump needs from the host. */
export interface BumpPorts {
  scratch: ScratchPorts
  github: Pick<
    GitHub,
    | `bumpView`
    | `tagContains`
    | `pullsOnBranch`
    | `openPullsTitled`
    | `createPull`
    | `mainFile`
    | `mergedPullTexts`
  >
  fetch: (input: string, init: RequestInit) => Promise<Response>
  saves: BumpSaves
  held: ReleaseHold
  now: () => Date
}

/** Opens the bump PR of every release that may open one now; answers what happened, in lines. */
export type ReleaseBumps = (target?: string) => Promise<string[]>

/** The next version after `latest` (`x.y.z`) at `level`. */
export function nextVersion(latest: string, level: Level): string {
  const [major, minor, patch] = latest.split(`.`).map(Number)
  if (level === `major`) return `${major + 1}.0.0`
  if (level === `minor`) return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

/**
 * The JSR metadata of package `name` (`@scope/pkg`), or `null` when it cannot be
 * read: a fetch error, a timeout, an answer other than 200, one over {@link ANSWER_MAX_BYTES}, no
 * JSON, or no `latest` of the form `x.y.z`.
 */
export async function jsrMeta(fetch: BumpPorts[`fetch`], name: string) {
  try {
    const response = await fetch(`https://jsr.io/${name}/meta.json`, {
      signal: AbortSignal.timeout(JSR_TIMEOUT_MS),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return null
    }
    const meta = JsrMeta(await readBoundedJson(response, { maxBytes: ANSWER_MAX_BYTES }))
    return meta instanceof type.errors ? null : meta
  } catch {
    return null
  }
}

/**
 * The highest stable version `meta` has used, yanked ones included, or `null` when its version
 * list cannot be read.
 */
export function highestUsed({ latest, versions = {} }: typeof JsrMeta.infer): string | null {
  if (!VersionMap.allows(versions)) return null
  let highest = latest
  for (const used of Object.keys(versions)) {
    if (VERSION.test(used) && order(used, highest) > 0) highest = used
  }
  return highest
}

/** The latest installable release, regardless of any higher yanked numbers. */
export async function jsrLatest(fetch: BumpPorts[`fetch`], name: string): Promise<string | null> {
  return (await jsrMeta(fetch, name))?.latest ?? null
}

/**
 * The `queued` releases that may open their bump now, at most one per repository, by repository:
 * of the rows whose issue's project is live, the oldest (by `created_at`, then `id`) of each
 * repository with no release {@link IN_FLIGHT} or `failed`: a failed one holds its repository
 * until `resolveFailed` (`release-stop.ts`) resolves it. A row with a saved version goes before an
 * older one without: it may have a pushed branch. A row with none that `passOver` answers true for
 * is left out, so the repository's next one may open. Each row carries the repository's other
 * `queued` rows ({@link QueuedRelease.others}), live or not, held or not.
 */
export async function queuedToOpen(
  sql: postgres.Sql,
  passOver?: (row: Omit<QueuedRelease, `others`>) => Promise<boolean>,
  target?: string,
): Promise<QueuedRelease[]> {
  const live = await liveProjects(sql)
  const holding = [...IN_FLIGHT, `failed`]
  const rows = await sql<Omit<QueuedRelease, `others`>[]>`
    SELECT id, repo, issue, source, level, recipe, version, head, attempts, since FROM queue_releases r
     WHERE stage = 'queued' AND repo = COALESCE(${target ?? null}, repo) AND NOT EXISTS (
       SELECT 1 FROM queue_releases o WHERE o.repo = r.repo AND o.stage IN ${sql(holding)})
     ORDER BY repo, version IS NULL, created_at, id`
  const open = new Map<string, QueuedRelease>()
  for (const row of rows) {
    if (!live.has(projectOf(row.issue)) || open.has(row.repo)) continue
    if (row.version === null && await passOver?.(row)) continue
    const others = rows.filter((other) => other.repo === row.repo && other.id !== row.id)
      .map(({ source, level, repo, recipe }) => ({ source, level, repo, recipe }))
    open.set(row.repo, { ...row, others })
  }
  return [...open.values()]
}

/** {@link BumpSaves} on `queue_releases`, each guarded by the row still being `queued`. */
export function sqlBumpSaves(sql: postgres.Sql, now: () => Date): BumpSaves {
  const changed = announcing(sql)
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
    unclock: async (id) =>
      changed(
        await sql`UPDATE queue_releases SET since = NULL, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'queued' AND since IS NOT NULL`,
      ),
  }
}

/** The bump commit's subject, which also marks a pushed branch as the tick's own. */
export const bumpSubject = (version: string): string => `chore: release ${version}`

/** The branch the tick pushes the bump of `version` to; a bump PR on another one is followed. */
export const releaseBranch = (version: string): string => `release/v${version}`

/** One `npm:` or `jsr:` entry of a manifest that differs between two releases. */
export interface Floor {
  /** The manifest, relative to the repository root. */
  file: string
  key: string
  /** The spec in the last release, `null` when the entry is new. */
  before: string | null
  /** The spec in the bump, `null` when the entry is gone. */
  after: string | null
  /** The first version number moved (the second, below 1.0). */
  major: boolean
}

/** What the body says of the floors: the changes since `base`, or why they could not be read. */
export type Floors = { base: string; floors: Floor[] } | { error: string }

/** The most floors the body lists; the rest is one line. */
const FLOORS_MAX = 50
/** A `"key": "npm:…"` or `"key": "jsr:…"` line of a diff, with its side. */
const FLOOR_LINE = /^([-+])\s*"([^"]+)":\s*"((?:npm|jsr):[^"]+)"/

/** The first two numbers of the version a spec asks for, or `null` when it names none. */
function numbersOf(spec: string): [number, number] | null {
  const found = /^(\d+)\.(\d+)/.exec(spec.slice(spec.lastIndexOf(`@`) + 1).replace(/^[\^~=]+/, ``))
  return found ? [Number(found[1]), Number(found[2])] : null
}

/**
 * The `npm:` and `jsr:` entries a `git diff` of manifests changed, paired by file and key, majors
 * first, then by file and key. An entry on both sides with the same spec (a moved line) is not one.
 */
export function parseFloors(diff: string): Floor[] {
  const pairs = new Map<string, Floor>()
  let file = ``
  for (const line of diff.split(`\n`)) {
    const header = /^(?:---|\+\+\+) [ab]\/(.+)$/.exec(line)
    if (header) file = header[1]
    const found = header ? null : FLOOR_LINE.exec(line)
    if (!found) continue
    const [, side, key, spec] = found
    const id = `${file}\0${key}`
    const pair = pairs.get(id) ?? { file, key, before: null, after: null, major: false }
    pair[side === `-` ? `before` : `after`] = spec
    pairs.set(id, pair)
  }
  const floors = [...pairs.values()].filter((pair) => pair.before !== pair.after)
  for (const pair of floors) {
    const [from, to] = [pair.before, pair.after].map((spec) => spec && numbersOf(spec))
    pair.major = !!from && !!to &&
      (from[0] !== to[0] || from[0] === 0 && from[1] !== to[1])
  }
  const order = (a: Floor, b: Floor) =>
    Number(b.major) - Number(a.major) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  return floors.sort(order)
}

/** `text` with no backtick, so a name from a repository's file cannot break out of its code span. */
const plain = (text: string) => text.replaceAll(`\``, ``)

/** The bump PR's body: the issue, and the dependency floors the bump moves ({@link Floors}). */
export function bumpBody(issue: string, floors: Floors): string {
  const head =
    `<!-- agent -->\nThe tick's release in code for ${issue}: the recipe's version bump.\n\n`
  if (`error` in floors) return `${head}Dependency floors: could not be read (${floors.error}).`
  const since = `Dependency floors since ${plain(floors.base)}:`
  if (!floors.floors.length) return `${head}${since} none.`
  const code = (spec: string | null) => `\`${plain(spec ?? ``)}\``
  const bullets = floors.floors.slice(0, FLOORS_MAX).map((f) => {
    const what = f.before && f.after
      ? `${code(f.before)} → ${code(f.after)}`
      : f.after
      ? `added ${code(f.after)}`
      : `removed ${code(f.before)}`
    return `- ${f.major ? `**Major:** ` : ``}${code(f.key)} in ${code(f.file)}: ${what}`
  })
  if (floors.floors.length > FLOORS_MAX) {
    bullets.push(`- and ${floors.floors.length - FLOORS_MAX} more`)
  }
  return `${head}${since}\n\n${bullets.join(`\n`)}`
}

/**
 * The floors the bump at `head` moves since the last release: the release's tag
 * ({@link baseTagOf} of what origin lists) against the pushed branch, in a scratch tree of its own,
 * over the root `deno.jsonc` and every `deno.json` below it. Never throws and never waits on more than its
 * steps' deadlines: any failure is the {@link Floors} `error`, one short line without a backtick.
 */
async function readFloors(
  ports: ScratchPorts,
  r: QueuedRelease,
  version: string,
  branch: string,
  head: string,
): Promise<Floors> {
  try {
    const steps = stepsOf(ports.run)
    const listed = await steps.step(
      `reading the release tags`,
      [`git`, `-C`, checkoutOf(r.repo), `ls-remote`, `--tags`, `origin`],
    )
    const base = baseTagOf(listed, r.recipe.tag, version)
    if (!base) return { error: `no earlier release tag` }
    const [from, to] = [`a`, `b`].map((side) =>
      `refs/ringmaster-next/release/${r.id}-floors-${side}`
    )
    const spec = {
      repo: r.repo,
      fetch: [`+refs/tags/${base}:${from}`, `+refs/heads/${branch}:${to}`],
      refs: [from, to],
      at: to,
      fetchStep: `fetching the floors`,
    }
    const diff = await inScratchTree(ports, steps, spec, async (tree) => {
      if (await commitOf(steps, tree) !== head) {
        throw new StepStop(`the branch tip is not the saved head`)
      }
      return await steps.step(
        `diffing the manifests`,
        tree.git(`diff`, from, to, `--`, `deno.jsonc`, `*/deno.json`),
      )
    })
    return { base, floors: parseFloors(diff) }
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ` `)
    return { error: plain(why).slice(0, 200) }
  }
}

/** The trimmed stdout of a step that must print one commit id. */
async function commitOf(steps: Steps, tree: Tree): Promise<string> {
  const head = (await steps.step(`reading the commit`, tree.git(`rev-parse`, `HEAD`))).trim()
  if (!SHA.test(head)) throw new StepStop(`git rev-parse HEAD printed no commit id`)
  return head
}

/** The commit `branch` of `repo` is at on origin, or `undefined` when origin has no such branch. */
async function branchTip(steps: Steps, repo: string, branch: string): Promise<string | undefined> {
  const listed = await steps.step(
    `reading the release branch`,
    [`git`, `-C`, checkoutOf(repo), `ls-remote`, `origin`, `refs/heads/${branch}`],
  )
  return listed.split(`\n`).map((line) => line.split(`\t`))
    .find(([, name]) => name === `refs/heads/${branch}`)?.[0]
}

/**
 * Deletes `release/v<version>` of `repo` on origin, only while it is at `sha`: a branch that is
 * absent or at another commit is left alone, as is any for a malformed `version` or `sha`. The
 * push holds a lease on `sha`, so a branch that moves meanwhile fails it, and runs the
 * repository's hook. Answers whether it deleted the branch. Throws when a step fails.
 */
export async function deleteReleaseBranch(
  ports: ScratchPorts,
  repo: string,
  version: string,
  sha: string,
): Promise<boolean> {
  if (!VERSION.test(version) || !SHA.test(sha)) return false
  checkRepo(repo)
  const steps = stepsOf(ports.run)
  const branch = releaseBranch(version)
  if (await branchTip(steps, repo, branch) !== sha) return false
  // The hook runs in a worktree, which needs a commit: main's.
  const main = `refs/ringmaster-next/release/drop-v${version}`
  const spec = {
    repo,
    fetch: [`+refs/heads/main:${main}`],
    refs: [main],
    at: main,
    fetchStep: `fetching main`,
  }
  const ref = `refs/heads/${branch}`
  await inScratchTree(
    ports,
    steps,
    spec,
    (tree) =>
      pushRef(ports, steps, tree, `:${ref}`, `deleting the release branch`, {
        origin: `origin`,
        lease: `${ref}:${sha}`,
      }),
  )
  return true
}

/** Runs the bump of `recipe` to `version` in the scratch tree `tree`. */
async function runBump(steps: Steps, tree: Tree, recipe: Recipe, version: string): Promise<void> {
  const bump = recipe.bump.map((word) => word.replaceAll(`{version}`, version))
  const bounded = [`timeout`, `--kill-after=5s`, `${BUMP_MS / 1000}s`, ...bump]
  await steps.step(`running the bump`, bounded, BUMP_MS + BUMP_GRACE_MS, tree.dir)
}

/**
 * Whether the commit `head`, which origin holds at the ref `source`, is exactly what `r`'s bump to
 * `version` makes: the bump runs at the merge base of `head` and `origin/main`, and its tree is
 * compared with `head`'s. The merge base, not main's tip, since main may have moved since `head`
 * was cut. `head` is unreviewed, so it is never checked out and nothing of it runs. Throws when
 * origin's `source` is not at `head` or a step fails.
 */
export async function isPureBump(
  scratch: ScratchPorts,
  r: Pick<QueuedRelease, `id` | `repo` | `recipe`>,
  version: string,
  source: string,
  head: string,
): Promise<boolean> {
  const steps = stepsOf(scratch.run)
  const [main, pushed] = [`main`, `pushed`].map((name) =>
    `refs/ringmaster-next/release/${r.id}-${name}`
  )
  const spec = {
    repo: r.repo,
    fetch: [`+refs/heads/main:${main}`, `+${source}:${pushed}`],
    refs: [main, pushed],
    at: main,
    fetchStep: `fetching the bump to compare`,
  }
  return await inScratchTree(scratch, steps, spec, async (tree) => {
    const read = async (name: string, ...args: string[]) =>
      (await steps.step(name, tree.git(...args))).trim()
    if (await read(`reading the fetched commit`, `rev-parse`, pushed) !== head) {
      throw new StepStop(`${source} on origin is not at ${head}`)
    }
    const base = await read(`finding the merge base`, `merge-base`, main, head)
    await read(`checking out the merge base`, `checkout`, `--detach`, base)
    await runBump(steps, tree, r.recipe, version)
    await read(`staging the bump`, `add`, `-A`)
    const made = await read(`writing the bump's tree`, `write-tree`)
    return made === await read(`reading the compared tree`, `rev-parse`, `${head}^{tree}`)
  })
}

/**
 * The pushed head of `r`'s bump on `branch`. When the branch already exists on origin with a tip
 * whose subject is {@link bumpSubject}, the tip is adopted as the leftover of a crash after the
 * push, unless every pull request at it is closed: that release was abandoned, so the branch is
 * deleted and bumped afresh. A tip with no merged pull request is adopted only when it is exactly
 * what the bump makes ({@link isPureBump}), since a session can push to the branch too; else the
 * release fails. Another subject stops the bump: the tick never overwrites a branch it did not
 * push. Returns `null` when the pull requests cannot be listed and `undefined` for a fresh bump.
 */
async function pushedHead(
  ports: BumpPorts,
  r: QueuedRelease,
  version: string,
  branch: string,
): Promise<string | null | undefined> {
  const { scratch, github } = ports
  const steps = stepsOf(scratch.run)
  const tip = await branchTip(steps, r.repo, branch)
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
    const head = await inScratchTree(scratch, steps, spec, async (tree) => {
      const found = await steps.step(
        `reading the branch's commit`,
        tree.git(`log`, `-1`, `--format=%s`),
      )
      if (found.trim() !== subject) {
        throw new FinalStop(`${branch} exists on origin with a commit the tick did not make`)
      }
      return await commitOf(steps, tree)
    })
    let pulls
    try {
      pulls = await github.pullsOnBranch(r.repo, branch)
    } catch {
      return null
    }
    const at = pulls.filter((pull) => pull.headRefOid === head)
    if (at.length === 0 || at.some((pull) => pull.state !== `closed`)) {
      if (at.some((pull) => pull.state === `merged`)) return head
      if (await isPureBump(scratch, r, version, `refs/heads/${branch}`, head)) return head
      throw new FinalStop(`${branch} exists on origin with changes the bump does not make`)
    }
    await deleteReleaseBranch(scratch, r.repo, version, head)
  }
}

/** Runs the bump on fresh main and pushes it without force. */
async function pushBump(scratch: BumpPorts[`scratch`], r: QueuedRelease, version: string) {
  const steps = stepsOf(scratch.run)
  const ref = `refs/ringmaster-next/release/${r.id}`
  const spec = {
    repo: r.repo,
    fetch: [`+refs/heads/main:${ref}`],
    refs: [ref],
    at: ref,
    fetchStep: `fetching main`,
  }
  return await inScratchTree(scratch, steps, spec, async (tree) => {
    await runBump(steps, tree, r.recipe, version)
    const status = await steps.step(`reading the bump's changes`, tree.git(`status`, `--porcelain`))
    if (!status.trim()) throw new StepStop(`the bump changed no file`)
    await steps.step(`staging the bump`, tree.git(`add`, `-A`))
    await steps.step(`committing the bump`, tree.git(`commit`, `-m`, bumpSubject(version)))
    await pushHead(scratch, steps, tree, releaseBranch(version), `pushing the bump`)
    return await commitOf(steps, tree)
  })
}

/**
 * Moves the `queued` release `r` to `bump-pr`, from wherever an earlier pass left it, or to `done`
 * when the latest published version already holds its fix ({@link shippedIn}), and answers what
 * happened, in lines. The highest used number is raised by `r`'s level or the highest level of
 * {@link QueuedRelease.others} above it whose fix latest does not hold yet. A saved version with no
 * head is computed again before a fresh push if already used or too low for a waiting level.
 * It is saved only when it changed. An open bump PR of the same version on
 * another branch is followed: the row moves to `bump-pr` with it, and no second one opens. Never
 * throws: a JSR, merge commit, compare or pull request list it cannot read is a wait, which fails
 * the row past `PENDING_MS`; a branch the tick did not push or a malformed saved version fails it
 * at once, and a stop at any other step is retried, up to `MAX_ATTEMPTS` times (`release-stop.ts`).
 */
export async function openBump(ports: BumpPorts, r: QueuedRelease): Promise<string[]> {
  const { saves, github } = ports
  const moved = [`release of ${r.repo} left queued meanwhile, so no bump opens`]
  // A save that moves the row on clears its clock, so a later wait in this pass starts a new one.
  let row = r
  const wait = (why: string, line: string) =>
    waitRelease(saves, row, `queued`, ports.now(), why, [line])
  const batchWait = async (why: string) => {
    if (row.since !== null) await saves.unclock(r.id)
    return [`release of ${r.repo} waits: ${why}`]
  }
  const held = (version: string | null, why: string) => [
    `release of ${r.repo}${version === null ? `` : ` ${version}`} held: ${why}`,
  ]
  const stopped = await ports.held(r, `queued`)
  if (stopped !== null) return held(r.version, stopped)
  try {
    checkRepo(r.repo)
    const unlisted = (version: string) => {
      const why = `could not list its pull requests`
      return wait(why, `release of ${r.repo} ${version}: ${why}`)
    }
    /** Follows the oldest open bump PR of this version on another branch, or `null` with none. */
    const follow = async (version: string) => {
      let titled
      try {
        titled = await github.openPullsTitled(r.repo, bumpSubject(version))
      } catch {
        return await unlisted(version)
      }
      const other = titled.find((pull) => pull.headRefName !== releaseBranch(version))
      if (!other) return null
      const pr = `${r.repo}#${other.number}`
      if (!await saves.opened(r.id, pr, other.headRefOid)) return moved
      return [`release of ${r.repo} ${version}: follows ${pr}`]
    }
    const recover = async (version: string) => {
      const followed = await follow(version)
      if (followed) return followed
      const head = await pushedHead(ports, r, version, releaseBranch(version))
      return head === null ? await unlisted(version) : head
    }
    let version = r.version
    if (version !== null && !VERSION.test(version)) {
      throw new FinalStop(`the saved version is no x.y.z`)
    }
    let recovered: string | undefined
    // A retry with no pushed head cuts from `main` again, which now holds every waiting fix.
    if (version !== null && r.head === null) {
      const stands = rank(levelOf(version))
      if (rank(r.level) > stands || r.others.some((other) => rank(other.level) > stands)) {
        version = null
      }
    }
    const checkedVersion = version
    if (r.head === null && version !== null) {
      const found = await recover(version)
      if (Array.isArray(found)) return found
      recovered = found
    }
    if (version === null || (r.head === null && !recovered)) {
      const name = r.recipe.jsr[0]
      const meta = await jsrMeta(ports.fetch, name)
      if (!meta) {
        const why = `JSR gives no latest version of ${name}`
        return await wait(why, `release of ${r.repo} waits: ${why}`)
      }
      const { latest, versions = {} } = meta
      if (!VersionMap.allows(versions)) {
        const why = `JSR gives no readable version list for ${name}`
        return await wait(why, `release of ${r.repo} waits: ${why}`)
      }
      if (version === null || version === latest || Object.hasOwn(versions, version)) {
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
        let level = r.level
        const higher = r.others.filter((other) => rank(other.level) > rank(r.level))
          .sort((a, b) => rank(b.level) - rank(a.level))
        for (const other of higher) {
          const inLatest = await shippedIn(github, other, latest)
          if (typeof inLatest === `string`) {
            return await wait(inLatest, `release of ${r.repo} waits: ${inLatest}`)
          }
          if (!inLatest) {
            level = other.level
            break
          }
        }
        const { batch } = r.recipe
        let read = null
        if (batch) {
          try {
            read = await readBatch(ports.scratch.run, r, `main`)
          } catch (error) {
            return await batchWait(`could not read its unreleased commits: ${reason(error)}`)
          }
          if (read?.level && rank(read.level) > rank(level)) level = read.level
        }
        version = nextVersion(highestUsed(meta)!, level)
        if (!VERSION.test(version)) throw new FinalStop(`the next version is no x.y.z`)
        // Only a row with no saved version waits for its batch.
        if (batch && read && r.version === null) {
          let open
          try {
            open = await github.openPullsTitled(r.repo, RELEASE_TITLE)
          } catch {
            return await batchWait(`could not list its pull requests`)
          }
          const gate = batchGate(open, read, batch.everyHours, version, ports.now())
          if (`wait` in gate) return await batchWait(gate.wait)
        }
        // Saving clears the wait's clock, so a version computed again and unchanged is not saved.
        if (version !== r.version) {
          if (!await saves.version(r.id, version)) return moved
          row = { ...row, since: null }
        }
      }
    }
    const branch = releaseBranch(version)
    const subject = bumpSubject(version)
    const name = `release of ${r.repo} ${version}`
    let head = r.head
    if (head === null) {
      if (version !== checkedVersion) {
        const found = await recover(version)
        if (Array.isArray(found)) return found
        recovered = found
      }
      head = recovered ?? await pushBump(ports.scratch, r, version)
      if (!await saves.head(r.id, head)) return moved
      row = { ...row, since: null }
    }
    let pulls
    try {
      pulls = await github.pullsOnBranch(r.repo, branch)
    } catch {
      return await unlisted(version)
    }
    const at = pulls.filter((pull) => pull.headRefOid === head)
    const found = at.find((pull) => pull.state !== `closed`)
    if (!found) {
      const followed = await follow(version)
      if (followed) return followed
      // Someone abandoned this very release: `release-stop.ts` then frees its repository.
      if (at.length > 0) throw new FinalStop(`${r.repo}#${at[0].number} was closed unmerged`)
    }
    let pr = found && `${r.repo}#${found.number}`
    if (!pr) {
      const body = bumpBody(r.issue, await readFloors(ports.scratch, r, version, branch, head))
      // The bump takes minutes, so a stop may be set since.
      const why = await ports.held(row, `queued`)
      if (why !== null) return held(version, why)
      pr = await github.createPull(r.repo, `main`, branch, subject, body)
    }
    if (!await saves.opened(r.id, pr, head)) return moved
    return [`${name}: opened ${pr}`]
  } catch (error) {
    return await stopRelease(saves, row, `queued`, error)
  }
}

/**
 * This host's release bumps: each pass records the batches that may open
 * ({@link recordBatches}), then opens the bump of every release {@link queuedToOpen}
 * answers, one repository after another, through `ports` and the saves on `sql`. Never throws: a
 * failed read is one line.
 */
export function releaseBumper(
  sql: postgres.Sql,
  ports: Omit<BumpPorts, `saves` | `held` | `now`>,
  now: () => Date,
): ReleaseBumps {
  const saves = sqlBumpSaves(sql, now)
  const held = releaseHold(sql, now)
  return async (target) => {
    const lines: string[] = []
    const passOver = async (row: Omit<QueuedRelease, `others`>) => {
      const why = await held(row, `queued`)
      if (why !== null) lines.push(`release of ${row.repo} held: ${why}`)
      return why !== null
    }
    lines.push(...await recordBatches(sql, { ...ports, held, now }, target))
    let rows: QueuedRelease[]
    try {
      rows = await queuedToOpen(sql, passOver, target)
    } catch (error) {
      return [`releases not read: ${error instanceof Error ? error.message : String(error)}`]
    }
    for (const row of rows) lines.push(...await openBump({ ...ports, saves, held, now }, row))
    return lines
  }
}
