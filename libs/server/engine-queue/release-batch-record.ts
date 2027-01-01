/**
 * The two passes a batched release adds (docs/queue-releases.md, "Releases in batches"): recording
 * a release for merged changes that no lead asked one for ({@link recordBatches}), and telling the
 * owner when such a release fails ({@link releaseAlerter}), since no lead hears of it.
 *
 * @module
 */
import { type Pusher, PushKind } from "@server/engine-pushes/+lib.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type postgres from "postgres"
import { requiresMergeCommit } from "./gate-sweep.ts"
import type { GitHub } from "./github.ts"
import { parseRecipe, RECIPE_PATH } from "./recipe.ts"
import { projectOf, pullUrl } from "./refs.ts"
import { batchGate, broughtBy, readBatch, RELEASE_TITLE } from "./release-batch.ts"
import {
  type BumpPorts,
  checkRepo,
  highestUsed,
  IN_FLIGHT,
  jsrMeta,
  nextVersion,
} from "./release-bump.ts"
import { announcing, reason, type ReleaseHold } from "./release-stop.ts"
import { liveProjects } from "./store.ts"

/** What {@link recordBatches} needs from the host. */
export type RecordPorts = Pick<BumpPorts, `scratch` | `fetch`> & {
  github: Pick<GitHub, `mainFile` | `openPullsTitled` | `bumpView` | `mergedPullTexts`>
  held: ReleaseHold
  now: () => Date
}

/**
 * Records a `queued` release for each repository that has had a release, has none busy now, whose
 * project is live and not stopped, whose recipe on main has a `batch` and whose gate is open
 * (`release-batch.ts`). The newest releasable commit whose merged pull request has no release yet
 * gives that PR as the release's `source` and `issue`. A commit on main's first-parent line names
 * its PR as ` (#n)`. A commit a merge brought in belongs to the merged PR whose merge commit is
 * that commit or the innermost such merge, read from the newest merged PRs, never to a train.
 * Never throws: a read that fails is one line, and never stops the next repository.
 */
export async function recordBatches(
  sql: postgres.Sql,
  ports: RecordPorts,
  target?: string,
): Promise<string[]> {
  const { github } = ports
  // The stages in which a release row speaks for its repository, so no batch records another. Read
  // here: this module and `release-bump.ts` import each other.
  const busy = [`queued`, ...IN_FLIGHT, `failed`]
  const changed = announcing(sql)
  const record = async (repo: string): Promise<string[]> => {
    const waits = (why: string) => [`batched release of ${repo} waits: ${why}`]
    checkRepo(repo)
    // The stop is read the way a queued row's is; no row has this id, so nothing is written.
    const probe = { id: uuidV7(), repo, issue: `${repo}#1`, attempts: 0, since: null }
    if (await ports.held(probe, `queued`) !== null) return []
    const text = await github.mainFile(repo, RECIPE_PATH)
    if (text === null) return []
    const recipe = parseRecipe(text, repo)
    if (typeof recipe === `string`) return waits(recipe)
    if (!recipe.batch) return []
    // A batch that failed before its PR is resolved at once, so without this wait the next merged
    // PR would be recorded, fail the same way and alert the owner again, once per PR.
    const period = recipe.batch.everyHours * 3_600_000
    const [dropped] = await sql<{ at: Date }[]>`
      SELECT updated_at AS at FROM queue_releases
       WHERE repo = ${repo} AND stage = 'resolved' AND issue = source
         AND updated_at > ${new Date(ports.now().getTime() - period)}
       ORDER BY updated_at DESC LIMIT 1`
    if (dropped) {
      const again = new Date(dropped.at.getTime() + period).toISOString()
      return waits(`its last batched release failed; it tries again at ${again}`)
    }
    const read = await readBatch(ports.scratch.run, { repo, recipe }, `main`)
    if (!read?.level) return []
    const open = await github.openPullsTitled(repo, RELEASE_TITLE)
    let version = ``
    // Only an open release PR needs the version this batch would take.
    if (open.length > 0) {
      const meta = await jsrMeta(ports.fetch, recipe.jsr[0])
      const used = meta && highestUsed(meta)
      if (!used) return waits(`JSR gives no readable versions of ${recipe.jsr[0]}`)
      version = nextVersion(used, read.level)
    }
    const gate = batchGate(open, read, recipe.batch.everyHours, version, ports.now())
    if (`wait` in gate) return waits(gate.wait)
    const mergesOf = broughtBy(read.history)
    /** The newest merged PRs by merge commit, read once, for the first commit a merge brought. */
    let pulls: Map<string | null, number> | undefined
    const asked = new Set<number>()
    for (const { pr, sha } of read.commits) {
      const merges = mergesOf(sha)
      let [number, landed] = [pr, sha]
      // A commit a merge brought in: its first line's number is not trusted, nor even read.
      if (merges.length > 0) {
        pulls ??= new Map(
          (await github.mergedPullTexts(repo)).map((pull) => [pull.mergeCommit, pull.number]),
        )
        const merge = [sha, ...merges].find((id) => pulls?.has(id))
        number = merge ? pulls.get(merge) ?? null : null
        if (!merge || number === null || asked.has(number)) continue
        asked.add(number)
        landed = merge
      }
      if (number === null) continue
      const source = `${repo}#${number}`
      const [used] = await sql`SELECT 1 FROM queue_releases WHERE source = ${source}`
      if (used) continue
      const view = await github.bumpView(source)
      if (view.mergeCommit?.oid !== landed) continue
      // A train carries other PRs' changes, even on main's first-parent line: skip it so the real
      // source is used or the repository waits instead.
      if (requiresMergeCommit(view.title, view.headRefName)) continue
      const now = ports.now()
      const inserted = await changed(
        await sql`INSERT INTO queue_releases
            (id, source, repo, issue, level, recipe, stage, after, created_at, updated_at)
          SELECT ${uuidV7()}, ${source}, ${repo}, ${source}, ${read.level}, ${sql.json(recipe)},
            'queued', NULL, ${now}, ${now}
          WHERE NOT EXISTS (
            SELECT 1 FROM queue_releases WHERE repo = ${repo} AND stage IN ${sql(busy)})
          ON CONFLICT (source) DO NOTHING`,
      )
      return inserted ? [`release of ${repo}: recorded a ${read.level} batch for ${source}`] : []
    }
    return waits(`no merged pull request without a release names an unreleased commit`)
  }

  let repos: string[]
  try {
    const live = await liveProjects(sql)
    const rows = await sql<{ repo: string }[]>`
      SELECT DISTINCT repo FROM queue_releases r
       WHERE repo = COALESCE(${target ?? null}, repo) AND NOT EXISTS (
        SELECT 1 FROM queue_releases o WHERE o.repo = r.repo AND o.stage IN ${sql(busy)})
      ORDER BY repo`
    repos = rows.map((row) => row.repo).filter((repo) => live.has(repo.split(`/`)[1]))
  } catch (error) {
    return [`batches not read: ${reason(error)}`]
  }
  const lines: string[] = []
  for (const repo of repos) {
    try {
      lines.push(...await record(repo))
    } catch (error) {
      lines.push(`batched release of ${repo} waits: ${reason(error).slice(0, 300)}`)
    }
  }
  return lines
}

