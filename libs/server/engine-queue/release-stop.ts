/**
 * How a recorded release stops (docs/queue-releases.md, "A stopped release"), ported from the old
 * engine's `fail` and `resolution` (`src/release.ts`) with bounded retries the old engine did not
 * have. Each step of a release (`release-bump.ts`, `release-tag.ts`, `release-publish.ts`) ends a
 * pass in one of three ways besides moving on (a batch's wait, `release-batch.ts`, has no limit):
 * it waits, it stops in a way a retry can fix, or it stops for good. A wait fails once it has
 * lasted past its stage's limit, measured from `since`; a retryable stop fails on its
 * {@link MAX_ATTEMPTS}th time; a final stop fails at once. A `failed` row holds its repository (`queuedToOpen`) until {@link resolveFailed} sees it abandoned, finished
 * by hand or overtaken, and the tick hands its item to a lead (`landReleases` in `landed.ts`).
 * Before its tag is pushed, a release of a stopped project is held instead ({@link releaseHold}).
 *
 * Every save is guarded by the row still being in the stage it was read in, and every error keeps
 * the convention `the <stage> step stopped: <why>`, at most {@link TAIL_CHARS} characters.
 *
 * @module
 */
import type postgres from "postgres"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { readDeletedGroupStops } from "@server/engine-settings/groups.ts"
import type { GitHub } from "./github.ts"
import { projectStopped } from "./holds.ts"
import { compareVersions } from "./pin-bump.ts"
import type { Recipe } from "./recipe.ts"
import { projectOf } from "./refs.ts"
import { StepStop, TAIL_CHARS } from "./scratch-tree.ts"
import { liveProjects } from "./store.ts"
import type { ConditionReads } from "./wakes.ts"

/** How many times a retryable stop may happen in one stage before the release fails. */
export const MAX_ATTEMPTS = 3
/** How long a release may wait in `queued`, `bump-pr` or `checks`: the old `MAX_PENDING_MS`. */
export const PENDING_MS = 2 * 60 * 60 * 1000
/** How long a release may wait for its tag's build: the old `MAX_WATCH_MS`. */
export const WATCH_MS = 3 * 60 * 60 * 1000
/**
 * How long a release may wait on a tag pipeline Woodpecker lists as created, pending or running,
 * or on a check of its bump PR that has not ended: a long CI queue can hold one pending for hours
 * before it starts (spy4x/issuemill#1361, #1977). A followed bump PR's every wait may last as long.
 */
export const QUEUE_MS = 24 * 60 * 60 * 1000
/** How long a release may wait for JSR to show its version: the old `MAX_PUBLISH_MS`. */
export const PUBLISH_MS = 30 * 60 * 1000

/** A stage a release is in while the tick moves it. */
export type Stage = `queued` | `bump-pr` | `checks` | `tag-build` | `publish`

/** How long a wait may last, and how its error says so. */
export interface Limit {
  ms: number
  words: string
}

/** The limit of a wait on CI that has not ended: {@link QUEUE_MS}. */
export const QUEUE_LIMIT: Limit = { ms: QUEUE_MS, words: `24 hours` }

/** How long a release may wait in each stage, and how its error says so. */
const LIMITS: Record<Stage, Limit> = {
  queued: { ms: PENDING_MS, words: `2 hours` },
  "bump-pr": { ms: PENDING_MS, words: `2 hours` },
  checks: { ms: PENDING_MS, words: `2 hours` },
  "tag-build": { ms: WATCH_MS, words: `3 hours` },
  publish: { ms: PUBLISH_MS, words: `30 minutes` },
}

/** A stop no retry can fix: the release fails at once. */
export class FinalStop extends StepStop {}

/** What a stop needs of the row it was read from. */
export interface StoppableRelease {
  id: string
  repo: string
  /** How many retryable stops this stage has had. */
  attempts: number
  /** When the row entered its stage, or, in `queued`, began its current wait. */
  since: Date | null
}

/** The saves of a stop; each answers whether the row was still in `stage`. */
export interface StopSaves {
  /** A retryable stop: `error` and `attempts` saved, the stage kept. */
  retry(id: string, stage: Stage, error: string, attempts: number): Promise<boolean>
  /** `stage = 'failed'` with `error`. */
  fail(id: string, stage: Stage, error: string): Promise<boolean>
  /** The wait's clock started: `since` now, on a row that has none. */
  clock(id: string, stage: Stage): Promise<boolean>
}

