/**
 * How a recorded release stops (docs/engine-queue.md, "A stopped release"), ported from the old
 * engine's `fail` and `resolution` (`src/release.ts`) with bounded retries the old engine did not
 * have. Each step of a release (`release-bump.ts`, `release-tag.ts`, `release-publish.ts`) ends a
 * pass in one of three ways besides moving on: it waits, it stops in a way a retry can fix, or it
 * stops for good. A wait fails once it has lasted past its stage's limit, measured from `since`; a
 * retryable stop fails on its {@link MAX_ATTEMPTS}th time; a final stop fails at once. A `failed`
 * row holds its repository (`queuedToOpen`) until {@link resolveFailed} sees it abandoned or
 * finished by hand, and the tick hands its item to a lead (`landReleases` in `landed.ts`).
 *
 * Every save is guarded by the row still being in the stage it was read in, and every error keeps
 * the convention `the <stage> step stopped: <why>`, at most {@link TAIL_CHARS} characters.
 *
 * @module
 */
import type postgres from "postgres"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import type { GitHub } from "./github.ts"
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
}

/** What {@link resolveFailed} needs from the host. */
export interface ResolvePorts {
  github: Pick<GitHub, `prState`>
  jsrPublished: ConditionReads[`jsrPublished`]
  /** `failed` → `resolved`; answers whether the row was still `failed`. */
  resolved(id: string): Promise<boolean>
}

/**
 * Why the `failed` release `r` no longer holds its repository, or `null` while it does: it failed
 * before its bump PR existed, its bump PR was closed unmerged (abandoned), or JSR shows every
 * package of its recipe at its version (finished by hand). Throws when its PR cannot be read.
 */
async function resolution(ports: ResolvePorts, r: FailedRelease): Promise<string | null> {
  if (!r.pr) return `it failed before its bump PR existed`
  if (await ports.github.prState(r.pr) === `closed`) return `${r.pr} was closed unmerged`
  if (!r.version || r.recipe.jsr.length === 0) return null
  for (const name of r.recipe.jsr) {
    if (!await ports.jsrPublished(`jsr:${name}@${r.version}`)) return null
  }
  return `${r.version} is on JSR`
}

/**
 * Moves the `failed` release `r` to `resolved` once it no longer holds its repository
 * ({@link resolution}) and answers what happened, in lines. Never throws: an unreadable PR is a
 * line and keeps the row. JSR's read cannot tell an unreadable answer from a version it does not
 * show (`wakes.ts`), so both keep the row with no line.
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

/** Resolves every failed release that no longer holds its repository; answers lines. */
export type ReleaseResolves = () => Promise<string[]>

/**
 * This host's resolution of failed releases: each pass reads every `failed` row of a live project,
 * oldest first, and resolves it through `ports` and a save on `sql` guarded by `stage = 'failed'`.
 * Never throws: a failed read is one line.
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
  return async () => {
    const lines: string[] = []
    try {
      const live = await liveProjects(sql)
      const rows = await sql<FailedRelease[]>`
        SELECT id, repo, issue, recipe, version, pr FROM queue_releases
         WHERE stage = 'failed' ORDER BY created_at, id`
      for (const row of rows.filter((row) => live.has(projectOf(row.issue)))) {
        lines.push(...await resolveFailed({ ...ports, resolved }, row))
      }
    } catch (error) {
      lines.push(`failed releases not read: ${reason(error)}`)
    }
    return lines
  }
}