/** A release a batch recorded that failed. */
interface FailedBatch {
  id: string
  repo: string
  source: string
  version: string | null
  pr: string | null
  error: string | null
}

/**
 * Tells the owner of each `failed` release of a live project that a batch recorded (its `issue` is
 * its `source`): an urgent push with the saved error, then one comment on that pull request, which
 * is public and so never holds the error. The comment names the row, so one already there means
 * the owner was told. A push not sent or a comment that failed is a line, tried again next pass,
 * also for a day after the row is `resolved` (`release-stop.ts`), and no longer. Never throws.
 */
export function releaseAlerter(
  sql: postgres.Sql,
  ports: { github: Pick<GitHub, `viewIssue` | `commentIssue`>; push: Pusher; now: () => Date },
): (target?: string) => Promise<string[]> {
  /** The rows this process is done with, and those it pushed but has yet to comment on. */
  const [done, pushed] = [new Set<string>(), new Set<string>()]
  return async (target) => {
    let rows: FailedBatch[]
    try {
      const live = await liveProjects(sql)
      const dayAgo = new Date(ports.now().getTime() - 24 * 3_600_000)
      rows = (await sql<FailedBatch[]>`
        SELECT id, repo, source, version, pr, error FROM queue_releases
         WHERE issue = source AND repo = COALESCE(${target ?? null}, repo)
           AND (stage = 'failed' OR stage = 'resolved' AND updated_at > ${dayAgo})
         ORDER BY created_at, id`)
        .filter((row) => live.has(projectOf(row.source)) && !done.has(row.id))
    } catch (error) {
      return [`failed batches not read: ${reason(error)}`]
    }
    const lines: string[] = []
    for (const row of rows) {
      const version = row.version ?? `no version yet`
      const name = `the batched release of ${row.repo} ${version}`
      const body = `<!-- agent -->\n<!-- batched release ${row.id} -->\n` +
        `The batched release of ${row.repo} (${version}) failed. ` +
        `Bump pull request: ${row.pr ? pullUrl(row.pr) : `none`}. The owner was told.`
      try {
        const view = await ports.github.viewIssue(row.source)
        if (view.comments.some((comment) => comment.body.trim() === body)) {
          done.add(row.id)
          continue
        }
        if (!pushed.has(row.id)) {
          const outcome = await ports.push({
            kind: PushKind.Urgent,
            title: `Release of ${row.repo} failed`,
            body: `${row.repo} (${version}): ${row.error ?? `no error saved`}`,
          }, null)
          if (!outcome.sent) {
            lines.push(`${name} failed, and the push was not sent: ${outcome.detail}`)
            continue
          }
          pushed.add(row.id)
        }
        await ports.github.commentIssue(row.source, body)
        done.add(row.id)
        lines.push(`told the owner that ${name} failed`)
      } catch (error) {
        lines.push(`${name} failed, not yet told in full: ${reason(error).slice(0, 300)}`)
      }
    }
    return lines
  }
}
