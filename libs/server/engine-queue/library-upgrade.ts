/**
 * Library upgrades (docs/queue-main.md, "Library upgrades"): a library of the owner's is a
 * repository with a release recipe. At most once an hour the dispatcher compares each live app's
 * pins with every library's newest version on JSR, and files one upgrade issue when the app is a
 * major behind, misses a release with an Upgrade note, or is listed in the recipe's `apps` and
 * behind on any release, so no feature has to upgrade halfway through. For listed apps it also
 * opens or updates one `[WIP]` bump pull request on `chore/library-bump-<n>`. It runs beside the
 * passes, since an install takes minutes. Every step is safe to repeat: the open and closed issues
 * are listed before one is filed. Outcomes are log lines; nothing throws out of a pass.
 *
 * @module
 */
import type postgres from "postgres"
import { issueHeader, originLabel } from "./issue-origin.ts"
import { checkoutOf, install } from "@server/engine-settings/install.ts"
import { coveredReason } from "./covered.ts"
import { MANIFESTS, parseManifest } from "./escapes.ts"
import { ALL_OPEN_MAX, type GitHub } from "./github.ts"
import { eachRepo, hostHourlyDeps, hourly, type HourlyDeps, messageOf } from "./hourly.ts"
import { bumpPinsInTree } from "./pin-bump.ts"
import { parseRecipe, RECIPE_PATH } from "./recipe.ts"
import { bumpBranch } from "./refs.ts"
import { type BumpPorts, jsrLatest } from "./release-bump.ts"
import { inScratchTree, type PrPushPorts, pushPrHead, stepsOf } from "./scratch-tree.ts"
import { jsrPublished } from "./wakes.ts"

/** What starts every line the step logs. */
const SOURCE = `library-upgrade`
const VERSION = /^\d+\.\d+\.\d+$/

/** What one pass reads of a library. */
interface Library {
  repo: string
  /** The repository's name, as the issue's title says it. */
  name: string
  packages: string[]
  /** Apps listed in the recipe for routine bump PRs. */
  apps: string[]
  /** Its newest version on JSR. */
  newest: string
  /** The released versions whose changelog section has an Upgrade note. */
  noted: string[]
  changelog: boolean
}

/** What the step needs from the machine; `signal` is the dispatcher's stop. */
export interface LibraryUpgradeDeps extends HourlyDeps {
  scratch: PrPushPorts
  github: Pick<
    GitHub,
    | `mainFile`
    | `allOpenIssueTexts`
    | `closedIssueTexts`
    | `issueClosure`
    | `createIssue`
    | `renameIssue`
    | `claimActivity`
    | `pullsOnBranch`
    | `createPull`
  >
  fetch: BumpPorts[`fetch`]
}

/** The deps on this host's Postgres and network, through `github` and `scratch`. */
export function hostLibraryUpgradeDeps(
  sql: postgres.Sql,
  github: LibraryUpgradeDeps[`github`],
  scratch: PrPushPorts,
  log: (line: string) => void,
  signal: AbortSignal,
): LibraryUpgradeDeps {
  return { github, scratch, fetch, ...hostHourlyDeps(sql, log, signal) }
}

/** Orders two `x.y.z` versions. */
const compare = (a: string, b: string) => a.localeCompare(b, `en`, { numeric: true })
const majorOf = (version: string) => Number(version.split(`.`)[0])

/** The versions of `changelog` whose `## x.y.z` section has a `### Upgrade` heading. */
const upgradeNotes = (changelog: string): string[] =>
  changelog.split(/^## /m).flatMap((section) => {
    const version = /^(\d+\.\d+\.\d+)(?=\s|$)/.exec(section)?.[1]
    return version && /^### Upgrade\s*$/m.test(section) ? [version] : []
  })

