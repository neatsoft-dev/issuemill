/**
 * Return to published libraries (docs/queue-main.md, "Linked libraries"): an app whose `linked.txt`
 * on main names an unreleased library commit cannot be deployed. At most once an hour the
 * dispatcher looks at each live app of the owner's. Once the newest published release of every
 * linked library contains its linked commit, it files one issue and opens one pull request that
 * closes it, made with the app's own `deno task unlink`. It writes to GitHub only through
 * `createIssue`, a push of that branch, never forced, and `createPull`. It runs beside the passes,
 * since an install takes minutes. Outcomes are log lines; nothing throws out of it.
 *
 * @module
 */
import { join } from "@std/path"
import type postgres from "postgres"
import { checkoutOf, install } from "@server/engine-settings/install.ts"
import { coveredReason } from "./covered.ts"
import { refuseEscapes } from "./escapes.ts"
import { ALL_OPEN_MAX, type GitHub } from "./github.ts"
import { eachRepo, hostHourlyDeps, hourly, type HourlyDeps } from "./hourly.ts"
import { issueHeader, originLabel } from "./issue-origin.ts"
import { parseRecipe, RECIPE_PATH } from "./recipe.ts"
import { bumpBranch } from "./refs.ts"
import { type BumpPorts, jsrLatest } from "./release-bump.ts"
import {
  boundedStep,
  BUN_LOCK,
  inScratchTree,
  INSTALL_MS,
  installBunFrozen,
  LOCK,
  type PrPushPorts,
  pushPrHead,
  stepsOf,
} from "./scratch-tree.ts"
import { jsrPublished } from "./wakes.ts"

/** What starts every line the step logs. */
const SOURCE = `library-unlink`
/** The file that names an app's linked library commits. */
const LINKED = `linked.txt`
/** The title of the issue the engine files. */
const TITLE = `Return to published library versions`
/** What starts the body line that marks the issue; the linked commits follow. */
const MARKER = `<!-- library-unlink `
/** The trailer of the engine's own commits, whose value is the links they remove. */
const TRAILER = `Library-Unlink`

/** What the step needs from the machine; `signal` is the dispatcher's stop. */
export interface LibraryUnlinkDeps extends HourlyDeps {
  scratch: PrPushPorts
  github: Pick<
    GitHub,
    | `mainFile`
    | `tagContains`
    | `allOpenIssueTexts`
    | `closedIssueTexts`
    | `createIssue`
    | `claimActivity`
    | `pullsOnBranch`
    | `createPull`
  >
  fetch: BumpPorts[`fetch`]
}

/** The deps on this host's Postgres and network, through `github` and `scratch`. */
export function hostLibraryUnlinkDeps(
  sql: postgres.Sql,
  github: LibraryUnlinkDeps[`github`],
  scratch: PrPushPorts,
  log: (line: string) => void,
  signal: AbortSignal,
): LibraryUnlinkDeps {
  return { github, scratch, fetch, ...hostHourlyDeps(sql, log, signal) }
}

/** One linked library: its repository's name and the commit. */
interface Link {
  library: string
  commit: string
}

/** The links `text` names, or `null` when a line is no library name and full commit. */
function parseLinks(text: string): Link[] | null {
  const links = text.trim().split(/\r?\n/).map((line) => {
    const [, library, commit] = /^([A-Za-z0-9][\w.-]{0,99})\s+([0-9a-f]{40})\s*$/.exec(line) ?? []
    return { library, commit }
  })
  const names = new Set(links.map(({ library }) => library))
  return names.size === links.length && !names.has(undefined!) ? links : null
}

/**
 * The newest published version of `repo` when its release contains `commit` and every package of
 * the recipe is on JSR at it, or why the app has to wait.
 */
async function releasedWith(
  repo: string,
  commit: string,
  { github, fetch }: LibraryUnlinkDeps,
): Promise<{ version: string } | { wait: string }> {
  const recipe = parseRecipe(await github.mainFile(repo, RECIPE_PATH), repo)
  if (typeof recipe === `string`) return { wait: recipe }
  const version = await jsrLatest(fetch, recipe.jsr[0])
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
    return { wait: `no version of ${repo} read from JSR` }
  }
  const tag = recipe.tag.replaceAll(`{version}`, version)
  if (await github.tagContains(repo, tag, commit) !== true) {
    return { wait: `${tag} of ${repo} does not contain ${commit.slice(0, 7)}` }
  }
  // A release publishes its packages one by one, and unlink moves them all at once.
  for (const name of recipe.jsr) {
    if (await jsrPublished({ fetch: fetch as typeof globalThis.fetch }, `jsr:${name}@${version}`)) {
      continue
    }
    return { wait: `${name}@${version} is not on JSR` }
  }
  return { version }
}