/**
 * What a release save does with its statement's result: announces the rows it changed
 * (`engine_change`, right after the write) and answers whether it changed any.
 */
export const announcing = (sql: postgres.Sql) => async (result: { count: number }) => {
  await announceEngineChange(sql, result.count)
  return result.count > 0
}

/** {@link StopSaves} on `queue_releases`, each guarded by the stage the row was read in. */
export function sqlStopSaves(sql: postgres.Sql, now: () => Date): StopSaves {
  const changed = announcing(sql)
  return {
    retry: async (id, stage, error, attempts) =>
      changed(
        await sql`UPDATE queue_releases SET error = ${error}, attempts = ${attempts},
            updated_at = ${now()}
          WHERE id = ${id} AND stage = ${stage}`,
      ),
    fail: async (id, stage, error) =>
      changed(
        await sql`UPDATE queue_releases SET stage = 'failed', error = ${error},
            attempts = 0, since = ${now()}, updated_at = ${now()}
          WHERE id = ${id} AND stage = ${stage}`,
      ),
    clock: async (id, stage) =>
      changed(
        await sql`UPDATE queue_releases SET since = ${now()}, updated_at = ${now()}
          WHERE id = ${id} AND stage = ${stage} AND since IS NULL`,
      ),
  }
}

/** A stage before the release's tag is pushed, where a project stop holds it. */
export type HeldStage = `queued` | `bump-pr` | `checks`

/** Why the release `r` in `stage` is held, or `null` when it may go on. Never throws. */
export type ReleaseHold = (
  r: StoppableRelease & { issue: string },
  stage: HeldStage,
) => Promise<string | null>

/**
 * Holds a release while the project of its repository or issue is stopped manually or belongs to
 * a deleted group, or if either read fails. A held release's wait clock is cleared, so its
 * limit starts anew after the stop is cleared, and `attempts` goes back to what the step read, so
 * checks a stop interrupted count none. A row that already is so is not written.
 */
export function releaseHold(sql: postgres.Sql, now: () => Date): ReleaseHold {
  const changed = announcing(sql)
  return async (r, stage) => {
    try {
      const projects = [r.repo.split(`/`)[1], projectOf(r.issue)]
      const [stop] = await sql<{ reason: string }[]>`
        SELECT reason FROM project_stops WHERE project IN ${sql(projects)} ORDER BY project LIMIT 1`
      let why: string | undefined = stop?.reason
      if (why === undefined) {
        const deleted = await readDeletedGroupStops(sql)
        why = deleted.get(projects[0]) ?? deleted.get(projects[1])
        if (why === undefined) return null
      }
      await changed(
        await sql`UPDATE queue_releases SET since = NULL, attempts = ${r.attempts},
            updated_at = ${now()}
          WHERE id = ${r.id} AND stage = ${stage}
            AND (since IS NOT NULL OR attempts <> ${r.attempts})`,
      )
      return projectStopped(why)
    } catch (error) {
      return `its project's stop could not be read: ${reason(error).slice(0, TAIL_CHARS)}`
    }
  }
}

/** The text of a stop, on one line. */
export const reason = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ` `)

/** The error a release saves when it stops in `stage`. */
export const stopError = (stage: Stage, why: string): string =>
  `the ${stage} step stopped: ${why}`.slice(0, TAIL_CHARS)

/** Fails `r` in `stage` for `why` and answers its line. Never throws. */
export async function failRelease(
  saves: StopSaves,
  r: StoppableRelease,
  stage: Stage,
  why: string,
): Promise<string[]> {
  try {
    if (!await saves.fail(r.id, stage, stopError(stage, why))) {
      return [`release of ${r.repo} left ${stage} meanwhile`]
    }
  } catch (error) {
    return [`release of ${r.repo} failed at ${stage}, unsaved: ${reason(error).slice(0, 200)}`]
  }
  return [`release of ${r.repo} failed at ${stage}: ${why.slice(0, TAIL_CHARS)}`]
}

/**
 * Saves the retryable stop `why` of `r` in `stage` as its `attempts`th, by default one more than
 * the row holds, and answers its line; the {@link MAX_ATTEMPTS}th fails the release instead. Never
 * throws.
 */
