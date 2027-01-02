/// <reference lib="deno.ns" />
// The hook runs before install. Keep this module and its imports free of package dependencies.
import { gitAt } from "./git-at.ts"

export const FOLDER = "libs/server/db/migrations"
export const MAIN = "refs/remotes/origin/main"

// `.no_transaction.sql` is the runner's ending for a statement that cannot run in a transaction.
const WORDS = `[a-z0-9]+(_[a-z0-9]+)*(\\.no_transaction)?\\.sql$`
/** A plain UTC name: year, month, day, hours, minutes, seconds. */
const PLAIN_NAME = new RegExp(`^(\\d{4})_(\\d{2})_(\\d{2})_(\\d{2})(\\d{2})(\\d{2})_${WORDS}`)
/** A time-based name with the old `t_` prefix. */
const T_NAME = new RegExp(`^t_(\\d{4})_(\\d{2})_(\\d{2})_(\\d{2})(\\d{2})(\\d{2})_${WORDS}`)
/** The counter every migration before spy4x/ringmaster-next#312 is named by. */
const COUNTER_NAME = new RegExp(`^\\d{4}_\\d{2}_\\d{2}_\\d{4}_${WORDS}`)
/** How far ahead of the checking clock a name's time may be, for clocks that disagree. */
const CLOCK_SLACK_MS = 60 * 60 * 1000

/** Orders migrations by era (counter/other, `t_`, plain UTC), then lexically within each era. */
export function compareMigrationFiles(a: string, b: string): number {
  const era = (name: string) =>
    /^t_\d{4}_\d{2}_\d{2}_\d{6}_/.test(name) ? 1 : /^\d{4}_\d{2}_\d{2}_\d{6}_/.test(name) ? 2 : 0
  return era(a) - era(b) || (a < b ? -1 : a > b ? 1 : 0)
}

export const BAD_NAME =
  `is not named YYYY_MM_DD_HHMMSS_words_in_snake_case.sql, by the UTC time it ` +
  `was written, or .no_transaction.sql.`

/** The migrations of the base, read from `BaseRefs`. */
interface Base {
  tip: string
  onTip: readonly string[]
  atForkPoint: readonly string[]
  branch: boolean
  /** Local guards see the fetched tip. CI allows concurrent pull requests to land in either order. */
  orderByTip?: boolean
}

/**
 * What is wrong with the migration files `inTree`, given the `base` they are compared with, or
 * their name format alone without one. One sentence per problem; empty when they follow the rule.
 */
export function nameProblems(
  inTree: readonly string[],
  base?: Base,
  now: Date = new Date(),
): string[] {
  const problems: string[] = []
  for (const name of base?.atForkPoint ?? []) {
    if (!inTree.includes(name)) {
      problems.push(
        `${name} is on the base but has no file: a migration is never renamed or deleted.`,
      )
    }
  }
  const newest = base &&
    [...(base.orderByTip ? base.onTip : base.atForkPoint)].sort(compareMigrationFiles).at(-1)
  const newestTime = newest ? (PLAIN_NAME.exec(newest) ?? T_NAME.exec(newest)) : null
  // Each late name gets a second of its own, so several keep their order.
  let free = newestTime ? writtenAt(newestTime) : 0
  // A newest migration named in the future would leave no valid name until its time came, so a
  // new name may also carry a time up to the slack past it.
  const latest = Math.max(now.getTime(), free) + CLOCK_SLACK_MS
  for (const name of [...inTree].sort(compareMigrationFiles)) {
    const plain = PLAIN_NAME.exec(name)
    const time = plain ?? T_NAME.exec(name)
    if (!base || base.onTip.includes(name)) {
      if (!time && !COUNTER_NAME.test(name)) problems.push(`${name} ${BAD_NAME}`)
    } else if (!base.branch) {
      // A commit on the tip's line adds this file: older styles may still land, a future one not.
      if (!time && !COUNTER_NAME.test(name)) problems.push(`${name} ${BAD_NAME}`)
      else if (time && writtenAt(time) > latest) {
        problems.push(`${name} is named by a time still to come: ${renameTo(name)}.`)
      }
    } else if (COUNTER_NAME.test(name)) {
      problems.push(`${name} is named by the old counter: ${renameTo(name)}.`)
    } else if (T_NAME.test(name)) {
      problems.push(`${name} uses the old t_ prefix: ${renameTo(name)}.`)
    } else if (!plain) {
      problems.push(`${name} ${BAD_NAME}`)
    } else if (writtenAt(plain) > latest) {
      problems.push(`${name} is named by a time still to come: ${renameTo(name)}.`)
    } else if (newest && compareMigrationFiles(name, newest) < 0) {
      const rename = newestTime && (base.orderByTip || writtenAt(newestTime) >= now.getTime())
        ? renameAt(name, free += 1000)
        : renameTo(name)
      const where = base.orderByTip
        ? ` on ${base.tip}`
        : `, the newest migration where this branch forked from ${base.tip}`
      problems.push(`${name} sorts before ${newest}${where}: ${rename}.`)
    }
  }
  return problems
}

