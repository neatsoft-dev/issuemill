/**
 * The third step of a recorded release (docs/queue-releases.md, "The release's build and publish"),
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
 * in the stage the step read. A pipeline that ended any way but green fails the row at once; a tag
 * pipeline is never restarted, since a release build may have published part. Every other wait
 * fails it past `WATCH_MS` in `tag-build` (`QUEUE_MS` on a found pipeline that has not ended or
 * cannot be read) or `PUBLISH_MS` in `publish` (`release-stop.ts`).
 *
 * A tag's push webhook can be lost. When Woodpecker answers that it has no pipeline for the tag,
 * the pass asks GitHub to send the failed delivery again, {@link RESEND_MS} into `tag-build` and
 * every {@link RESEND_MS} after, until `WATCH_MS`.
 *
 * Woodpecker's and JSR's answers are untrusted and read through `wakes.ts`: each is cut at
 * `ANSWER_MAX_BYTES`, has a deadline and checked by arktype, and the token goes only to the
 * installation's Woodpecker (`ENGINE_WOODPECKER_URL`). GitHub's issue view is checked by arktype in `github.ts`.
 *
 * @module
 */
import type postgres from "postgres"
import { type GitHub, Redelivered } from "./github.ts"
import type { Recipe } from "./recipe.ts"
import { projectOf, pullUrl } from "./refs.ts"
import { SHA } from "./release-bump.ts"
import { VERSION } from "./release-level.ts"
import {
  announcing,
  failRelease,
  type Limit,
  QUEUE_LIMIT,
  reason,
  sqlStopSaves,
  stopError,
  type StoppableRelease,
  type StopSaves,
  waitRelease,
  WATCH_MS,
} from "./release-stop.ts"
import { safeBranch, TAIL_CHARS } from "./scratch-tree.ts"
import { liveProjects } from "./store.ts"
import { type ConditionReads, OWNER_ACTION, pipelineAddress, RUNNING } from "./wakes.ts"

/** A release in `tag-build` or `publish`, as {@link publishingAt} reads it. */
export interface PublishingRelease extends StoppableRelease {
  issue: string
  recipe: Recipe
  version: string | null
  pr: string | null
  tag: string | null
  mergeCommit: string | null
  /** The tag's Woodpecker pipeline, once found. */
  pipeline: string | null
  /** Why the step stopped last. */
  error: string | null
  /** When the tag's lost push webhook was last asked for again. */
  resendTriedAt: Date | null
}

/** The wait before a tag's lost push webhook is sent again: into `tag-build`, and between tries. */
export const RESEND_MS = 10 * 60_000

/** The stages this step moves a release out of. */
export type PublishStage = `tag-build` | `publish`

/** Saves one finished part, or a stop; each answers whether the row was still in its stage. */
export interface PublishSaves extends StopSaves {
  /** The tag's pipeline found at `url`, saved on a `tag-build` row. */
  pipeline(id: string, url: string): Promise<boolean>
  /** The tag build passed: `tag-build` → `publish`, `since` now, `attempts` 0, no error. */
  built(id: string): Promise<boolean>
  /** Every package is on JSR: `publish` → `done`, its error cleared. */
  published(id: string): Promise<boolean>
  /** Saves `error` on a row still in `stage`: a pipeline that waits on the owner. */
  error(id: string, stage: PublishStage, error: string): Promise<boolean>
  /** A try to send the tag's push again, saved on a `tag-build` row before the call. */
  resendTried(id: string): Promise<boolean>
}

/** What the step reads from Woodpecker and JSR; no read throws. */
export interface PublishReads extends Pick<ConditionReads, `jsrPublished`> {
  /**
   * Only a verified detail for this release can supply a status. `false`: Woodpecker answered that
   * it has no pipeline for the tag, never for a `saved` one. `null`: unknown.
   */
  tagPipeline(repo: string, tag: string, commit: string, saved: string | null): Promise<
    | {
      url: string
      status: string | null
    }
    | false
    | null
  >
}

/** What the build and publish need from the host. */
export interface PublishPorts {
  reads: PublishReads
  github: Pick<GitHub, `viewIssue` | `commentIssue` | `redeliverTag`>
  saves: PublishSaves
  now: () => Date
}