/** The library `repo` is, or `null` when it is none or cannot be used, which is then logged. */
async function readLibrary(repo: string, deps: LibraryUpgradeDeps): Promise<Library | null> {
  const text = await deps.github.mainFile(repo, RECIPE_PATH)
  if (text === null) return null
  const recipe = parseRecipe(text, repo)
  if (typeof recipe === `string`) {
    deps.log(`${SOURCE}: ${recipe}`)
    return null
  }
  const newest = await jsrLatest(deps.fetch, recipe.jsr[0])
  if (newest === null || !VERSION.test(newest)) {
    deps.log(`${SOURCE}: no version of ${repo} read from JSR`)
    return null
  }
  // A release publishes its packages one by one; wait until every package is on JSR at `newest`.
  for (const name of recipe.jsr) {
    if (
      await jsrPublished(
        { fetch: deps.fetch as typeof globalThis.fetch },
        `jsr:${name}@${newest}`,
      )
    ) {
      continue
    }
    deps.log(`${SOURCE}: ${name}@${newest} is not on JSR`)
    return null
  }
  const changelog = await deps.github.mainFile(repo, `CHANGELOG.md`)
  return {
    repo,
    name: repo.split(`/`)[1],
    packages: recipe.jsr,
    apps: recipe.apps ?? [],
    newest,
    noted: upgradeNotes(changelog ?? ``),
    changelog: changelog !== null,
  }
}

/**
 * The root `imports` of `app`'s manifests, or `null` when one does not parse, which is then logged.
 */
async function readImports(
  app: string,
  deps: LibraryUpgradeDeps,
): Promise<[string, unknown][] | null> {
  const imports: [string, unknown][] = []
  for (const file of MANIFESTS) {
    const text = await deps.github.mainFile(app, file)
    if (text === null) continue
    const manifest = parseManifest(text)
    if (!manifest) {
      deps.log(`${SOURCE}: ${file} of ${app} does not parse`)
      return null
    }
    imports.push(...Object.entries(manifest.imports ?? {}))
  }
  return imports
}

/**
 * The lowest exact version `imports` pins one of `packages` at, under the package's own name. A
 * key of another name is a deliberate second copy.
 */
const lowestPin = (imports: [string, unknown][], packages: string[]): string | undefined =>
  imports.flatMap(([key, value]) => {
    if (!packages.includes(key) || typeof value !== `string`) return []
    const pin = /^jsr:(.+)@(\d+\.\d+\.\d+)(?:\/.*)?$/.exec(value)
    return pin?.[1] === key ? [pin[2]] : []
  }).sort(compare)[0]

/** The body of the upgrade issue of `app`, pinning `library` at `pin`. */
function upgradeBody(app: string, library: Library, pin: string, routine: boolean): string {
  const { repo, name, newest } = library
  const noted = library.noted.filter((v) => compare(v, pin) > 0 && compare(v, newest) <= 0)
  const link = library.changelog ? `blob/HEAD/CHANGELOG.md` : `releases`
  const reason = routine
    ? `This repository is listed for routine ${name} bump pull requests.`
    : `That version is a new major, or has Upgrade notes an app must act on.`
  return `${issueHeader(`upgrade`)}
<!-- library-upgrade ${repo} -->
## In short

${app} pins an older ${name} than the version in the title. ${reason}

## Why it matters

A feature that needs the newer library would have to upgrade it halfway through its work. As an
issue of its own, the upgrade is done once and first.

## What I suggest

Move every pin of ${name}'s packages together, to the version in the title or a newer one: root and
nested manifests, lint plugin strings and \`deno.lock\`. Run the full check on the bare version bump
first, then follow the Upgrade notes. Keep features out of this PR.

## Done when

- [ ] Every root pin of ${name} is at or past the version in the title.
- [ ] The checks are green.

<details><summary>Evidence</summary>

- Lowest pin when filed: ${pin}
- Newest version when filed: ${newest}
- Versions with Upgrade notes past the pin: ${noted.join(`, `) || `none`}
- https://github.com/${repo}/${link}

</details>
`
}

/** The body of a library bump pull request closing `number`. */
const pullBody = (number: number, library: Library) =>
  `<!-- agent -->
Closes #${number}

## In short

This bumps ${library.name} to ${library.newest}. The engine updated exact pins and \`deno.lock\`: no
check has run and no Upgrade note is followed yet.

## Why it matters

Keeping ${library.name} current avoids upgrading it halfway through a feature.

## What I suggest

Run the full check, follow any Upgrade notes in https://github.com/${library.repo}, and keep features
out of this PR.
`

/**
 * Files, renames or leaves the upgrade issue of `app` for `library`, and opens or updates its bump
 * pull request when `app` is listed in the library's recipe. The engine's own open issue follows a
 * higher target (except routine releases while `in-progress`). A newer release can supersede a
 * completion or decline, never a duplicate.
 */