export async function retryRelease(
  saves: StopSaves,
  r: StoppableRelease,
  stage: Stage,
  why: string,
  attempts = r.attempts + 1,
): Promise<string[]> {
  if (attempts >= MAX_ATTEMPTS) return await failRelease(saves, r, stage, why)
  await saves.retry(r.id, stage, stopError(stage, why), attempts).catch(() => false)
  const of = `attempt ${attempts} of ${MAX_ATTEMPTS}`
  return [`release of ${r.repo} stopped at ${stage} (${of}): ${why.slice(0, TAIL_CHARS)}`]
}

/** Saves the stop `error` of `r` in `stage`: {@link FinalStop} fails it, anything else retries. */
export const stopRelease = (
  saves: StopSaves,
  r: StoppableRelease,
  stage: Stage,
  error: unknown,
): Promise<string[]> =>
  error instanceof FinalStop
    ? failRelease(saves, r, stage, reason(error))
    : retryRelease(saves, r, stage, reason(error))

/**
 * A wait of `r` in `stage` for `why`: `line` while it is within `limit`, by default its stage's,
 * since `since`, starting the clock on a row with none, and the release's failure once it is past
 * it. Never throws.
 */
export async function waitRelease(
  saves: StopSaves,
  r: StoppableRelease,
  stage: Stage,
  now: Date,
  why: string,
  line: string[],
  limit: Limit = LIMITS[stage],
): Promise<string[]> {
  if (r.since === null) {
    await saves.clock(r.id, stage).catch(() => false)
    return line
  }
  if (now.getTime() - new Date(r.since).getTime() < limit.ms) return line
  return await failRelease(saves, r, stage, `${why} after ${limit.words}`)
}

/** A `failed` release, as {@link releaseResolver} reads it. */
export interface FailedRelease {
  id: string
  repo: string
  issue: string
  recipe: Recipe
  version: string | null
  pr: string | null
  head: string | null
}

/** What {@link resolveFailed} needs from the host. */
export interface ResolvePorts {
  github: Pick<GitHub, `prState`>
  jsrPublished: ConditionReads[`jsrPublished`]
  /** JSR's latest stable version of the package `name`, or `null` when it cannot be read. */
  jsrLatest(name: string): Promise<string | null>
  /** Deletes the release branch of `version`, only while it is at `head` (`release-bump.ts`). */
  deleteBranch(repo: string, version: string, head: string): Promise<unknown>
  /** `failed` → `resolved`; answers whether the row was still `failed`. */
  resolved(id: string): Promise<boolean>
}

/**
 * Why the `failed` release `r` no longer holds its repository, or `null` while it does. It was
 * abandoned: it failed before its bump PR existed, or that PR was closed unmerged; its branch is
 * then deleted first, while still at the saved head. Or JSR shows every package of its recipe at
 * its version (finished by hand), or every one at a newer version (overtaken). Throws when its PR
 * cannot be read or its branch cannot be deleted.
 */
async function resolution(ports: ResolvePorts, r: FailedRelease): Promise<string | null> {
  const abandoned = !r.pr
    ? `it failed before its bump PR existed`
    : await ports.github.prState(r.pr) === `closed`
    ? `${r.pr} was closed unmerged`
    : null
  if (abandoned) {
    if (r.version && r.head) await ports.deleteBranch(r.repo, r.version, r.head)
    return abandoned
  }
  if (!r.version || r.recipe.jsr.length === 0) return null
  let published = true
  for (const name of r.recipe.jsr) {
    published = await ports.jsrPublished(`jsr:${name}@${r.version}`)
    if (!published) break
  }
  if (published) return `${r.version} is on JSR`
  for (const name of r.recipe.jsr) {
    const latest = await ports.jsrLatest(name)
    if (!latest || compareVersions(latest, r.version) <= 0) return null
  }
  return `a newer version than ${r.version} is on JSR`
}

/**
 * Moves the `failed` release `r` to `resolved` once it no longer holds its repository
 * ({@link resolution}) and answers what happened, in lines. Never throws: an unreadable PR is a
 * line and keeps the row, as does a branch delete that fails. JSR's reads cannot tell an unreadable
 * answer from a version it does not show (`wakes.ts`), so both keep the row with no line.
 */
export async function resolveFailed(ports: ResolvePorts, r: FailedRelease): Promise<string[]> {
  let why
  try {
    why = await resolution(ports, r)
  } catch (error) {
    return [`the failed release of ${r.repo} stays: ${reason(error).slice(0, TAIL_CHARS)}`]
  }
  if (why === null) return []
  if (!await ports.resolved(r.id)) return [`the failed release of ${r.repo} left failed meanwhile`]
  return [`the failed release of ${r.repo} no longer holds it: ${why}`]
}

