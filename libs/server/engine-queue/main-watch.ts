/**
 * The watch on main's push pipeline (docs/queue-dispatch.md, "When a pass runs"): on each dispatcher
 * poll it reads the newest one of every repository that merges on green, and once it has passed
 * queues a merge step for that repository, so the next ready PR does not wait for a gate sweep.
 *
 * @module
 */
import type postgres from "postgres"
import { readDeletedGroupStops } from "@server/engine-settings/groups.ts"
import { install } from "@server/engine-settings/install.ts"
import { failureCategory } from "./failure.ts"
import { readOwnPause } from "./own-settings.ts"

/** The newest push pipeline on a repository's main. */
export interface MainPipeline {
  number: number
  status: string
  /** Mixed pushes verified against main, when none can be cancelled. */
  page?: string
}

/** The most merge steps one passed pipeline queues while GitHub fails them. */
export const STEP_TRIES = 3

/** What the watch remembers of one repository. */
export interface MainMemory {
  /** The pipeline seen passed once. */
  seen: number | null
  /** The pipeline a merge step was queued for; `null` again once a failed step is to be retried. */
  done: number | null
  /** The mixed page that produced the handled pipeline. */
  donePage?: string
  /** The steps queued for `seen`. */
  tries: number
}

/**
 * Whether `read` queues a merge step, and the next memory. A passed pipeline queues one on the
 * second poll that sees it, since its status can reach GitHub a moment after Woodpecker finishes.
 * A new pipeline number starts its count of tries again.
 */
export function judgeMain(
  memory: MainMemory,
  read: MainPipeline | null,
): { step: boolean; memory: MainMemory } {
  if (read?.status !== `success` || memory.done === read.number) return { step: false, memory }
  if (memory.seen !== read.number) {
    return { step: false, memory: { ...memory, seen: read.number, tries: 0 } }
  }
  return { step: true, memory: { ...memory, done: read.number, tries: memory.tries + 1 } }
}

/** What the watch needs from the machine. */
export interface MainWatchPorts {
  /** The repositories to watch now: none while the engine is paused. */
  repos(): Promise<string[]>
  /** The newest push pipeline on `repo`'s main, or `null`. */
  read(repo: string, donePage?: string): Promise<MainPipeline | null>
  /** Queues a merge step for `repo`, which calls `failed` when it is to be tried again. */
  step(repo: string, failed: () => void): void
  log(text: string): void
}

/**
 * The watch: one `poll` per dispatcher poll. It returns at once, so a slow Woodpecker delays no
 * poll, and a poll that finds the last one still reading does nothing. `settled` resolves once no
 * read is in flight. A failed step is queued again while its pipeline is still the newest passed
 * one, {@link STEP_TRIES} times in all. A failed read is logged once per repository until its
 * category changes, and holds back no other repository.
 */
export function mainWatch(ports: MainWatchPorts) {
  const memory = new Map<string, MainMemory>()
  // Per repository; the empty key is the list of them.
  const failures = new Map<string, string>()
  let running: Promise<void> | null = null
  const failed = (key: string, what: string, error: unknown) => {
    const category = failureCategory(error)
    if (category !== failures.get(key)) ports.log(`dispatcher: ${what} not watched: ${category}`)
    failures.set(key, category)
  }
  /** Lets the next poll queue pipeline `number` of `repo` again, within its tries. */
  const retry = (repo: string, number: number) => {
    const now = memory.get(repo)
    if (now?.done === number && now.tries < STEP_TRIES) memory.set(repo, { ...now, done: null })
  }
  const watchOne = async (repo: string) => {
    try {
      const previous = memory.get(repo)
      const read = await ports.read(repo, previous?.done == null ? undefined : previous.donePage)
      // A step can fail during the read. Judge against the latest memory.
      const next = judgeMain(memory.get(repo) ?? { seen: null, done: null, tries: 0 }, read)
      if (read) {
        next.memory.donePage = read.status === `success` && next.memory.done === read.number
          ? read.page
          : undefined
      }
      memory.set(repo, next.memory)
      const { done } = next.memory
      if (next.step) ports.step(repo, () => retry(repo, done!))
      failures.delete(repo)
    } catch (error) {
      failed(repo, `main of ${repo}`, error)
    }
  }
  const watch = async () => {
    try {
      const repos = await ports.repos()
      failures.delete(``)
      await Promise.all(repos.map(watchOne))
    } catch (error) {
      failed(``, `main`, error)
    }
  }
  return {
    poll() {
      running ??= watch().finally(() => running = null)
    },
    settled: (): Promise<void> => running ?? Promise.resolve(),
  }
}

/**
 * Reads the default branches for one {@link mainWatch}: the first repository of a poll to need its
 * tip has `readTips` read every watched one's, and the poll's others share that answer. A poll in
 * which none needs a tip reads nothing. `repos` starts the next poll. A failure that GitHub gives
 * for one repository fails only that one's `tip`.
 */
export function pollTips<T>(
  watched: () => Promise<string[]>,
  readTips: (repos: readonly string[]) => Promise<ReadonlyMap<string, T | Error>>,
) {
  let names: string[] = []
  let tips: ReturnType<typeof readTips> | null = null
  return {
    async repos() {
      tips = null
      return names = await watched()
    },
    async tip(repo: string): Promise<T> {
      tips ??= readTips(names)
      const tip = (await tips).get(repo)
      if (tip === undefined) throw new Error(`GitHub answered nothing for ${repo}`)
      if (tip instanceof Error) throw tip
      return tip
    },
  }
}

/**
 * The repositories of `owner` whose main the watch reads: live projects that merge on green and are
 * not stopped, and none while the own pause is in force.
 */
export async function watchedRepos(sql: postgres.Sql, owner: string, now = new Date()) {
  if (await readOwnPause(sql, now)) return []
  const rows = await sql<{ project: string }[]>`
    SELECT project FROM queue_projects
     WHERE NOT shadow AND merge_on_green AND NOT manual_only
       AND project NOT IN (SELECT project FROM project_stops)
     ORDER BY project`
  const deleted = await readDeletedGroupStops(sql)
  const { checkouts } = install()
  return rows
    .filter((row) => !deleted.has(row.project))
    .map((row) => checkouts.get(row.project)?.repo ?? `${owner}/${row.project}`)
}