async function settle(
  app: string,
  library: Library,
  pin: string,
  deps: LibraryUpgradeDeps,
  logged: Set<string>,
): Promise<void> {
  const log = (line: string) => deps.log(`${SOURCE}: ${line}`)
  const { name, newest } = library
  const listed = library.apps.some((one) => one.toLowerCase() === app.toLowerCase())
  const urgentTargets = library.noted.filter((v) => compare(v, pin) > 0 && compare(v, newest) <= 0)
  if (majorOf(newest) > majorOf(pin)) urgentTargets.push(`${majorOf(newest)}.0.0`)
  const urgentTarget = urgentTargets.sort(compare).at(-1)
  const target = listed && compare(newest, pin) > 0 ? newest : urgentTarget
  if (!target) return
  const routine = !urgentTarget
  const open = await deps.github.allOpenIssueTexts(app)
  if (open.length >= ALL_OPEN_MAX) {
    return log(`${app} has ${ALL_OPEN_MAX} open issues or more; no upgrade issue filed`)
  }
  const owner = install().owner
  const escaped = name.replaceAll(`.`, `\\.`)
  const engineTitle = new RegExp(`^Library upgrade: ${escaped} (\\d+\\.\\d+\\.\\d+)$`)
  const anyTitle = new RegExp(
    `^(?:Library upgrade:|(?:build|chore)\\(deps\\)!?: (?:take|bump)) ${escaped}(?![\\w.-])`,
    `i`,
  )
  const marker = `<!-- library-upgrade ${library.repo} -->`
  const upgrades = open.filter((issue) =>
    issue.author?.toLowerCase() === owner.toLowerCase() &&
    (issue.body.split(/\r?\n/).includes(marker) || anyTitle.test(issue.title))
  )
  const title = `Library upgrade: ${name} ${target}`
  let issueNumber: number
  if (upgrades.length === 0) {
    const closed = await deps.github.closedIssueTexts(app, `Library upgrade: ${name}`, owner)
    for (const issue of closed) {
      const titled = engineTitle.exec(issue.title)?.[1]
      if (!titled || compare(titled, target) < 0) continue
      const ref = `${app}#${issue.number}`
      const { reason } = await deps.github.issueClosure(ref)
      if (reason !== `duplicate` && reason !== `completed` && reason !== `not_planned`) continue
      const filed = /^- Newest version when filed: (\d+\.\d+\.\d+)$/m.exec(issue.body)?.[1]
      if (reason !== `duplicate`) {
        if (filed) {
          const seen = compare(filed, titled) > 0 ? filed : titled
          if (compare(seen, newest) < 0) continue
        } else if (reason === `completed` && compare(titled, newest) < 0) {
          continue
        }
      }
      const key = `${ref}@${newest}`
      if (logged.has(key)) return
      if (logged.size >= 1024) logged.delete(logged.values().next().value!)
      logged.add(key)
      return log(`${ref} was closed as ${reason.replace(`_`, ` `)}; no ${title}`)
    }
    const labels = [`enhancement`, routine ? `p3-medium` : `p1-tooling`, originLabel(`upgrade`)]
    const ref = await deps.github.createIssue(
      app,
      title,
      upgradeBody(app, library, pin, routine),
      labels,
    )
    log(`filed ${ref}: ${title}`)
    issueNumber = Number(ref.split(`#`)[1])
  } else {
    const own = upgrades.filter((issue) => engineTitle.test(issue.title))
      .sort((a, b) => b.number - a.number)[0]
    if (!own) return
    const inProgress = own.labels?.includes(`in-progress`) ?? false
    if (compare(engineTitle.exec(own.title)![1], target) < 0 && (!routine || !inProgress)) {
      await deps.github.renameIssue(`${app}#${own.number}`, title)
      log(`renamed ${app}#${own.number} to ${title}`)
    }
    if (inProgress) return
    issueNumber = own.number
  }
  if (!listed) return
  if (app.split(`/`)[0].toLowerCase() !== owner.toLowerCase()) return
  const branch = bumpBranch(issueNumber)
  const pulls = await deps.github.pullsOnBranch(app, branch)
  const openPull = pulls.some((pull) => pull.state === `open`)
  if (!openPull && pulls.length > 0) {
    return log(`${app}#${issueNumber}: the pull request of #${issueNumber} is closed or merged`)
  }
  /** Why the issue is someone else's now, or `null`. */
  const taken = async () => {
    const issue = (await deps.github.allOpenIssueTexts(app)).find((one) =>
      one.number === issueNumber
    )
    if (!issue || issue.labels?.includes(`in-progress`)) {
      return `#${issueNumber} is closed or in progress`
    }
    const ref = `${app}#${issueNumber}`
    const activity = await deps.github.claimActivity(ref)
    const now = new Date(deps.now())
    // Dated now: no open pull request is too old to stop a second one.
    const closing = activity.closing.map((pr) => ({ ...pr, updatedAt: now.toISOString() }))
    return coveredReason({ ...activity, closing }, [], now, ref)
  }
  const held = await taken()
  if (held) return log(`${app}#${issueNumber}: ${held}; nothing pushed`)

  // A stop ends the step that runs and starts no other; the scratch worktree is still removed.
  const steps = stepsOf(async (argv, options) => {
    deps.signal.throwIfAborted()
    return await deps.scratch.run(argv, {
      ...options,
      signal: AbortSignal.any([options.signal, deps.signal]),
    })
  })
  const remote = [`git`, `-C`, checkoutOf(app), `ls-remote`, `origin`, `refs/heads/${branch}`]
  const exists = (await steps.step(`reading the branch`, remote)).trim() !== ``
  const ref = `refs/ringmaster-next/upgrade/${issueNumber}`
  const base = `refs/ringmaster-next/upgrade-base/${issueNumber}`
  const spec = {
    repo: app,
    fetch: [`+refs/heads/main:${base}`, ...(exists ? [`+refs/heads/${branch}:${ref}`] : [])],
    refs: exists ? [base, ref] : [base],
    at: exists ? ref : base,
    fetchStep: `fetching the branch`,
  }
  await inScratchTree(deps.scratch, steps, spec, async (tree) => {
    const refs = library.packages.map((pkg) => `jsr:${pkg}@${library.newest}`)
    const result = await bumpPinsInTree(deps.scratch, steps, tree, base, refs)
    if (result.commit !== null) {
      // Read again: `deno install` takes minutes, and a lead may have taken the issue meanwhile.
      const held = await taken()
      if (held) return log(`${app}#${issueNumber}: ${held}; nothing pushed`)
      await pushPrHead(deps.scratch, steps, tree, app, branch, `pushing the bump`)
      log(`${app}#${issueNumber}: pushed ${result.commit} to ${branch}`)
    }
    if (openPull) return
    const ahead = (await steps.step(
      `counting commits`,
      tree.git(`rev-list`, `--count`, `${base}..HEAD`),
    )).trim()
    if (ahead === `0`) {
      return log(`${app}#${issueNumber}: no commit ahead of main on ${branch}; no pull request`)
    }
    deps.signal.throwIfAborted()
    const prTitle = `[WIP] chore(deps): bump ${library.name} to ${library.newest}`
    const pr = await deps.github.createPull(
      app,
      `main`,
      branch,
      prTitle,
      pullBody(issueNumber, library),
    )
    log(`${app}#${issueNumber}: opened ${pr}`)
  })
}