/** How long a queued release waits behind a failed one before it is reported as held. */
export const HELD_MS = 4 * 60 * 60 * 1000

/** A `queued` release behind a `failed` one of its repository, with both rows' times. */
interface HeldRow {
  id: string
  repo: string
  version: string | null
  pr: string | null
  failedAt: Date
  issue: string
  queuedAt: Date
}

/**
 * A line for each `failed` release not yet in `reported` whose repository has `queued` releases of
 * `live` projects, the longest waiting for {@link HELD_MS} or more: it names them and the way out,
 * and adds the failed row to `reported`. A wait starts at the later of the queued row's making and
 * the failure.
 */
async function heldLines(
  sql: postgres.Sql,
  live: ReadonlySet<string>,
  now: Date,
  reported: Set<string>,
  target?: string,
): Promise<string[]> {
  const rows = await sql<HeldRow[]>`
    SELECT f.id, f.repo, f.version, f.pr, COALESCE(f.since, f.updated_at) AS "failedAt", q.issue,
      q.created_at AS "queuedAt"
    FROM queue_releases f JOIN queue_releases q ON q.repo = f.repo AND q.stage = 'queued'
    WHERE f.stage = 'failed' AND f.repo = COALESCE(${target ?? null}, f.repo)
    ORDER BY f.created_at, f.id`
  const held = new Map<string, { row: HeldRow; count: number; since: number }>()
  for (const row of rows.filter((row) => live.has(projectOf(row.issue)))) {
    const since = Math.max(row.queuedAt.getTime(), row.failedAt.getTime())
    const seen = held.get(row.id)
    held.set(row.id, {
      row,
      count: (seen?.count ?? 0) + 1,
      since: Math.min(since, seen?.since ?? since),
    })
  }
  const lines: string[] = []
  for (const [id, { row, count, since }] of held) {
    if (reported.has(id) || now.getTime() - since < HELD_MS) continue
    reported.add(id)
    const wayOut = row.pr
      ? `finish it by hand so JSR shows that version or a newer one, or close ${row.pr} ` +
        `unmerged if it is still open`
      : `the line on why it stays failed says what stops it`
    lines.push(
      `releases of ${row.repo} are held: ${count} queued behind its failed release of ` +
        `${row.version ?? `no version`}, waiting since ${new Date(since).toISOString()}; ${wayOut}`,
    )
  }
  return lines
}

/**
 * Resolves every failed release that no longer holds its repository and reports those that have
 * held a queued one for long; answers lines.
 */
export type ReleaseResolves = (target?: string) => Promise<string[]>

/**
 * This host's resolution of failed releases: each pass reads every `failed` row of a live project,
 * oldest first, and resolves it through `ports` and a save on `sql` guarded by `stage = 'failed'`.
 * Then it reports each row, of any project, still holding a live queued release for
 * {@link HELD_MS}, once per process. Never throws: a failed read is one line.
 */
export function releaseResolver(
  sql: postgres.Sql,
  ports: Omit<ResolvePorts, `resolved`>,
  now: () => Date,
): ReleaseResolves {
  const changed = announcing(sql)
  const resolved = async (id: string) =>
    changed(
      await sql`UPDATE queue_releases SET stage = 'resolved', attempts = 0, since = ${now()},
        updated_at = ${now()}
        WHERE id = ${id} AND stage = 'failed'`,
    )
  /** The failed rows this process already reported as holding others. */
  const reported = new Set<string>()
  return async (target) => {
    const lines: string[] = []
    try {
      const live = await liveProjects(sql)
      const rows = await sql<FailedRelease[]>`
        SELECT id, repo, issue, recipe, version, pr, head FROM queue_releases
         WHERE stage = 'failed' AND repo = COALESCE(${target ?? null}, repo)
         ORDER BY created_at, id`
      for (const row of rows.filter((row) => live.has(projectOf(row.issue)))) {
        lines.push(...await resolveFailed({ ...ports, resolved }, row))
      }
      lines.push(...await heldLines(sql, live, now(), reported, target))
    } catch (error) {
      lines.push(`failed releases not read: ${reason(error)}`)
    }
    return lines
  }
}
