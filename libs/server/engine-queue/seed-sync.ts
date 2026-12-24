/**
 * Seed syncs (docs/engine-queue.md, "Seed syncs"): an app built on Seed, the template its
 * repository started as, records the last Seed commit it took in `.seed/commit`. At most once an
 * hour the dispatcher counts Seed's commits past it for each live repository of the owner, and at
 * {@link SYNC_AT} files one sync issue, so the catch-up stays small. The daily report shows the
 * same counts ({@link readSeedLags}). Every step is safe to repeat: the open issues are listed
 * before one is filed. Outcomes are log lines; nothing throws out of a pass.
 *
 * @module
 */
import type postgres from "postgres"
import { install } from "@server/engine-settings/install.ts"
import { ALL_OPEN_MAX, type GitHub, type Texted } from "./github.ts"
import { liveRepos } from "./live-red-main.ts"
import { readOwnPause } from "./own-settings.ts"

/** What starts every line the step logs. */
const SOURCE = `seed-sync`
/** The template the apps are built on. */
const SEED_REPO = `spy4x/seed`
/** The fewest commits behind Seed that get a sync issue, and the step at which its title follows. */
export const SYNC_AT = 50
/** The least time between two starts of the step. */
const EVERY_MS = 60 * 60 * 1000

/** The title the engine files and renames. */
const ENGINE_TITLE = /^Seed sync: (\d+) commits behind$/
/** The body line that marks a sync issue, however its title is rewritten. */
const MARKER = `<!-- seed-sync -->`
/** {@link MARKER} as a whole line: an issue that quotes it in a sentence is no sync issue. */
const MARKER_LINE = new RegExp(`^${MARKER}$`, `m`)
/** The titles people and leads give a sync issue. */
const SYNC_TITLE =
  /^(?:Seed sync:|(?:chore(?:\(seed\))?: )?(?:sync Seed (?:to|past)|take Seed through|take Seed's changes up to) )/i

/** How far one app is behind Seed. */
export interface SeedLag {
  repo: string
  /** Seed's commits past the app's `.seed/commit`, or `null` when they could not be read. */
  behind: number | null
}

/** A read lag with the recorded commit, or why there is none. */
type Lag = { commit: string; behind: number } | { behind: null; why: string }

/** The reads a lag needs. */
type LagReads = Pick<GitHub, `mainFile` | `commitsBehind`>

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * The lag of `repo`, or `null` when it is not built on Seed. A repository of another owner, such as
 * a client's, is `null` without a `gh` call. Never throws.
 */
async function readLag(github: LagReads, repo: string): Promise<Lag | null> {
  if (repo.split(`/`)[0].toLowerCase() !== install().owner.toLowerCase()) return null
  try {
    const file = await github.mainFile(repo, `.seed/commit`)
    if (file === null) return null
    const commit = file.trim()
    if (!/^[0-9a-f]{40}$/.test(commit)) {
      return { behind: null, why: `.seed/commit holds no commit sha` }
    }
    const behind = await github.commitsBehind(SEED_REPO, commit)
    if (behind === null) return { behind: null, why: `Seed has no commit ${commit.slice(0, 7)}` }
    return { commit, behind }
  } catch (error) {
    return { behind: null, why: messageOf(error) }
  }
}

/** The lag of each of `repos` that is the owner's and built on Seed, in their order. */
export async function readSeedLags(github: LagReads, repos: string[]): Promise<SeedLag[]> {
  const lags: SeedLag[] = []
  for (const repo of repos) {
    const lag = await readLag(github, repo)
    if (lag) lags.push({ repo, behind: lag.behind })
  }
  return lags
}

/** The body of the sync issue of `repo`, `behind` commits past `commit`. */
function syncBody(repo: string, commit: string, behind: number): string {
  return `<!-- agent -->
${MARKER}
## In short

${repo} is ${behind} commits behind Seed, the template it is built on. Fixes and features made in
Seed since its last sync are missing from this app.

## Why it matters

The further an app falls behind, the more conflicts its catch-up has and the more it costs.

## What I suggest

Follow "Take Seed's changes" in this repository's docs/products.md, up to Seed's newest commit when
the work starts. If you split the work into steps, start each step's title with \`Seed sync:\`.

## Done when

- [ ] \`.seed/commit\` on main names a Seed commit fewer than ${SYNC_AT} commits behind Seed's main.
- [ ] The checks are green.

<details><summary>Evidence</summary>

- Recorded Seed commit: ${commit}
- Commits behind when filed: ${behind}
- https://github.com/${SEED_REPO}/compare/${commit}...main

</details>
`
}

/** What the step needs from the machine. */
export interface SeedSyncDeps {
  github: LagReads & Pick<GitHub, `allOpenIssueTexts` | `createIssue` | `renameIssue`>
  /** Why the own pause holds the engine, or `null`. */
  paused(): Promise<string | null>
  /** The repositories of the live projects, `owner/repo`, any owner's. */
  repos(): Promise<string[]>
  /** Now, in epoch milliseconds. */
  now(): number
  log(line: string): void
  /** Once aborted, no further app is started. */
  signal: AbortSignal
}

/** The deps on this host's Postgres, through `github`. */
export function hostSeedSyncDeps(
  sql: postgres.Sql,
  github: SeedSyncDeps[`github`],
  log: (line: string) => void,
  signal: AbortSignal,
): SeedSyncDeps {
  return {
    github,
    paused: () => readOwnPause(sql),
    repos: () => liveRepos(sql),
    now: () => Date.now(),
    log,
    signal,
  }
}

/**
 * Files, renames or leaves the sync issue of `repo`. Among the owner's open issues, the newest in
 * the engine's title form follows the count past each higher multiple of {@link SYNC_AT}; any
 * other sync issue is left alone, and with none of the engine's the newest is named in the log. Its
 * body is never written: a lead may have narrowed it. A failure throws.
 */
async function settle(repo: string, deps: SeedSyncDeps): Promise<void> {
  const log = (line: string) => deps.log(`${SOURCE}: ${line}`)
  const lag = await readLag(deps.github, repo)
  if (!lag) return
  if (lag.behind === null) return log(`lag of ${repo} not read: ${lag.why}`)
  const { commit, behind } = lag
  if (behind < SYNC_AT) return
  const open = await deps.github.allOpenIssueTexts(repo)
  if (open.length >= ALL_OPEN_MAX) {
    return log(`${repo} has ${ALL_OPEN_MAX} open issues or more; no sync issue filed`)
  }
  const owner = install().owner.toLowerCase()
  const syncs = open.filter((issue: Texted) =>
    issue.author?.toLowerCase() === owner &&
    (MARKER_LINE.test(issue.body) || SYNC_TITLE.test(issue.title))
  )
  const title = `Seed sync: ${behind} commits behind`
  if (syncs.length === 0) {
    const labels = [`enhancement`, `p1-tooling`]
    const ref = await deps.github.createIssue(repo, title, syncBody(repo, commit, behind), labels)
    return log(`filed ${ref}: ${repo} is ${behind} commits behind Seed`)
  }
  const own = syncs.filter((issue) => ENGINE_TITLE.test(issue.title))
    .sort((a, b) => b.number - a.number)[0]
  if (!own) {
    const newest = Math.max(...syncs.map((issue) => issue.number))
    return log(`${repo}#${newest} is taken as its Seed sync; none filed`)
  }
  const titled = Number(ENGINE_TITLE.exec(own.title)![1])
  if (Math.floor(behind / SYNC_AT) <= Math.floor(titled / SYNC_AT)) return
  await deps.github.renameIssue(`${repo}#${own.number}`, title)
  log(`renamed ${repo}#${own.number}: ${repo} is ${behind} commits behind Seed`)
}

/**
 * The step a pass awaits: every live repository, one after another, at most once an hour. The hour
 * is kept in memory, so a restart checks again. While the own pause is set nothing is read and the
 * hour is not used up. One repository's failure is a log line and never stops the next. Never
 * throws.
 */
export function hourlySeedSyncs(deps: SeedSyncDeps): () => Promise<void> {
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
      return deps.log(`${SOURCE}: live projects not read: ${messageOf(error)}`)
    }
    last = now
    for (const repo of repos) {
      if (deps.signal.aborted) return
      await settle(repo, deps).catch((error) =>
        deps.log(`${SOURCE}: ${repo} failed: ${messageOf(error)}`)
      )
    }
  }
}