/** The issue's body; `key` names the linked commits. */
const issueBody = (app: string, key: string, versions: string) =>
  `${issueHeader(`upgrade`)}
${MARKER}${key} -->
## In short

The main branch of ${app} uses an unreleased library commit. The published versions now contain it,
so the app can return to them.

## Why it matters

The app cannot be deployed or released while \`${LINKED}\` is on its main branch.

## What I suggest

The engine opens a pull request that closes this issue: it removes the link and sets the published
versions. Take it, run the full check, follow any Upgrade notes of the libraries and merge it. Keep
features out of it.

## Done when

- [ ] \`${LINKED}\` is gone from the main branch.
- [ ] The checks are green.

<details><summary>Evidence</summary>

- Linked commits when filed: ${key}
- Published versions when filed: ${versions}

</details>
`

/** The pull request's body. */
const pullBody = (number: number, command = `deno task unlink`) =>
  `<!-- agent -->
Closes #${number}

## In short

This removes \`${LINKED}\` and sets the published library versions, with \`${command}\`. The
engine made this change: no check has run and no Upgrade note is followed yet.

## Why it matters

The app cannot be deployed or released until this merges.

## What I suggest

Run the full check and keep features out. A conflict in \`${LINKED}\` means the main branch was linked
to another commit since. Never settle it by deleting the file: the engine updates this pull request
once a release contains that commit, unless someone else has pushed to this branch.
`

/**
 * The number of `app`'s open issue for the return, filed when there is none; `null` when none may
 * be filed, which is then logged.
 */
async function openIssue(
  app: string,
  key: string,
  versions: string,
  { github }: LibraryUnlinkDeps,
  log: (line: string) => void,
): Promise<number | null> {
  const owner = install().owner
  const marked = (issues: Awaited<ReturnType<GitHub[`allOpenIssueTexts`]>>, line: RegExp) =>
    issues.filter((issue) =>
      issue.author?.toLowerCase() === owner.toLowerCase() && line.test(issue.body)
    ).sort((a, b) => b.number - a.number)[0]
  const open = await github.allOpenIssueTexts(app)
  const own = marked(open, new RegExp(`^${MARKER}`, `m`))
  if (own) return own.number
  if (open.length >= ALL_OPEN_MAX) {
    log(`${ALL_OPEN_MAX} open issues or more; none filed`)
    return null
  }
  // Closed with the same commits still linked: declined, or the return was reverted on purpose.
  const closed = await github.closedIssueTexts(app, TITLE, owner)
  const settled = marked(closed, new RegExp(`^${RegExp.escape(`${MARKER}${key} -->`)}$`, `m`))
  if (settled) {
    log(`#${settled.number} was closed for the same commits; no new issue`)
    return null
  }
  const labels = [`enhancement`, `p1-tooling`, originLabel(`upgrade`)]
  const ref = await github.createIssue(app, TITLE, issueBody(app, key, versions), labels)
  log(`filed ${ref}`)
  return Number(ref.split(`#`)[1])
}

