/**
 * The second step of a recorded release (docs/engine-queue.md, "The release's merge and tag"),
 * ported from the old engine's `mergeBump` and `checkAndTag` (`src/release.ts`). A `bump-pr` row
 * whose bump PR is green at the head the bump pushed is squash-merged there, and its squash commit
 * saved as the row moves to `checks`. A `checks` row runs each recipe check in the scratch
 * worktree of `scratch-tree.ts` at that commit, then pushes the tag `recipe.tag` on it, and moves
 * to `tag-build`. It runs in the dispatcher after the tick commits, before the bump of the next
 * release (`release-bump.ts`), so neither the checks nor the push holds a transaction open.
 *
 * A rerun never repeats a part: a bump PR GitHub shows merged is adopted with its squash commit,
 * and a tag origin already has at the squash commit is adopted with no check run. Every save is
 * guarded by the row still being in the stage the step read. A stop saves the error and keeps the
 * stage. Right before the first check the row's error says the checks started, so a pass killed
 * mid-checks (the dispatcher's watchdog) leaves an error too. A `checks` row with an error runs
 * no check again, since each check may take 10 minutes: it only adopts a tag origin has at its
 * squash commit, a crash after the push, and is otherwise held. Retrying a
 * stopped release or handing it to a lead is spy4x/ringmaster#335; the tag's build and publish
 * follow in `release-publish.ts`.
 *
 * The recipe was checked by `recipe.ts` when the row was recorded: each check is an argv array,
 * run as a child of `timeout`, never through a shell. GitHub's answers are checked by arktype
 * (`BumpView`), and the squash commit must be a 40-hex id on origin's main before any check runs.
 *
 * @module
 */
import { join } from "@std/path"
import type postgres from "postgres"
import { OWNER } from "./plan.ts"
import type { GitHub } from "./github.ts"
import { checksHold, redChecks } from "./merge-green.ts"
import type { Recipe } from "./recipe.ts"
import { projectOf } from "./refs.ts"
import { checkRepo, SHA, VERSION } from "./release-bump.ts"
import {
  inScratchTree,
  pushRef,
  safeBranch,
  type ScratchPorts,
  stepsOf,
  StepStop,
  TAIL_CHARS,
} from "./scratch-tree.ts"
import { liveProjects } from "./store.ts"

/** How long one recipe check may run before `timeout` stops it. */
export const CHECK_MS = 600_000
/** The time past {@link CHECK_MS} the check's step still waits for `timeout` to end it. */
const CHECK_GRACE_MS = 10_000

/** A release in `bump-pr` or `checks`, as {@link releasesAt} reads it. */
export interface MergingRelease {
  id: string
  repo: string
  issue: string
  recipe: Recipe
  version: string | null
  pr: string | null
  head: string | null
  mergeCommit: string | null
  /** Why the step stopped last, or that its checks started and did not finish. */
  error: string | null
}

/** The stages this step moves a release out of. */
export type TagStage = `bump-pr` | `checks`

/** Saves one finished part; each answers whether the row was still in the stage it left. */
export interface TagSaves {
  /** The bump PR merged as `commit`: `bump-pr` → `checks`, its error cleared. */
  merged(id: string, commit: string): Promise<boolean>
  /** The tag `tag` pushed: `checks` → `tag-build`, `since` now, its error cleared. */
  tagged(id: string, tag: string): Promise<boolean>
  /** Right before the first check: saves on a `checks` row that its checks started now. */
  checking(id: string): Promise<boolean>
  /** Saves `error` on a row still in `stage`. */
  error(id: string, stage: TagStage, error: string): Promise<boolean>
}

/** What the merge and the tag need from the host. */
export interface TagPorts {
  scratch: ScratchPorts
  github: Pick<GitHub, `bumpView` | `mergePull`>
  saves: TagSaves
}

/**
 * The releases in `stage` whose issue's project is live, by repository, with their errors: a
 * `checks` row with one runs no check again ({@link checkAndTag}).
 */
export async function releasesAt(sql: postgres.Sql, stage: TagStage): Promise<MergingRelease[]> {
  const live = await liveProjects(sql)
  const rows = await sql<MergingRelease[]>`
    SELECT id, repo, issue, recipe, version, pr, head, merge_commit AS "mergeCommit", error
      FROM queue_releases
     WHERE stage = ${stage}
     ORDER BY repo, created_at, id`
  return rows.filter((row) => live.has(projectOf(row.issue)))
}

