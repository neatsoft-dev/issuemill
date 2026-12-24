/**
 * The shape the dispatcher's hourly steps share (`seed-sync.ts`, `library-upgrade.ts`): at most
 * once an hour, over the live projects' repositories, one after another. Outcomes are log lines;
 * nothing throws out of a step.
 *
 * @module
 */
import type postgres from "postgres"
import { liveRepos } from "./live-red-main.ts"
import { readOwnPause } from "./own-settings.ts"

/** The least time between two starts of a step. */
const EVERY_MS = 60 * 60 * 1000

/** What a step needs from the machine. */
export interface HourlyDeps {
  /** Why the own pause holds the engine, or `null`. */
  paused(): Promise<string | null>
  /** The repositories of the live projects, `owner/repo`, any owner's. */
  repos(): Promise<string[]>
  /** Now, in epoch milliseconds. */
  now(): number
  log(line: string): void
  /** Once aborted, no further repository is started. */
  signal: AbortSignal
}

/** The deps on this host's Postgres. */
export function hostHourlyDeps(
  sql: postgres.Sql,
  log: (line: string) => void,
  signal: AbortSignal,
): HourlyDeps {
  return {
    paused: () => readOwnPause(sql),
    repos: () => liveRepos(sql),
    now: () => Date.now(),
    log,
    signal,
  }
}

export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * Runs `step` on each of `repos`, one after another. One repository's failure is a log line under
 * `source` and never stops the next.
 */
export async function eachRepo(
  source: string,
  deps: HourlyDeps,
  repos: string[],
  step: (repo: string) => Promise<void>,
): Promise<void> {
  for (const repo of repos) {
    if (deps.signal.aborted) return
    await step(repo).catch((error) => deps.log(`${source}: ${repo} failed: ${messageOf(error)}`))
  }
}

/**
 * The step a pass awaits: `pass` over the live repositories, at most once an hour. The hour is kept
 * in memory, so a restart checks again. While the own pause is set nothing is read and the hour is
 * not used up.
 */
export function hourly(
  source: string,
  deps: HourlyDeps,
  pass: (repos: string[]) => Promise<void>,
): () => Promise<void> {
  let last: number | null = null
  return async () => {
    const now = deps.now()
    // A clock moved back leaves `last` ahead of `now`, which must not hold the step.
    if (last !== null && last <= now && now - last < EVERY_MS) return
    let repos: string[]
    try {
      if (await deps.paused()) return
      repos = await deps.repos()
    } catch (error) {
      return deps.log(`${source}: live projects not read: ${messageOf(error)}`)
    }
    last = now
    await pass(repos)
  }
}
