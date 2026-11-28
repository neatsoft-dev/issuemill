/**
 * The third step of a recorded release (docs/engine-queue.md, "The release's build and publish"),
 * ported from the old engine's `watchTagBuild`, `confirmPublish` and `announce` (`src/release.ts`).
 * A `tag-build` row finds the Woodpecker pipeline its tag started, saves its address, and moves to
 * `publish` once that pipeline passed. A `publish` row moves to `done` once JSR shows every package
 * of its recipe at its version, after one comment on its issue says so. The tick then settles the
 * item the release was cut for (`landReleases` in `landed.ts`), and the items waiting on the
 * version wake on the pass after (`wakes.ts`). It runs in the dispatcher after the tick commits,
 * after the merge and tag (`release-tag.ts`), so one pass can tag and the next ones watch.
 *
 * A rerun never repeats a part: a saved pipeline is read again, never looked up twice, and a
 * comment already on the issue is not posted again. Every save is guarded by the row still being
 * in the stage the step read. A pipeline that ended any way but green saves the error and keeps the
 * stage; a tag pipeline is never restarted, since a release build may have published part. Time
 * limits, retries and handing a stopped release to a lead are spy4x/ringmaster#335.
 *
 * Woodpecker's and JSR's answers are untrusted and read through `wakes.ts`: each is cut at
 * `ANSWER_MAX_BYTES`, has a deadline and checked by arktype, and the token goes only to
 * `ci.antonshubin.com`. GitHub's issue view is checked by arktype in `github.ts`.
 *
 * @module
 */
import type postgres from "postgres"
import type { GitHub } from "./github.ts"
import type { Recipe } from "./recipe.ts"
import { projectOf, pullUrl } from "./refs.ts"
import { VERSION } from "./release-bump.ts"
import { safeBranch, StepStop, TAIL_CHARS } from "./scratch-tree.ts"
import { liveProjects } from "./store.ts"
import { type ConditionReads, OWNER_ACTION, pipelineAddress, RUNNING } from "./wakes.ts"

/** A release in `tag-build` or `publish`, as {@link publishingAt} reads it. */
export interface PublishingRelease {
  id: string
  repo: string
  issue: string
  recipe: Recipe
  version: string | null
  pr: string | null
  tag: string | null
  /** The tag's Woodpecker pipeline, once found. */
  pipeline: string | null
  /** Why the step stopped last. */
  error: string | null
}

/** The stages this step moves a release out of. */
export type PublishStage = `tag-build` | `publish`

/** Saves one finished part; each answers whether the row was still in the stage it left. */
export interface PublishSaves {
  /** The tag's pipeline found at `url`, saved on a `tag-build` row. */
  pipeline(id: string, url: string): Promise<boolean>
  /** The tag build passed: `tag-build` → `publish`, `since` now, its error cleared. */
  built(id: string): Promise<boolean>
  /** Every package is on JSR: `publish` → `done`, its error cleared. */
  published(id: string): Promise<boolean>
  /** Saves `error` on a row still in `stage`. */
  error(id: string, stage: PublishStage, error: string): Promise<boolean>
}

/** What the step reads from Woodpecker and JSR; no read throws. */
export interface PublishReads extends Pick<ConditionReads, `jsrPublished` | `pipelineStatus`> {
  /** The address of the pipeline the tag `tag` of `repo` started, `null` when none is found. */
  tagPipeline(repo: string, tag: string): Promise<string | null>
}

/** What the build and publish need from the host. */
export interface PublishPorts {
  reads: PublishReads
  github: Pick<GitHub, `viewIssue` | `commentIssue`>
  saves: PublishSaves
}

/** The releases in `stage` whose issue's project is live, by repository. */
export async function publishingAt(
  sql: postgres.Sql,
  stage: PublishStage,
): Promise<PublishingRelease[]> {
  const live = await liveProjects(sql)
  const rows = await sql<PublishingRelease[]>`
    SELECT id, repo, issue, recipe, version, pr, tag, pipeline, error
      FROM queue_releases
     WHERE stage = ${stage}
     ORDER BY repo, created_at, id`
  return rows.filter((row) => live.has(projectOf(row.issue)))
}

/** {@link PublishSaves} on `queue_releases`, each guarded by the stage the row leaves. */
export function sqlPublishSaves(sql: postgres.Sql, now: () => Date): PublishSaves {
  const changed = (result: { count: number }) => result.count > 0
  return {
    pipeline: async (id, url) =>
      changed(
        await sql`UPDATE queue_releases SET pipeline = ${url}, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'tag-build'`,
      ),
    built: async (id) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'publish', since = ${now()}, error = NULL,
            updated_at = ${now()}
          WHERE id = ${id} AND stage = 'tag-build'`,
      ),
    published: async (id) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'done', error = NULL, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'publish'`,
      ),
    error: async (id, stage, error) =>
      changed(
        await sql`UPDATE queue_releases SET error = ${error}, updated_at = ${now()}
          WHERE id = ${id} AND stage = ${stage}`,
      ),
  }
}

/** The text of a stop, on one line. */
const reason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ` `)

/**
 * Saves the stop `error` of `r` in `stage` and answers its line; a row that already holds that
 * error, a pipeline that ended the same way on an earlier pass, gets no save and no line.
 */
async function stopped(
  ports: PublishPorts,
  r: PublishingRelease,
  stage: PublishStage,
  error: unknown,
) {
  const why = reason(error)
  const saved = `the ${stage} step stopped: ${why}`.slice(0, TAIL_CHARS)
  if (r.error === saved) return []
  await ports.saves.error(r.id, stage, saved).catch(() => {})
  return [`release of ${r.repo} stopped at ${stage}: ${why.slice(0, TAIL_CHARS)}`]
}