/** {@link TagSaves} on `queue_releases`, each guarded by the stage the row leaves. */
export function sqlTagSaves(sql: postgres.Sql, now: () => Date): TagSaves {
  const changed = (result: { count: number }) => result.count > 0
  return {
    merged: async (id, commit) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'checks', merge_commit = ${commit},
            error = NULL, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'bump-pr'`,
      ),
    tagged: async (id, tag) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'tag-build', tag = ${tag}, since = ${now()},
            error = NULL, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'checks'`,
      ),
    checking: async (id) =>
      changed(
        await sql`UPDATE queue_releases
            SET error = ${checksStarted(now())}, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'checks'`,
      ),
    error: async (id, stage, error) =>
      changed(
        await sql`UPDATE queue_releases SET error = ${error}, updated_at = ${now()}
          WHERE id = ${id} AND stage = ${stage}`,
      ),
  }
}

/** The error a `checks` row holds while its checks run, so a killed pass never reruns them. */
export const checksStarted = (at: Date) =>
  `the checks step stopped: started at ${at.toISOString()} and did not finish`

/** The text of a stop, on one line. */
const reason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ` `)

/** Saves the stop `error` of `r` in `stage` and answers its line. */
async function stopped(ports: TagPorts, r: MergingRelease, stage: TagStage, error: unknown) {
  const why = reason(error)
  await ports.saves.error(r.id, stage, `the ${stage} step stopped: ${why}`.slice(0, TAIL_CHARS))
    .catch(() => {})
  return [`release of ${r.repo} stopped at ${stage}: ${why.slice(0, TAIL_CHARS)}`]
}

/** The squash commit of a merged bump PR, or `null` when GitHub gives no commit id. */
const squashOf = (view: { state: string; mergeCommit: { oid: string } | null }) =>
  view.state === `MERGED` && SHA.test(view.mergeCommit?.oid ?? ``) ? view.mergeCommit!.oid : null

/**
 * Moves the `bump-pr` release `r` to `checks` and answers what happened, in lines. A bump PR
 * GitHub shows merged at the saved head is adopted; an open one is squash-merged at that head when
 * its checks are green, then read again for its squash commit. Never throws: an unreadable PR, a
 * state GitHub has not settled and unfinished checks are a line and leave the row as it is; a
 * closed PR, a moved head, a PR the tick would not merge, a red check and a refused merge save the
 * error, and the row stays `bump-pr`, judged again on the next pass.
 */
export async function mergeBump(ports: TagPorts, r: MergingRelease): Promise<string[]> {
  const { github, saves } = ports
  const name = `release of ${r.repo} ${r.version}`
  const moved = [`${name} left bump-pr meanwhile`]
  try {
    if (!r.pr || !SHA.test(r.head ?? ``)) throw new StepStop(`the saved PR or head is unreadable`)
    const [pr, head] = [r.pr, r.head!]
    let view
    try {
      view = await github.bumpView(pr)
    } catch {
      return [`${name}: could not read ${pr}`]
    }
    if (view.state === `CLOSED`) throw new StepStop(`${pr} was closed unmerged`)
    if (view.headRefOid !== head) {
      throw new StepStop(`the head of ${pr} moved from ${head} to ${view.headRefOid.slice(0, 40)}`)
    }
    if (view.state === `MERGED`) {
      const commit = squashOf(view)
      if (!commit) return [`${name}: ${pr} is merged, but GitHub gives no merge commit yet`]
      if (!await saves.merged(r.id, commit)) return moved
      return [`${name}: adopted the merge of ${pr} as ${commit}`]
    }
    if (view.state !== `OPEN`) throw new StepStop(`${pr} is ${view.state.slice(0, 40)}`)
    if (view.author?.login !== OWNER) throw new StepStop(`the author of ${pr} is not ${OWNER}`)
    if (view.isDraft) throw new StepStop(`${pr} is a draft`)
    if (view.title.startsWith(`[WIP]`)) throw new StepStop(`the title of ${pr} starts with [WIP]`)
    if (view.mergeable !== `MERGEABLE`) {
      return [`${name} waits: GitHub says ${pr} is ${view.mergeable.slice(0, 40)}`]
    }
    const rollup = view.statusCheckRollup ?? []
    const red = rollup.length > 0 ? redChecks(rollup) : null
    if (red) {
      const named = red.filter(Boolean).join(` `) || `${red.length} check(s)`
      throw new StepStop(`red checks on ${pr}: ${named}`)
    }
    const hold = checksHold(r.repo, rollup)
    if (hold) return [`${name} waits: ${hold}`]
    await github.mergePull(pr, head)
    const after = await github.bumpView(pr).catch(() => null)
    const commit = after ? squashOf(after) : null
    if (!commit) {
      return [`${name}: merged ${pr}; its squash commit is unread, the next pass adopts it`]
    }
    if (!await saves.merged(r.id, commit)) return moved
    return [`${name}: merged ${pr} as ${commit}`]
  } catch (error) {
    return await stopped(ports, r, `bump-pr`, error)
  }
}

