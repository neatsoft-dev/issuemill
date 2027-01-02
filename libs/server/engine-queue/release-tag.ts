/**
 * The second step of a recorded release (docs/queue-releases.md, "The release's merge and tag"),
 * ported from the old engine's `mergeBump` and `checkAndTag` (`src/release.ts`). A `bump-pr` row
 * whose bump PR is green at the head the bump saved is squash-merged there, and its squash commit
 * saved as the row moves to `checks`. A `checks` row runs each recipe check in the scratch
 * worktree of `scratch-tree.ts` at that commit, then pushes the tag `recipe.tag` on it, and moves
 * to `tag-build`. A bump PR on another branch than the tick's is a followed one, opened by the
 * owner's session: it is merged at the head just read, only when the review marker names that head
 * or it changes nothing but the version bump, and waits while it is a draft or `[WIP]`. A batched
 * recipe's own bump PR that needs a higher version is dropped and its row queued again.
 * It runs in the dispatcher after the tick commits, before the bump of the next
 * release (`release-bump.ts`), so neither the checks nor the push holds a transaction open.
 *
 * A rerun never repeats a part: a bump PR GitHub shows merged is adopted with its squash commit,
 * and a tag origin already has at the squash commit is adopted with no check run. Every save is
 * guarded by the row still being in the stage the step read. A stop the PR or the checks decide
 * fails the row at once. A check deadline or failed merge, fetch, scratch tree or push is retried
 * up to `MAX_ATTEMPTS` times. A wait fails past its limit (`release-stop.ts`). Right before the first
 * check the row's error says the checks started, and that counts one attempt, so a pass killed
 * mid-checks (the dispatcher's watchdog) leaves an error too. A `checks` row with that error first
 * adopts a tag origin has at its squash commit, a crash after the push; otherwise it runs the
 * checks again, or, after `MAX_ATTEMPTS` starts, fails. The tag's build and publish follow in
 * `release-publish.ts`.
 *
 * While the project of the repository or of the issue is stopped, a row is held: no merge, check or
 * tag push, and nothing fails ({@link releaseHold}). A tag already pushed is still adopted.
 *
 * The recipe was checked by `recipe.ts` when the row was recorded: each check is an argv array,
 * run as a child of `timeout`, never through a shell. GitHub's answers are checked by arktype
 * (`BumpView`), and the squash commit must be a 40-hex id on origin's main before any check runs.
 *
 * @module
 */
import { join } from "@std/path"
import type postgres from "postgres"
import { checkoutOf, install } from "@server/engine-settings/install.ts"
import { checkState, type GitHub, isTitled } from "./github.ts"
import { gatePassedHead } from "./gate-sweep.ts"
import {
  type CheckRule,
  checksHold,
  currentChecks,
  MANUAL_ONLY,
  MERGING_OFF,
  NO_RULE,
  redChecks,
} from "./merge-green.ts"
import type { Recipe } from "./recipe.ts"
import { projectOf } from "./refs.ts"
import {
  type BumpPorts,
  bumpSubject,
  checkRepo,
  deleteReleaseBranch,
  isPureBump,
  jsrLatest,
  releaseBranch,
  SHA,
} from "./release-bump.ts"
import { readBatch } from "./release-batch.ts"
import { type Level, levelOf, rank, VERSION } from "./release-level.ts"
import {
  announcing,
  failRelease,
  FinalStop,
  type Limit,
  MAX_ATTEMPTS,
  PENDING_MS,
  QUEUE_LIMIT,
  reason,
  type ReleaseHold,
  releaseHold,
  retryRelease,
  sqlStopSaves,
  type StoppableRelease,
  stopRelease,
  type StopSaves,
  waitRelease,
} from "./release-stop.ts"
import { inScratchTree, pushRef, safeBranch, type ScratchPorts, stepsOf } from "./scratch-tree.ts"
import { checkRules, liveProjects, manualOnly } from "./store.ts"

/** How long one recipe check may run before `timeout` stops it. */
export const CHECK_MS = 600_000
const READINESS_MS = 30_000
/** The time past {@link CHECK_MS} the check's step still waits for `timeout` to end it. */
const CHECK_GRACE_MS = 10_000