/** The releases in `stage` whose issue's project is live, by repository. */
export async function publishingAt(
  sql: postgres.Sql,
  stage: PublishStage,
  target?: string,
): Promise<PublishingRelease[]> {
  const live = await liveProjects(sql)
  const rows = await sql<PublishingRelease[]>`
    SELECT id, repo, issue, recipe, version, pr, tag, merge_commit AS "mergeCommit",
           pipeline, error, attempts, since, resend_tried_at AS "resendTriedAt"
      FROM queue_releases
     WHERE stage = ${stage} AND repo = COALESCE(${target ?? null}, repo)
     ORDER BY repo, created_at, id`
  return rows.filter((row) => live.has(projectOf(row.issue)))
}

/** {@link PublishSaves} on `queue_releases`, each guarded by the stage the row leaves. */
export function sqlPublishSaves(sql: postgres.Sql, now: () => Date): PublishSaves {
  const changed = announcing(sql)
  return {
    ...sqlStopSaves(sql, now),
    pipeline: async (id, url) =>
      changed(
        await sql`UPDATE queue_releases SET pipeline = ${url}, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'tag-build'`,
      ),
    built: async (id) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'publish', since = ${now()}, error = NULL,
            attempts = 0, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'tag-build'`,
      ),
    published: async (id) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'done', error = NULL, attempts = 0, since = ${now()},
            updated_at = ${now()}
          WHERE id = ${id} AND stage = 'publish'`,
      ),
    error: async (id, stage, error) =>
      changed(
        await sql`UPDATE queue_releases SET error = ${error}, updated_at = ${now()}
          WHERE id = ${id} AND stage = ${stage}`,
      ),
    resendTried: async (id) =>
      changed(
        await sql`UPDATE queue_releases SET resend_tried_at = ${now()}, updated_at = ${now()}
          WHERE id = ${id} AND stage = 'tag-build'`,
      ),
  }
}

/**
 * Asks GitHub to send the lost push of the tag of `r` again, which Woodpecker answered it has no
 * pipeline for, once {@link RESEND_MS} passed since `r` entered `tag-build` or since the last try,
 * and only before `WATCH_MS`. The try is saved before the call, so a crash or any outcome waits
 * {@link RESEND_MS} for the next one. Answers a line for a try; never throws.
 */
async function resendTag(
  ports: PublishPorts,
  r: PublishingRelease,
  tag: string,
  commit: string,
): Promise<string[]> {
  const now = ports.now().getTime()
  // No clock yet: the wait starts it. Past the limit: this pass fails the release.
  if (!r.since || now - new Date(r.since).getTime() >= WATCH_MS) return []
  if (now - new Date(r.resendTriedAt ?? r.since).getTime() < RESEND_MS) return []
  const name = `release of ${r.repo} ${r.version}`
  try {
    if (!await ports.saves.resendTried(r.id)) return []
    const sent = await ports.github.redeliverTag(r.repo, tag, commit)
    return [
      sent.kind === Redelivered.Sent
        ? `${name}: its tag push was sent again (delivery ${sent.delivery})`
        : `${name}: its tag push was not sent again: ${sent.why}`,
    ]
  } catch (error) {
    return [`${name}: its tag push was not sent again: ${reason(error).slice(0, TAIL_CHARS)}`]
  }
}

/**
 * Moves the `tag-build` release `r` to `publish` and answers what happened, in lines. With no saved
 * pipeline, the one Woodpecker lists for the tag is saved first; when it has none, the tag's lost
 * push may be asked for again ({@link resendTag}). A pipeline that passed moves the row on. Never
 * throws: a pipeline not listed yet or unreadable is a line, a running one no line, and one waiting
 * on the owner's approval saves that once; each is a wait, which fails the row past `WATCH_MS`
 * since it entered `tag-build`, or past `QUEUE_MS` while the found pipeline is created, pending,
 * running or unreadable, since a long CI queue can hold it for hours. A pipeline that ended any
 * other way or a malformed pipeline address fails it at once. A missing tag or missing or invalid
 * commit waits up to `WATCH_MS` even with a saved pipeline. With a valid commit, a malformed tag
 * name fails immediately.
 */