/** A recipe command with `{version}` and `{privateNames}` (the owner's private-names file) filled. */
export function fill(home: string, argv: readonly string[], version: string): string[] {
  const names = join(home, `sync`, `code`, `ai-memory`, `private-names.txt`)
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
 * set to {@link checksStarted}; the tag's save clears it. Never throws: unreadable tags on origin
 * are a line and leave the row as it is; any other stop saves the error, and the row stays
 * `checks`. A row with an error only adopts the tag at the squash commit; anything else answers no
 * line and changes nothing.
 */
export async function checkAndTag(ports: TagPorts, r: MergingRelease): Promise<string[]> {
  const { scratch } = ports
  const name = `release of ${r.repo} ${r.version}`
  const left = `${name} left checks meanwhile`
  try {
    checkRepo(r.repo)
    const version = r.version ?? ``
    if (!VERSION.test(version)) throw new StepStop(`the saved version is no x.y.z`)
    const commit = r.mergeCommit ?? ``
    if (!SHA.test(commit)) throw new StepStop(`the saved merge commit is no commit id`)
    const tag = r.recipe.tag.replaceAll(`{version}`, version)
    if (!safeBranch(tag)) throw new StepStop(`${tag.slice(0, 120)} is no tag name`)
    const steps = stepsOf(scratch.run)
    const main = join(scratch.home, `sync`, `code`, r.repo.split(`/`)[1])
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
    if (!listed?.success) return r.error ? [] : [`${name}: could not read its tags on origin`]
    const at = remoteTag(listed.stdout, tag)
    // A held row only adopts the tag it pushed before a crash; it never runs a check again.
    if (r.error && at !== commit) return []
    if (at !== null && at !== commit) {
      throw new StepStop(`${tag} exists on origin at ${at.slice(0, 40)}, not at ${commit}`)
    }
    if (at === null) {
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
        if (onMain.code === 1) throw new StepStop(`${commit} is not on origin's main`)
        if (!onMain.success) throw new StepStop(`checking the merge commit is on main failed`)
        if (!await ports.saves.checking(r.id)) return false
        for (const check of r.recipe.checks) {
          const argv = fill(scratch.home, check, version)
          const bounded = [`timeout`, `--kill-after=5s`, `${CHECK_MS / 1000}s`, ...argv]
          await steps.step(
            `the check ${argv.join(` `)}`,
            bounded,
            CHECK_MS + CHECK_GRACE_MS,
            tree.dir,
          )
        }
        await steps.step(`tagging the merge commit`, tree.git(`tag`, `-f`, tag, commit))
        await pushRef(scratch, steps, tree, `refs/tags/${tag}`, `pushing the tag`)
        return true
      })
      if (!stayed) return [left]
    }
    if (!await ports.saves.tagged(r.id, tag)) return [left]
    return [`${name}: ${at ? `adopted` : `checked and pushed`} ${tag} at ${commit}`]
  } catch (error) {
    if (r.error) return []
    return await stopped(ports, r, `checks`, error)
  }
}

/** Merges and tags every release that may move now; answers what happened, in lines. */
export type ReleaseTags = () => Promise<string[]>

/**
 * This host's merge and tag of releases: each pass merges every live `bump-pr` release's PR, then
 * checks and tags every live `checks` release, the ones it just merged included, through `ports`
 * and the saves on `sql`. Never throws: a failed read is one line.
 */
export function releaseTagger(
  sql: postgres.Sql,
  ports: Omit<TagPorts, `saves`>,
  now: () => Date,
): ReleaseTags {
  const all = { ...ports, saves: sqlTagSaves(sql, now) }
  return async () => {
    const lines: string[] = []
    try {
      for (const row of await releasesAt(sql, `bump-pr`)) lines.push(...await mergeBump(all, row))
      for (const row of await releasesAt(sql, `checks`)) lines.push(...await checkAndTag(all, row))
    } catch (error) {
      lines.push(`releases not read: ${reason(error)}`)
    }
    return lines
  }
}