/** A release in `bump-pr` or `checks`, as {@link releasesAt} reads it. */
export interface MergingRelease extends StoppableRelease {
  issue: string
  source: string
  recipe: Recipe
  version: string | null
  pr: string | null
  head: string | null
  mergeCommit: string | null
  /** Why the step stopped last, or that its checks started and did not finish. */
  error: string | null
  /** The rule of `repo`'s own project for the checks on the bump PR's head. */
  checks: CheckRule
}

/** The stages this step moves a release out of. */
export type TagStage = `bump-pr` | `checks`

/**
 * Saves one finished part, or a stop; each answers whether the row was still in the stage it
 * left. A save that moves the row on sets `since` now and `attempts` 0, and clears its error.
 */
export interface TagSaves extends StopSaves {
  /** The bump PR merged as `commit`: `bump-pr` → `checks`. */
  merged(id: string, commit: string): Promise<boolean>
  /**
   * A batched release that needs a higher version, its branch deleted: `bump-pr` → `queued` with
   * no version, PR or head.
   */
  recut(id: string): Promise<boolean>
  /** The tag `tag` pushed: `checks` → `tag-build`. */
  tagged(id: string, tag: string): Promise<boolean>
  /**
   * Right before the first check: saves on a `checks` row that its checks started now, as its
   * `attempts`th try.
   */
  checking(id: string, attempts: number): Promise<boolean>
}

/** What the merge and the tag need from the host. */
export interface TagPorts {
  manualOnly(project: string): Promise<boolean>
  scratch: ScratchPorts
  github: Pick<GitHub, `bumpView` | `mergePull` | `tagContains`>
  fetch: BumpPorts[`fetch`]
  queued(repo: string): Promise<{ source: string; level: Level }[]>
  saves: TagSaves
  held: ReleaseHold
  now: () => Date
  /**
   * The followed PRs' heads the bump comparison refused, by release id, so one head is compared
   * once; held in memory, so a restart compares it again.
   */
  refused: Map<string, string>
}

/**
 * The releases in `stage` whose issue's project is live, by repository, with their last errors.
 */
export async function releasesAt(
  sql: postgres.Sql,
  stage: TagStage,
  target?: string,
): Promise<MergingRelease[]> {
  const live = await liveProjects(sql)
  const rules = await checkRules(sql)
  const rows = await sql<Omit<MergingRelease, `checks`>[]>`
    SELECT id, repo, issue, source, recipe, version, pr, head, merge_commit AS "mergeCommit", error,
           attempts, since
      FROM queue_releases
     WHERE stage = ${stage} AND repo = COALESCE(${target ?? null}, repo)
     ORDER BY repo, created_at, id`
  return rows.filter((row) => live.has(projectOf(row.issue)))
    .map((row) => ({ ...row, checks: rules.get(row.repo.split(`/`)[1]) ?? NO_RULE }))
}