/** How to rename `name` to `time`, a free second after the newest migration, keeping its words. */
function renameAt(name: string, time: number): string {
  const stamp = new Date(time).toISOString().replace(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2}).*$/,
    `$1_$2_$3_$4$5$6`,
  )
  return `rename it to ${stamp}_${words(name)}, just after it`
}

/** The UTC time a `PLAIN_NAME` or `T_NAME` match carries, in milliseconds. */
function writtenAt([, year, month, day, hours, minutes, seconds]: RegExpExecArray): number {
  return Date.UTC(+year, +month - 1, +day, +hours, +minutes, +seconds)
}

/** How to rename `name` by the rule: the UTC time now, the same words. */
function renameTo(name: string): string {
  return `rename it to YYYY_MM_DD_HHMMSS_${words(name)}, the UTC time now`
}

/** `name` without its time or counter. */
function words(name: string): string {
  return name.replace(/^((t_)?\d{4}_\d{2}_\d{2}_\d{6}|\d{4}_\d{2}_\d{2}_\d{4})_/, ``)
}

/** `nameProblems` for the repository in `root`, its files on disk against its git history. */
export async function migrationProblems(root: string): Promise<string[]> {
  const git = gitAt(root)
  // The runner skips anything that is not a file, so a directory or a link never counts as a
  // migration. Git gives a file a mode that starts with 100, and the name follows a tab.
  const namesAt = async (commit: string) =>
    (await git(["ls-tree", "-z", `${commit}:${FOLDER}`])).split("\0")
      .filter((entry) => entry.startsWith("100")).map((entry) => entry.split("\t")[1])
  const entries = [...Deno.readDirSync(`${root}/${FOLDER}`)]
  const inTree = entries.filter((entry) => entry.isFile).map((entry) => entry.name)

  let onMain: string[], atBase: string[], base: string, head: string
  try {
    onMain = await namesAt(MAIN)
    base = (await git(["merge-base", MAIN, "HEAD"])).trim()
    atBase = await namesAt(base)
    head = (await git(["rev-parse", "HEAD"])).trim()
  } catch (cause) {
    throw new Error(
      `Cannot compare with origin/main, so run \`git fetch origin +refs/heads/main:${MAIN}\` (add --unshallow in a shallow clone): ${
        (cause as Error).message
      }`,
      { cause },
    )
  }
  const problems = nameProblems(inTree, {
    tip: MAIN,
    onTip: onMain,
    atForkPoint: atBase,
    branch: true,
    orderByTip: true,
  })
  if (base !== head) return problems

  // HEAD is on main, so the comparison above finds nothing new in its last commit.
  const [, parent] = (await git(["rev-list", "--parents", "-n1", "HEAD"])).trim().split(" ")
  if (parent === undefined) {
    if ((await git(["rev-parse", "--is-shallow-repository"])).trim() === "true") {
      throw new Error("This shallow clone lacks HEAD's parent: run `git fetch --unshallow origin`.")
    }
    return problems
  }
  const before = await namesAt(parent)
  return [
    ...new Set([
      ...problems,
      ...nameProblems(inTree, { tip: parent, onTip: before, atForkPoint: before, branch: false }),
    ]),
  ]
}

/** Prose lines a guide author can wrap, with their source locations. */
export function guideProblems(path: string, text: string): string[] {
  const tooLong: string[] = []
  const lines = text.split(`\n`)
  let fenced = false
  for (const [index, line] of lines.entries()) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
    else if (
      !fenced && line.length > 100 && !line.trimStart().startsWith(`|`) &&
      !line.startsWith(`> Also on the website:`) &&
      // A line with no space after its indentation and marker cannot be wrapped.
      /\s/.test(line.replace(/^\s*(?:>\s*)*(?:(?:[-*+]|\d+\.)\s+)?/, ``))
    ) tooLong.push(`${path}:${index + 1}: wrap prose at 100 columns.`)
  }
  return tooLong
}

/** Compare the working tree with the fork point, including guides git does not track yet. */
export async function earlyProblems(root: string): Promise<string[]> {
  const problems = await migrationProblems(root)
  const git = gitAt(root)
  const base = (await git([`merge-base`, MAIN, `HEAD`])).trim()
  const changed = await git([
    `diff`,
    `--name-only`,
    `--no-renames`,
    `--diff-filter=d`,
    `-z`,
    base,
    `--`,
    `docs`,
  ])
  const added = await git([`ls-files`, `--others`, `--exclude-standard`, `-z`, `--`, `docs`])
  for (const path of new Set((changed + added).split(`\0`))) {
    if (!path.endsWith(`.md`)) continue
    const file = `${root}/${path}`
    if ((await Deno.lstat(file)).isFile) {
      problems.push(...guideProblems(path, await Deno.readTextFile(file)))
    }
  }
  return problems
}

if (import.meta.main) {
  const problems = await earlyProblems(`.`)
  if (problems.length) {
    console.error(problems.join(`\n`))
    Deno.exit(1)
  }
}