/** Makes or updates the return of one app; a failed step throws. */
async function returnApp(app: string, deps: LibraryUnlinkDeps): Promise<void> {
  const { github, scratch, signal } = deps
  const [owner] = app.split(`/`)
  if (owner.toLowerCase() !== install().owner.toLowerCase()) return
  const text = await github.mainFile(app, LINKED)
  if (text === null) return
  const log = (line: string) => deps.log(`${SOURCE}: ${app}: ${line}`)
  const links = parseLinks(text)
  if (!links) return log(`${LINKED} names no library and full commit on each line`)
  const versions: string[] = []
  for (const { library, commit } of links) {
    const released = await releasedWith(`${owner}/${library}`, commit, deps)
    if (`wait` in released) return log(`stays linked: ${released.wait}`)
    versions.push(`${library}=${released.version}`)
  }
  const key = links.map(({ library, commit }) => `${library}@${commit}`).sort().join(` `)
  signal.throwIfAborted()
  const number = await openIssue(app, key, versions.join(`, `), deps, log)
  if (number === null) return
  const branch = bumpBranch(number)
  const pulls = await github.pullsOnBranch(app, branch)
  const open = pulls.some((pull) => pull.state === `open`)
  if (!open && pulls.length > 0) return log(`the pull request of #${number} is closed or merged`)

  /** Why the issue is someone else's now, or `null`. */
  const taken = async () => {
    const issue = (await github.allOpenIssueTexts(app)).find((one) => one.number === number)
    if (!issue || issue.labels?.includes(`in-progress`)) {
      return `#${number} is closed or in progress`
    }
    const ref = `${app}#${number}`
    const activity = await github.claimActivity(ref)
    const now = new Date(deps.now())
    // Dated now: no open pull request is too old to stop a second one.
    const closing = activity.closing.map((pr) => ({ ...pr, updatedAt: now.toISOString() }))
    return coveredReason({ ...activity, closing }, [], now, ref)
  }
  const held = await taken()
  if (held) return log(`${held}; nothing pushed`)

  // A stop ends the step that runs and starts no other; the scratch worktree is still removed.
  const steps = stepsOf(async (argv, options) => {
    signal.throwIfAborted()
    return await scratch.run(argv, {
      ...options,
      signal: AbortSignal.any([options.signal, signal]),
    })
  })
  const remote = [`git`, `-C`, checkoutOf(app), `ls-remote`, `origin`, `refs/heads/${branch}`]
  const exists = (await steps.step(`reading the branch`, remote)).trim() !== ``
  const ref = `refs/ringmaster-next/unlink/${number}`
  const base = `refs/ringmaster-next/unlink-base/${number}`
  const spec = {
    repo: app,
    fetch: [`+refs/heads/main:${base}`, ...(exists ? [`+refs/heads/${branch}:${ref}`] : [])],
    refs: exists ? [base, ref] : [base],
    // Always main: a branch made for older links is made again, and its code never runs here.
    at: base,
    fetchStep: `fetching the branch`,
  }
  await inScratchTree(scratch, steps, spec, async (tree) => {
    const { dir, git } = tree
    const linked = () => scratch.files.readText(join(dir, LINKED))
    if (await linked() !== text) return log(`${LINKED} changed meanwhile; the next pass reads it`)
    /** The links each commit of the branch removes, newest first; empty for a person's commit. */
    const removed = !exists ? [] : (await steps.step(
      `reading the branch's commits`,
      git(
        `log`,
        `--topo-order`,
        `--format=%(trailers:key=${TRAILER},valueonly)%x00`,
        `${base}..${ref}`,
      ),
    )).split(`\0`).slice(0, -1).map((value) => value.trim())
    const hasBun = (await scratch.files.readText(join(dir, BUN_LOCK))) !== null
    const hasDeno = !hasBun || (await scratch.files.readText(join(dir, LOCK))) !== null
    const unlinkCommand = hasBun && !hasDeno ? `bun run unlink` : `deno task unlink`
    if (removed.find(Boolean) !== key) {
      if (removed.includes(``)) {
        return log(`linked again, but ${branch} has commits that are not the engine's; left alone`)
      }
      const written = [
        ...(hasDeno ? [LOCK] : []),
        ...(hasBun ? [BUN_LOCK] : []),
        LINKED,
        `node_modules`,
        `vendor`,
      ]
      await refuseEscapes(scratch, steps, tree, base, `HEAD`, written)
      // Deno cannot even list the tasks of a linked app before its libraries are fetched.
      const fetchLinked = [`sh`, `infra/scripts/linked.sh`, `fetch`]
      await boundedStep(steps, `fetching the linked libraries`, fetchLinked, INSTALL_MS, dir)
      if (hasBun) await installBunFrozen(steps, dir)
      const unlink = hasBun && !hasDeno
        ? [`bun`, `run`, `unlink`, ...versions]
        : [`deno`, `task`, `unlink`, ...versions]
      await boundedStep(steps, `unlinking`, unlink, INSTALL_MS, dir)
      if (await linked() !== null) return log(`${unlinkCommand} left ${LINKED}; nothing pushed`)
      if (hasDeno) {
        const frozen = [`deno`, `install`, `--frozen`]
        await boundedStep(steps, `checking the lock`, frozen, INSTALL_MS, dir)
      }
      if (hasBun) {
        const frozen = [
          `bun`,
          `install`,
          `--lockfile-only`,
          `--ignore-scripts`,
          `--frozen-lockfile`,
        ]
        await boundedStep(steps, `checking the bun lock`, frozen, INSTALL_MS, dir)
      }
      await steps.step(`staging the change`, git(`add`, `-u`))
      const files = (await steps.step(`writing the files`, git(`write-tree`))).trim()
      const message = `chore(deps): return to published libraries\n\n${TRAILER}: ${key}`
      // With the old branch as a parent the push needs no force; the files are main's, unlinked.
      const parents = [...(exists ? [`-p`, ref] : []), `-p`, base]
      const commit = (await steps.step(
        `committing the change`,
        git(`commit-tree`, files, ...parents, `-m`, message),
      )).trim()
      await steps.step(`taking the commit`, git(`reset`, `--soft`, commit))
      // Read again: the installs take minutes, and a lead may have taken the issue meanwhile.
      const held = await taken()
      if (held) return log(`${held}; nothing pushed`)
      await pushPrHead(scratch, steps, tree, app, branch, `pushing the change`)
      log(`pushed ${commit} to ${branch}`)
    }
    if (open) return
    signal.throwIfAborted()
    const title = `[WIP] chore(deps): return to published libraries`
    log(
      `opened ${await github.createPull(
        app,
        `main`,
        branch,
        title,
        pullBody(number, unlinkCommand),
      )}`,
    )
  })
}

/**
 * The hourly step (`hourly.ts`), beside the passes: `start` returns at once and does nothing while
 * the last one still runs; `idle` resolves when none runs. Apps go one after another, and one
 * failure is a log line that never stops the next.
 */
export function hourlyLibraryUnlinks(
  deps: LibraryUnlinkDeps,
): { start(): void; idle(): Promise<void> } {
  const step = hourly(
    SOURCE,
    deps,
    (repos) => eachRepo(SOURCE, deps, repos, (app) => returnApp(app, deps)),
  )
  let running: Promise<void> | null = null
  return {
    start() {
      running ??= step().finally(() => running = null)
    },
    idle: () => running ?? Promise.resolve(),
  }
}