/** {@link TagSaves} on `queue_releases`, each guarded by the stage the row leaves. */
export function sqlTagSaves(sql: postgres.Sql, now: () => Date): TagSaves {
  const changed = announcing(sql)
  return {
    ...sqlStopSaves(sql, now),
    merged: async (id, commit) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'checks', merge_commit = ${commit},
            error = NULL, attempts = 0, since = ${now()}, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'bump-pr'`,
      ),
    recut: async (id) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'queued', version = NULL, pr = NULL,
            head = NULL, bump = NULL, error = NULL, since = NULL, attempts = 0,
            updated_at = ${now()}
          WHERE id = ${id} AND stage = 'bump-pr'`,
      ),
    tagged: async (id, tag) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'tag-build', tag = ${tag}, since = ${now()},
            error = NULL, attempts = 0, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'checks'`,
      ),
    checking: async (id, attempts) =>
      changed(
        await sql`UPDATE queue_releases
            SET error = ${checksStarted(now())}, attempts = ${attempts}, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'checks'`,
      ),
  }
}

/** The start of the error a `checks` row holds while its checks run. */
const CHECKS_STARTED = `the checks step stopped: started at `

/** The error a `checks` row holds while its checks run, so a killed pass leaves a trace. */
export const checksStarted = (at: Date) => `${CHECKS_STARTED}${at.toISOString()} and did not finish`

/** The squash commit of a merged bump PR, or `null` when GitHub gives no commit id. */
const squashOf = (view: { state: string; mergeCommit: { oid: string } | null }) =>
  view.state === `MERGED` && SHA.test(view.mergeCommit?.oid ?? ``) ? view.mergeCommit!.oid : null

/** A retained bump can predate the fix, even when its version and checks match. */
async function missingSource({ github }: TagPorts, r: MergingRelease, commit: string) {
  const source = await github.bumpView(r.source).then(squashOf).catch(() => null)
  const included = source && await github.tagContains(r.repo, commit, source).catch(() => null)
  if (included === null) return `could not verify ${r.source} in ${commit}`
  return included ? null : `${commit} does not contain ${r.source}`
}

/**
 * Compare main before merging and the immutable squash before tagging, including held rows and, for
 * a batched recipe, the commits since the release before this one. `higher` says `at` needs a
 * higher version; without it a read failed.
 */
async function higherChange(
  ports: TagPorts,
  r: MergingRelease,
  at: string,
): Promise<{ why: string; higher: boolean } | null> {
  const { github } = ports
  const level = levelOf(r.version!)
  const unread = (why: string) => ({ why, higher: false })
  let latest
  try {
    for (const row of await ports.queued(r.repo)) {
      if (rank(row.level) <= rank(level)) continue
      const oid = squashOf(await github.bumpView(row.source))
      const included = oid && await github.tagContains(r.repo, at, oid)
      if (included === false) continue
      if (!oid || !included) return unread(`could not verify ${row.source} in ${at}`)
      latest ??= await jsrLatest(ports.fetch, r.recipe.jsr[0])
      if (!latest) return unread(`could not read the latest version of ${r.recipe.jsr[0]}`)
      const tag = r.recipe.tag.replaceAll(`{version}`, latest)
      if (!await github.tagContains(r.repo, tag, oid)) {
        const why = `${at} includes ${row.source}, which needs a ${row.level} release`
        return { why, higher: true }
      }
    }
    if (r.recipe.batch) {
      const read = await readBatch(ports.scratch.run, r, at, r.version!)
      if (read?.level && rank(read.level) > rank(level)) {
        return { why: `${at} holds commits that need a ${read.level} release`, higher: true }
      }
    }
    return null
  } catch {
    return unread(`could not verify queued changes in ${at}`)
  }
}

/**
 * Moves the `bump-pr` release `r` to `checks` and answers what happened, in lines. A bump PR on
 * the tick's own branch that GitHub shows merged at the saved head is adopted; an open one is
 * squash-merged at that head when
 * its checks are green, then read again for its squash commit. While its repository's merging on
 * green is off (`r.checks.merging`), an open one is only a line and the row stays as it is, so the
 * release waits for a person to merge it, however long that takes. Never throws. A conflict and a
 * check that never came are a wait, which fails the row past `PENDING_MS` since it entered
 * `bump-pr`. A running check, an unreadable PR and a state GitHub has not settled wait up to
 * `QUEUE_MS`: a check may sit in a long CI queue, and one vague answer meanwhile says nothing about
 * it. A refused merge is retried, up to `MAX_ATTEMPTS` times; a closed PR, a moved head, a PR the
 * tick would not merge and a red check fail it at once.
 *
 * A followed PR (on another branch than {@link releaseBranch}) differs: its head may move, and it
 * is merged or adopted at the head just read. An open one is merged only when the review marker
 * ({@link gatePassedHead}) names that head, or the head is exactly the version bump
 * ({@link isPureBump}); else it waits, and a head refused once is not compared again. A comparison
 * that fails is retried, up to `MAX_ATTEMPTS` times, and a merged one needs neither proof, its code
 * being on main. As a draft or `[WIP]` it waits; every wait is up to
 * `QUEUE_MS`, since its session may take `[WIP]` off hours later; a title that no longer is this
 * version's bump subject, with or without `[WIP]`, or a target other than main fails it, merged or
 * not.
 */
export async function mergeBump(ports: TagPorts, r: MergingRelease): Promise<string[]> {
  const { github, saves } = ports
  const name = `release of ${r.repo} ${r.version}`
  const moved = [`${name} left bump-pr meanwhile`]
  const stopped = await ports.held(r, `bump-pr`)
  if (stopped !== null) return [`${name} held: ${stopped}`]
  let followed = false
  const wait = (why: string, line = `${name} waits: ${why}`, limit?: Limit) =>
    waitRelease(saves, r, `bump-pr`, ports.now(), why, [line], followed ? QUEUE_LIMIT : limit)
  try {
    if (!r.pr || !SHA.test(r.head ?? ``)) throw new Error(`the saved PR or head is unreadable`)
    if (!VERSION.test(r.version ?? ``)) throw new Error(`the saved version is no x.y.z`)
    const [pr, head] = [r.pr, r.head!]
    let view
    try {
      view = await github.bumpView(pr)
    } catch {
      return await wait(`could not read ${pr}`, `${name}: could not read ${pr}`, QUEUE_LIMIT)
    }
    if (view.state === `CLOSED`) throw new Error(`${pr} was closed unmerged`)
    followed = view.headRefName !== releaseBranch(r.version ?? ``)
    const subject = bumpSubject(r.version ?? ``)
    // Its session can retarget it to another version, and the tag would then name the wrong one.
    if (followed && !isTitled(view.title, subject)) {
      throw new Error(`the title of ${pr} is no longer ${subject}`)
    }
    if (followed && view.baseRefName !== `main`) throw new Error(`${pr} no longer targets main`)
    if (!followed && view.headRefOid !== head) {
      throw new Error(`the head of ${pr} moved from ${head} to ${view.headRefOid.slice(0, 40)}`)
    }
    if (view.state === `MERGED`) {
      const commit = squashOf(view)
      if (!commit) {
        const why = `${pr} is merged, but GitHub gives no merge commit yet`
        return await wait(why, `${name}: ${why}`, QUEUE_LIMIT)
      }
      const missing = await missingSource(ports, r, commit)
      if (missing) return await wait(missing)
      if (!await saves.merged(r.id, commit)) return moved
      return [`${name}: adopted the merge of ${pr} as ${commit}`]
    }
    if (view.state !== `OPEN`) throw new Error(`${pr} is ${view.state.slice(0, 40)}`)
    // Held for the person with no clock: a wait would fail the row past PENDING_MS.
    if (r.checks.manualOnly) return [`${name}: ${pr} held: ${MANUAL_ONLY}`]
    if (!r.checks.merging) return [`${name}: ${pr} held: ${MERGING_OFF}`]
    if (view.author?.login !== install().owner) {
      throw new Error(`the author of ${pr} is not ${install().owner}`)
    }
    const unready = view.isDraft
      ? `${pr} is a draft`
      : view.title.startsWith(`[WIP]`)
      ? `the title of ${pr} starts with [WIP]`
      : null
    if (unready) {
      if (followed) return await wait(unready)
      throw new Error(unready)
    }
    if (view.mergeable !== `MERGEABLE`) {
      const limit = view.mergeable === `UNKNOWN` ? QUEUE_LIMIT : undefined
      return await wait(`GitHub says ${pr} is ${view.mergeable.slice(0, 40)}`, undefined, limit)
    }
    const rollup = currentChecks(view.statusCheckRollup ?? [])
    const red = rollup.length > 0 ? redChecks(rollup) : null
    if (red) {
      const named = red.filter(Boolean).join(` `) || `${red.length} check(s)`
      throw new Error(`red checks on ${pr}: ${named}`)
    }
    const hold = checksHold(rollup, r.checks)
    if (hold) {
      const running = rollup.some((check) => checkState(check) === `PENDING`)
      return await wait(hold, undefined, running ? QUEUE_LIMIT : undefined)
    }
    // A followed PR publishes code a session wrote: it needs the review marker on this head, or to
    // be exactly the version bump.
    const at = view.headRefOid
    if (followed && gatePassedHead(view.comments ?? []) !== at) {
      const unproven = `${pr} changes more than the version bump and has no review marker on ${
        at.slice(0, 40)
      }`
      if (ports.refused.get(r.id) === at) return await wait(unproven)
      let pure
      try {
        const source = `refs/pull/${pr.slice(pr.indexOf(`#`) + 1)}/head`
        pure = await isPureBump(ports.scratch, r, r.version!, source, at)
      } catch (error) {
        return await retryRelease(saves, r, `bump-pr`, reason(error))
      }
      if (!pure) {
        ports.refused.set(r.id, at)
        return await wait(unproven)
      }
      // The bump takes up to minutes, so a stop may be set, or the PR changed, since.
      const since = await ports.held(r, `bump-pr`)
      if (since !== null) return [`${name} held: ${since}`]
      const now = await github.bumpView(pr).catch(() => null)
      const kept = [`state`, `headRefOid`, `title`, `baseRefName`, `isDraft`] as const
      if (!now || kept.some((key) => now[key] !== view[key])) {
        return await wait(`${pr} changed or could not be read while its diff was compared`)
      }
    }
    const higher = await higherChange(ports, r, `main`)
    if (higher) {
      // A batched release's own PR is cut again at the higher version instead of waiting.
      if (!higher.higher || followed || !r.recipe.batch) return await wait(higher.why)
      // The branch first: a crash here leaves a closed PR, which fails the row and frees it, and
      // the other order would leave an open release PR that blocks every batch.
      try {
        if (!await deleteReleaseBranch(ports.scratch, r.repo, r.version!, head)) {
          return await wait(higher.why)
        }
      } catch (error) {
        return await retryRelease(saves, r, `bump-pr`, reason(error))
      }
      if (!await saves.recut(r.id)) return moved
      return [`${name}: ${higher.why}; deleted its branch and queued it again`]
    }
    if (await ports.manualOnly(projectOf(pr))) return [`${name}: ${pr} held: ${MANUAL_ONLY}`]
    try {
      // The head just read: the saved one for the tick's own PR, else wherever its session is.
      await github.mergePull(pr, view.headRefOid)
    } catch (error) {
      return await retryRelease(saves, r, `bump-pr`, reason(error))
    }
    const after = await github.bumpView(pr).catch(() => null)
    const commit = after ? squashOf(after) : null
    if (!commit) {
      return [`${name}: merged ${pr}; its squash commit is unread, the next pass adopts it`]
    }
    if (!await saves.merged(r.id, commit)) return moved
    return [`${name}: merged ${pr} as ${commit}`]
  } catch (error) {
    // Every stop here but the refused merge is one no retry fixes.
    return await failRelease(saves, r, `bump-pr`, reason(error))
  }
}

/** A recipe command with `{version}` and `{privateNames}` (the owner's private-names file) filled. */
export function fill(argv: readonly string[], version: string): string[] {
  const names = join(install().memoryDir, `private-names.txt`)
  return argv.map((word) =>
    word.replaceAll(`{version}`, version).replaceAll(`{privateNames}`, names)
  )
}

/**
 * The commit `refs/tags/<tag>` points at in `ls-remote` output, peeled when it is an annotated tag,
 * or `null` when the output names no such tag.
 */
export function remoteTag(listed: string, tag: string): string | null {
  const rows = listed.split(`\n`).map((line) => line.trim().split(`\t`))
  const at = (name: string) => rows.find(([, ref]) => ref === name)?.[0]
  return at(`refs/tags/${tag}^{}`) ?? at(`refs/tags/${tag}`) ?? null
}

/**
 * Moves the `checks` release `r` to `tag-build` and answers what happened, in lines. A tag origin
 * already has at the squash commit is adopted; with none, a scratch worktree is made at the squash
 * commit, which must be on origin's main, each recipe check runs there in order, and the tag is
 * made on that commit and pushed, never forced. Right before the first check the row's error is
 * set to {@link checksStarted}, which counts one attempt; the tag's save clears it. Never throws:
 * unreadable tags on origin are a wait, which fails the row past `PENDING_MS` since it entered
 * `checks`; a failed check, a tag at another commit, a merge commit off main and malformed saved
 * data fail it at once. A check deadline or failed fetch, scratch tree or push is retried up to
 * `MAX_ATTEMPTS` times. A row whose checks did not finish adopts the tag at the squash commit and
 * otherwise runs them again, or fails after `MAX_ATTEMPTS` starts.
 */
export async function checkAndTag(ports: TagPorts, r: MergingRelease): Promise<string[]> {
  const { scratch, saves } = ports
  const name = `release of ${r.repo} ${r.version}`
  const left = `${name} left checks meanwhile`
  // Once the start is saved, a stop counts no second attempt.
  let started = false
  /** Why a project stop holds the push, once the checks are done. */
  let stopped: string | null = null
  try {
    checkRepo(r.repo)
    const version = r.version ?? ``
    if (!VERSION.test(version)) throw new FinalStop(`the saved version is no x.y.z`)
    const commit = r.mergeCommit ?? ``
    if (!SHA.test(commit)) throw new FinalStop(`the saved merge commit is no commit id`)
    const tag = r.recipe.tag.replaceAll(`{version}`, version)
    if (!safeBranch(tag)) throw new FinalStop(`${tag.slice(0, 120)} is no tag name`)
    const steps = stepsOf(scratch.run)
    const main = checkoutOf(r.repo)
    const listed = await steps
      .attempt(`reading the tag`, [
        `git`,
        `-C`,
        main,
        `ls-remote`,
        `--tags`,
        `origin`,
        // The peeled line too: git prints it only when asked for by name.
        `refs/tags/${tag}`,
        `refs/tags/${tag}^{}`,
      ])
      .catch(() => null)
    const at = listed?.success ? remoteTag(listed.stdout, tag) : null
    // A tag already at the squash commit is publishing: it is followed, stopped or not.
    if (at !== commit) {
      const why = await ports.held(r, `checks`)
      if (why !== null) return [`${name} held: ${why}`]
    }
    if (!listed?.success) {
      const why = `could not read its tags on origin`
      return await waitRelease(saves, r, `checks`, ports.now(), why, [`${name}: ${why}`])
    }
    // A pass that died during the checks: the tag it pushed is adopted below, else they rerun.
    if (r.error?.startsWith(CHECKS_STARTED) && at !== commit && r.attempts >= MAX_ATTEMPTS) {
      return await failRelease(saves, r, `checks`, `the checks did not finish ${r.attempts} times`)
    }
    if (at !== null && at !== commit) {
      throw new FinalStop(`${tag} exists on origin at ${at.slice(0, 40)}, not at ${commit}`)
    }
    const missing = await missingSource(ports, r, commit) ??
      (await higherChange(ports, r, commit))?.why
    if (missing) {
      return await waitRelease(saves, r, `checks`, ports.now(), missing, [
        `${name} waits: ${missing}`,
      ])
    }
    if (at === null) {
      let waitReason: string | null = null
      const ref = `refs/ringmaster-next/release/${r.id}`
      const spec = {
        repo: r.repo,
        fetch: [`+refs/heads/main:${ref}`],
        refs: [ref],
        at: commit,
        fetchStep: `fetching main`,
      }
      const stayed = await inScratchTree(scratch, steps, spec, async (tree) => {
        const onMain = await steps.attempt(
          `checking the merge commit is on main`,
          tree.git(`merge-base`, `--is-ancestor`, commit, ref),
        )
        if (onMain.code === 1) throw new FinalStop(`${commit} is not on origin's main`)
        if (!onMain.success) throw new Error(`checking the merge commit is on main failed`)
        if (r.recipe.readiness) {
          const argv = r.recipe.readiness.map((word) => word.replaceAll(`{commit}`, commit))
          const bounded = [`timeout`, `--kill-after=5s`, `${READINESS_MS / 1000}s`, ...argv]
          const result = await steps.attempt(
            `release readiness`,
            bounded,
            READINESS_MS + CHECK_GRACE_MS,
            tree.dir,
          ).catch(() => null)
          if (!result?.success) throw new FinalStop(`release readiness failed`)
          const status = result.stdout.trim()
          if (status !== `ready` && status !== `pending`) {
            throw new FinalStop(`invalid release readiness result`)
          }
          // Even a ready answer can arrive too late.
          if (
            status === `pending` ||
            (r.since && ports.now().getTime() - new Date(r.since).getTime() >= PENDING_MS)
          ) {
            waitReason = `release readiness pending`
            return false
          }
        }
        if (!await saves.checking(r.id, r.attempts + 1)) return false
        started = true
        for (const [index, check] of r.recipe.checks.entries()) {
          const phase = `check ${index + 1}`
          const argv = fill(check, version)
          const bounded = [`timeout`, `--kill-after=5s`, `${CHECK_MS / 1000}s`, ...argv]
          const result = await steps.attempt(phase, bounded, CHECK_MS + CHECK_GRACE_MS, tree.dir)
          if (!result.success) throw new FinalStop(`${phase} failed`)
        }
        // The checks take minutes, so another request or a stop may have arrived.
        waitReason = (await higherChange(ports, r, commit))?.why ?? null
        if (waitReason) return false
        stopped = await ports.held(r, `checks`)
        if (stopped !== null) return false
        await steps.step(`tagging the merge commit`, tree.git(`tag`, `-f`, tag, commit))
        await pushRef(scratch, steps, tree, `refs/tags/${tag}`, `pushing the tag`)
        return true
      })
      if (waitReason) {
        // Preserve the original attempt count, replacing any checks start marker.
        try {
          if (!await saves.retry(r.id, `checks`, waitReason, r.attempts)) return [left]
        } catch {
          return [`${name} could not save the wait at checks`]
        }
        return await waitRelease(saves, r, `checks`, ports.now(), waitReason, [
          `${name} waits: ${waitReason}`,
        ])
      }
      if (!stayed) return [stopped === null ? left : `${name} held: ${stopped}`]
    }
    if (!await ports.saves.tagged(r.id, tag)) return [left]
    return [`${name}: ${at ? `adopted` : `checked and pushed`} ${tag} at ${commit}`]
  } catch (error) {
    if (started && !(error instanceof FinalStop)) {
      return await retryRelease(saves, r, `checks`, reason(error), r.attempts + 1)
    }
    return await stopRelease(saves, r, `checks`, error)
  }
}