export async function watchTagBuild(
  ports: PublishPorts,
  r: PublishingRelease,
): Promise<string[]> {
  const { reads, saves } = ports
  const name = `release of ${r.repo} ${r.version}`
  const left = [`${name} left tag-build meanwhile`]
  const wait = (why: string, line: string[], limit?: Limit) =>
    waitRelease(saves, r, `tag-build`, ports.now(), why, line, limit)
  try {
    const saved = r.pipeline === null ? null : pipelineAddress(r.pipeline)
    if (r.pipeline !== null && saved === null) {
      throw new Error(`the saved pipeline is no Woodpecker pipeline`)
    }
    if (!r.tag || !r.mergeCommit || !SHA.test(r.mergeCommit)) {
      const why = `missing or invalid release tag or merge commit`
      return await wait(why, [`${name}: ${why}`])
    }
    if (!safeBranch(r.tag)) throw new Error(`the saved tag is no tag name`)
    const found = await reads.tagPipeline(r.repo, r.tag, r.mergeCommit, saved).catch(() => null)
    const build = found || null
    if (build && !saved && !await saves.pipeline(r.id, build.url)) return left
    const pipeline = build?.url ?? saved
    const status = build?.status
    if (!pipeline || !status) {
      const why = `could not verify ${
        pipeline ?? "a Woodpecker pipeline"
      } for ${r.tag} at ${r.mergeCommit}`
      const sent = found === false ? await resendTag(ports, r, r.tag, r.mergeCommit) : []
      return [
        ...await wait(why, [`${name}: ${why}`], pipeline ? QUEUE_LIMIT : undefined),
        ...sent,
      ]
    }
    if (RUNNING.includes(status)) return await wait(`${pipeline} is ${status}`, [], QUEUE_LIMIT)
    if (status === `success`) {
      if (!await saves.built(r.id)) return left
      return [`${name}: the tag build ${pipeline} passed`]
    }
    if (OWNER_ACTION.includes(status)) {
      const why = `${pipeline} is ${status}: approving the pipeline is the owner's action`
      const lines = await wait(why, [])
      if (lines.length > 0) return lines
      // Said once: a row that already holds this error gets no save and no line.
      const error = stopError(`tag-build`, why)
      if (r.error === error) return []
      await saves.error(r.id, `tag-build`, error).catch(() => false)
      return [`release of ${r.repo} waits at tag-build: ${why.slice(0, TAIL_CHARS)}`]
    }
    throw new Error(`${pipeline} ended ${status}`)
  } catch (error) {
    return await failRelease(saves, r, `tag-build`, reason(error))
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
 * save. Never throws: a package JSR does not show yet is a line naming it, a wait which fails the
 * row past `PUBLISH_MS` since it entered `publish`; a saved version that is no `x.y.z` fails it at
 * once.
 */
export async function confirmPublish(
  ports: PublishPorts,
  r: PublishingRelease,
): Promise<string[]> {
  const { reads, saves } = ports
  const version = r.version ?? ``
  if (!VERSION.test(version)) {
    return await failRelease(saves, r, `publish`, `the saved version is no x.y.z`)
  }
  const missing: string[] = []
  for (const name of r.recipe.jsr) {
    const shown = await reads.jsrPublished(`jsr:${name}@${version}`).catch(() => false)
    if (!shown) missing.push(name)
  }
  const name = `release of ${r.repo} ${version}`
  if (missing.length > 0) {
    const why = `JSR does not show ${missing.join(`, `)} at ${version} yet`
    return await waitRelease(saves, r, `publish`, ports.now(), why, [`${name}: ${why}`])
  }
  try {
    const lines = await announce(ports.github, r, version)
    if (!await saves.published(r.id)) return [...lines, `${name} left publish meanwhile`]
    return [`released ${r.repo} ${version} in code`, ...lines]
  } catch (error) {
    return [`${name} not saved as done: ${reason(error).slice(0, TAIL_CHARS)}`]
  }
}

/** Watches and confirms every release that may move now; answers what happened, in lines. */
export type ReleasePublishes = (target?: string) => Promise<string[]>

/**
 * This host's build and publish of releases: each pass watches every live `tag-build` release's
 * pipeline, then confirms every live `publish` release on JSR, the ones whose build it just saw
 * pass included, through `ports` and the saves on `sql`. Never throws: a failed read is one line.
 */
export function releasePublisher(
  sql: postgres.Sql,
  ports: Omit<PublishPorts, `saves` | `now`>,
  now: () => Date,
): ReleasePublishes {
  const all = { ...ports, saves: sqlPublishSaves(sql, now), now }
  return async (target) => {
    const lines: string[] = []
    try {
      for (const row of await publishingAt(sql, `tag-build`, target)) {
        lines.push(...await watchTagBuild(all, row))
      }
      for (const row of await publishingAt(sql, `publish`, target)) {
        lines.push(...await confirmPublish(all, row))
      }
    } catch (error) {
      lines.push(`releases not read: ${reason(error)}`)
    }
    return lines
  }
}
