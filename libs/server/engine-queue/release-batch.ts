/**
 * What a recipe's `batch` reads before it releases merged changes together
 * (docs/queue-releases.md, "Releases in batches"): the commits since the last release tag, the
 * merges that brought each onto main, the version level they ask for, and whether a bump may start
 * now.
 *
 * Commit messages are untrusted text: they are only parsed, never passed to a command. The
 * recipe's ignore paths reach `git` as argv elements after `--`, each a literal exclude.
 *
 * @module
 */
import { checkoutOf } from "@server/engine-settings/install.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { isTitled, type TitledPull } from "./github.ts"
import type { Recipe } from "./recipe.ts"
import { baseTagOf, type Level, rank } from "./release-level.ts"
import { type ScratchRun, STEP_MS, stepsOf } from "./scratch-tree.ts"

/** The title of any release's bump PR, with or without `[WIP] `. */
export const RELEASE_TITLE = /^(?:\[WIP\] )?chore: release \d{1,9}\.\d{1,9}\.\d{1,9}$/

/** A release commit on main: a bump's subject, with the PR number a squash merge adds. */
const RELEASE_COMMIT = /^chore: release \d{1,9}\.\d{1,9}\.\d{1,9}(?: \(#\d+\))?$/

/** The version level the commit `message` asks for, or `null` when it asks for no release. */
export function commitLevel(message: string): Level | null {
  const head = /^([\w-]+)(?:\([^()\n]*\))?(!)?: /.exec(message.split(`\n`, 1)[0])
  if (head?.[2] || /^BREAKING[ -]CHANGE:/m.test(message)) return `major`
  if (head?.[1] === `feat`) return `minor`
  return head?.[1] === `fix` || head?.[1] === `perf` ? `patch` : null
}

/** A commit that asks for a release. */
export interface BatchCommit {
  sha: string
  /** The number its first line ends with, as ` (#n)`. */
  pr: number | null
  level: Level
}

/** The commits of `git log -z --format=%H%n%B`, in its order. */
function logged(out: string): { sha: string; message: string }[] {
  return out.split(`\0`).filter(Boolean).map((entry) => {
    const end = entry.indexOf(`\n`)
    return { sha: entry.slice(0, end), message: entry.slice(end + 1) }
  })
}

/** The releasable commits of `git log -z --format=%H%n%B`, in its order. */
export function parseCommits(out: string): BatchCommit[] {
  return logged(out).flatMap(({ sha, message }) => {
    const level = commitLevel(message)
    const pr = /\(#([1-9]\d{0,8})\)$/.exec(message.split(`\n`, 1)[0].trimEnd())
    return level ? [{ sha, pr: pr ? Number(pr[1]) : null, level }] : []
  })
}

/** A commit since the last release tag and its parents, the first parent first. */
export interface HistoryCommit {
  sha: string
  parents: string[]
}

/** The commits of `git log --format=%H %P`, in its order; throws on any other line. */
export function parseHistory(out: string): HistoryCommit[] {
  return out.split(`\n`).filter(Boolean).map((line) => {
    const ids = line.trimEnd()
    if (!/^[0-9a-f]{40}(?: [0-9a-f]{40})*$/.test(ids)) {
      throw new Error(`git log printed a line that is no commit ids`)
    }
    const [sha, ...parents] = ids.split(` `)
    return { sha, parents }
  })
}

/**
 * Answers, for a commit of `history` (the tip first, every child before its parents), the merges
 * that brought it towards the tip's first-parent line, innermost first; none for a commit on that
 * line. A merge brought the commit when the merge holds it and its first parent does not. Off that
 * line, a merge that only holds it through that line did not bring it.
 */
export function broughtBy(history: readonly HistoryCommit[]): (sha: string) => string[] {
  const byId = new Map(history.map((commit) => [commit.sha, commit]))
  const line = new Set<string>()
  for (let at = history.at(0); at; at = byId.get(at.parents[0])) line.add(at.sha)
  const oldestFirst = history.toReversed()
  return (sha) => {
    if (line.has(sha)) return []
    const holds = new Set([sha])
    const merges: string[] = []
    for (const { sha: id, parents } of oldestFirst) {
      const from = line.has(id)
        ? parents.some((parent) => holds.has(parent))
        : parents.some((parent) => holds.has(parent) && !line.has(parent))
      if (!from) continue
      if (parents.length > 1 && !holds.has(parents[0])) merges.push(id)
      holds.add(id)
    }
    return merges
  }
}

/** What one read of the commits since the last release tag answers. */
export interface BatchRead {
  /** The commit time of the last release tag. */
  taggedAt: Date
  /** The highest level among {@link BatchRead.commits}, or `null` with none. */
  level: Level | null
  /** The releasable commits outside the ignored paths, newest first. */
  commits: BatchCommit[]
  /** Every commit since the tag, the tip first; empty when {@link BatchRead.commits} is. */
  history: HistoryCommit[]
  /** Whether a release commit that no tag names is among all the commits since the tag. */
  untagged: boolean
}

/**
 * The commits of `repo` from the last release tag (the highest version, below `below` when given)
 * to `end`, `main` or a commit on it; `null` when origin has no such tag. Fetches both into refs of
 * its own in the main checkout and deletes them on every path. Throws when a step fails, so a
 * caller never takes a partial log for a low level.
 */
export async function readBatch(
  run: ScratchRun,
  { repo, recipe }: { repo: string; recipe: Recipe },
  end: string,
  below?: string,
): Promise<BatchRead | null> {
  if (end !== `main` && !/^[0-9a-f]{40}$/.test(end)) throw new Error(`${end} is no commit id`)
  const steps = stepsOf(run)
  const git = (...args: string[]) => [`git`, `-C`, checkoutOf(repo), ...args]
  const listed = await steps.step(`reading the release tags`, git(`ls-remote`, `--tags`, `origin`))
  const base = baseTagOf(listed, recipe.tag, below)
  if (!base) return null
  const id = uuidV7()
  const [main, tag] = [`main`, `tag`].map((side) => `refs/ringmaster-next/release/${id}-${side}`)
  try {
    await steps.step(
      `fetching the unreleased commits`,
      git(
        `fetch`,
        `--refmap=`,
        `origin`,
        `+refs/heads/main:${main}`,
        `+refs/tags/${base}:${tag}`,
      ),
    )
    const log = (name: string, ...args: string[]) =>
      steps.step(name, git(`log`, `--no-show-signature`, ...args))
    const range = `${tag}..${end === `main` ? main : end}`
    const time = (await log(`reading the tag's time`, `-1`, `--format=%ct`, tag, `--`)).trim()
    if (!/^\d+$/.test(time)) throw new Error(`git log printed no time for ${base}`)
    const format = [`-z`, `--format=%H%n%B`, range, `--`]
    const commits = parseCommits(
      await log(
        `reading the unreleased commits`,
        ...format,
        `:/`,
        ...(recipe.batch?.ignore ?? []).map((path) => `:(exclude,literal)${path}`),
      ),
    )
    // With no ignore path: a bump may touch only ignored files.
    const untagged = logged(await log(`reading the release commits`, ...format))
      .some(({ message }) => RELEASE_COMMIT.test(message.split(`\n`, 1)[0].trimEnd()))
    const history = commits.length === 0 ? [] : parseHistory(
      await log(`reading the history`, `--topo-order`, `--format=%H %P`, range, `--`),
    )
    const level = commits.reduce<Level | null>(
      (high, commit) => high && rank(high) >= rank(commit.level) ? high : commit.level,
      null,
    )
    return { taggedAt: new Date(Number(time) * 1000), level, commits, history, untagged }
  } finally {
    for (const ref of [main, tag]) {
      await run(git(`update-ref`, `-d`, ref), { signal: AbortSignal.timeout(STEP_MS) })
        .catch(() => null)
    }
  }
}

/**
 * Whether a batch may start the bump of `version` now: why it waits, or whether an open release PR
 * of that version is to be followed, which does not wait for the time. `open` are the owner's open
 * release PRs ({@link RELEASE_TITLE}); `version` may be empty when there are none.
 */
export function batchGate(
  open: readonly TitledPull[],
  read: BatchRead,
  everyHours: number,
  version: string,
  now: Date,
): { wait: string } | { follow: boolean } {
  const other = open.find((pull) => !isTitled(pull.title, `chore: release ${version}`))
  if (other) return { wait: `#${other.number} already releases another version` }
  if (read.untagged) return { wait: `main holds a release commit with no tag` }
  if (open.length > 0) return { follow: true }
  const opens = new Date(read.taggedAt.getTime() + everyHours * 3_600_000)
  return now < opens ? { wait: `its batch opens at ${opens.toISOString()}` } : { follow: false }
}