/** Merges and tags every release that may move now; answers what happened, in lines. */
export type ReleaseTags = (target?: string) => Promise<string[]>

/**
 * This host's merge and tag of releases: each pass merges every live `bump-pr` release's PR, then
 * checks and tags every live `checks` release, the ones it just merged included, through `ports`
 * and the saves on `sql`. Never throws: a failed read is one line.
 */
export function releaseTagger(
  sql: postgres.Sql,
  ports: Omit<TagPorts, `saves` | `held` | `now` | `refused` | `queued` | `manualOnly`>,
  now: () => Date,
): ReleaseTags {
  const all = {
    ...ports,
    manualOnly: (project: string) => manualOnly(sql, project),
    queued: async (repo: string) =>
      await sql<{ source: string; level: Level }[]>`
      SELECT source, level FROM queue_releases WHERE repo = ${repo} AND stage = 'queued'`,
    saves: sqlTagSaves(sql, now),
    held: releaseHold(sql, now),
    now,
    refused: new Map<string, string>(),
  }
  return async (target) => {
    const lines: string[] = []
    try {
      for (const row of await releasesAt(sql, `bump-pr`, target)) {
        lines.push(...await mergeBump(all, row))
      }
      for (const row of await releasesAt(sql, `checks`, target)) {
        lines.push(...await checkAndTag(all, row))
      }
    } catch (error) {
      lines.push(`releases not read: ${reason(error)}`)
    }
    return lines
  }
}