/**
 * The hourly step (`hourly.ts`), beside the passes: `start` returns at once and does nothing while
 * the last one still runs; `idle` resolves when none runs. First each of the owner's live
 * repositories is read as a library, once; then each is read as an app of the others. One failure
 * is a log line and never stops the next. Never throws.
 */
export function hourlyLibraryUpgrades(
  deps: LibraryUpgradeDeps,
): { start(): void; idle(): Promise<void> } {
  const logged = new Set<string>()
  const step = hourly(SOURCE, deps, async (repos) => {
    const owner = install().owner.toLowerCase()
    const owned = repos.filter((repo) => repo.split(`/`)[0].toLowerCase() === owner)
    const libraries: Library[] = []
    await eachRepo(SOURCE, deps, owned, async (repo) => {
      const library = await readLibrary(repo, deps)
      if (library) libraries.push(library)
    })
    if (libraries.length === 0) return
    await eachRepo(SOURCE, deps, owned, async (app) => {
      const imports = await readImports(app, deps)
      if (!imports) return
      for (const library of libraries) {
        if (deps.signal.aborted) return
        if (library.repo === app) continue
        const pin = lowestPin(imports, library.packages)
        if (!pin) continue
        await settle(app, library, pin, deps, logged).catch((error) =>
          deps.log(`${SOURCE}: ${app}, ${library.name}, failed: ${messageOf(error)}`)
        )
      }
    })
  })
  let running: Promise<void> | null = null
  return {
    start() {
      running ??= step().finally(() => running = null)
    },
    idle: () => running ?? Promise.resolve(),
  }
}