/**
 * Moves the `tag-build` release `r` to `publish` and answers what happened, in lines. With no saved
 * pipeline, the one Woodpecker lists for the tag is saved first. A pipeline that passed moves the
 * row on. Never throws: a pipeline not listed yet or unreadable is a line, and a running one no
 * line, both leaving the row as it is; a pipeline that ended any other way saves the error (the
 * owner's action for one waiting on approval), and the row stays `tag-build`.
 */
export async function watchTagBuild(
  ports: PublishPorts,
  r: PublishingRelease,
): Promise<string[]> {
  const { reads, saves } = ports
  const name = `release of ${r.repo} ${r.version}`
  const left = [`${name} left tag-build meanwhile`]
  try {
    let pipeline = r.pipeline === null ? null : pipelineAddress(r.pipeline)
    if (r.pipeline !== null && pipeline === null) {
      throw new StepStop(`the saved pipeline is no Woodpecker pipeline`)
    }
    if (pipeline === null) {
      if (!r.tag || !safeBranch(r.tag)) throw new StepStop(`the saved tag is no tag name`)
      pipeline = await reads.tagPipeline(r.repo, r.tag).catch(() => null)
      if (pipeline === null) return [`${name}: Woodpecker lists no pipeline of ${r.tag} yet`]
      if (!await saves.pipeline(r.id, pipeline)) return left
    }
    const status = await reads.pipelineStatus(pipeline).catch(() => null)
    if (status === null) return [`${name}: could not read ${pipeline}`]
    if (RUNNING.includes(status)) return []
    if (status === `success`) {
      if (!await saves.built(r.id)) return left
      return [`${name}: the tag build ${pipeline} passed`]
    }
    if (OWNER_ACTION.includes(status)) {
      throw new StepStop(`${pipeline} is ${status}: approving the pipeline is the owner's action`)
    }
    throw new StepStop(`${pipeline} ended ${status}`)
  } catch (error) {
    return await stopped(ports, r, `tag-build`, error)
  }
}

/**
 * The comment that says `r` is out, posted once on its issue: a comment with that exact text
 * already there, a crash between the comment and the save, is not posted again. Answers a line
 * for a comment posted, or for an issue that cannot be read or a comment GitHub refused, neither
 * of which holds the release back: the item is settled from the release's stage, not the comment.
 */
async function announce(
  github: PublishPorts[`github`],
  r: PublishingRelease,
  version: string,
): Promise<string[]> {
  const body = `<!-- agent -->\nReleased ${r.repo} ${version} in code: ${pullUrl(r.pr ?? ``)}, ` +
    `tag ${r.tag}.`
  let view
  try {
    view = await github.viewIssue(r.issue)
  } catch {
    return [`could not read ${r.issue}, so no comment says ${r.repo} ${version} is out`]
  }
  if (view.comments.some((comment) => comment.body.trim() === body)) return []
  try {
    await github.commentIssue(r.issue, body)
    return [`commented on ${r.issue} that ${r.repo} ${version} is out`]
  } catch (error) {
    return [`could not comment on ${r.issue}: ${reason(error).slice(0, TAIL_CHARS)}`]
  }
}

/**
 * Moves the `publish` release `r` to `done` and answers what happened, in lines: once JSR shows
 * every package of its recipe at its version, one comment on its issue ({@link announce}) and the
 * save. Never throws: a package JSR does not show yet is a line naming it and leaves the row as it
 * is; a saved version that is no `x.y.z` saves the error, and the row stays `publish`.
 */
export async function confirmPublish(
  ports: PublishPorts,
  r: PublishingRelease,
): Promise<string[]> {
  const { reads, saves } = ports
  try {
    const version = r.version ?? ``
    if (!VERSION.test(version)) throw new StepStop(`the saved version is no x.y.z`)
    const missing: string[] = []
    for (const name of r.recipe.jsr) {
      const shown = await reads.jsrPublished(`jsr:${name}@${version}`).catch(() => false)
      if (!shown) missing.push(name)
    }
    const name = `release of ${r.repo} ${version}`
    if (missing.length > 0) {
      return [`${name}: JSR does not show ${missing.join(`, `)} at ${version} yet`]
    }
    const lines = await announce(ports.github, r, version)
    if (!await saves.published(r.id)) return [...lines, `${name} left publish meanwhile`]
    return [`released ${r.repo} ${version} in code`, ...lines]
  } catch (error) {
    return await stopped(ports, r, `publish`, error)
  }
}

/** Watches and confirms every release that may move now; answers what happened, in lines. */
export type ReleasePublishes = () => Promise<string[]>

/**
 * This host's build and publish of releases: each pass watches every live `tag-build` release's
 * pipeline, then confirms every live `publish` release on JSR, the ones whose build it just saw
 * pass included, through `ports` and the saves on `sql`. Never throws: a failed read is one line.
 */
export function releasePublisher(
  sql: postgres.Sql,
  ports: Omit<PublishPorts, `saves`>,
  now: () => Date,
): ReleasePublishes {
  const all = { ...ports, saves: sqlPublishSaves(sql, now) }
  return async () => {
    const lines: string[] = []
    try {
      for (const row of await publishingAt(sql, `tag-build`)) {
        lines.push(...await watchTagBuild(all, row))
      }
      for (const row of await publishingAt(sql, `publish`)) {
        lines.push(...await confirmPublish(all, row))
      }
    } catch (error) {
      lines.push(`releases not read: ${reason(error)}`)
    }
    return lines
  }
}
