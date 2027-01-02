/**
 * Library upgrades (docs/queue-main.md, "Library upgrades"): a library of the owner's is a
 * repository with a release recipe. At most once an hour the dispatcher compares each live app's
 * pins with every library's newest version on JSR, and files one upgrade issue when the app is a
 * major behind or misses a release with an Upgrade note, so no feature has to upgrade halfway
 * through. Every step is safe to repeat: the open and closed issues are listed before one is
 * filed. Outcomes are log lines; nothing throws out of a pass.
 *
 * @module
 */
import type postgres from "postgres"
import { issueHeader, originLabel } from "./issue-origin.ts"
import { install } from "@server/engine-settings/install.ts"
import { MANIFESTS, parseManifest } from "./escapes.ts"
import { ALL_OPEN_MAX, type GitHub } from "./github.ts"
import { eachRepo, hostHourlyDeps, hourly, type HourlyDeps, messageOf } from "./hourly.ts"
import { parseRecipe, RECIPE_PATH } from "./recipe.ts"
import { type BumpPorts, jsrLatest } from "./release-bump.ts"

/** What starts every line the step logs. */
const SOURCE = `library-upgrade`
const VERSION = /^\d+\.\d+\.\d+$/

/** What one pass reads of a library. */
interface Library {
  repo: string
  /** The repository's name, as the issue's title says it. */
  name: string
  packages: string[]
  /** Its newest version on JSR. */
  newest: string
  /** The released versions whose changelog section has an Upgrade note. */
  noted: string[]
  changelog: boolean
}

/** What the step needs from the machine. */
export interface LibraryUpgradeDeps extends HourlyDeps {
  github: Pick<
    GitHub,
    | `mainFile`
    | `allOpenIssueTexts`
    | `closedIssueTexts`
    | `issueClosure`
    | `createIssue`
    | `renameIssue`
  >
  fetch: BumpPorts[`fetch`]
}

/** The deps on this host's Postgres and network, through `github`. */
export function hostLibraryUpgradeDeps(
  sql: postgres.Sql,
  github: LibraryUpgradeDeps[`github`],
  log: (line: string) => void,
  signal: AbortSignal,
): LibraryUpgradeDeps {
  return { github, fetch, ...hostHourlyDeps(sql, log, signal) }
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
  const changelog = await deps.github.mainFile(repo, `CHANGELOG.md`)
  return {
    repo,
    name: repo.split(`/`)[1],
    packages: recipe.jsr,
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
function upgradeBody(app: string, library: Library, pin: string): string {
  const { repo, name, newest } = library
  const noted = library.noted.filter((v) => compare(v, pin) > 0 && compare(v, newest) <= 0)
  const link = library.changelog ? `blob/HEAD/CHANGELOG.md` : `releases`
  return `${issueHeader(`upgrade`)}
<!-- library-upgrade ${repo} -->
## In short

${app} pins an older ${name} than the version in the title. That version is a new major, or has
Upgrade notes an app must act on.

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

/**
 * Files, renames or leaves the upgrade issue of `app` for `library`. The engine's own open issue
 * follows a higher target. A newer release can supersede a completion or decline, never a duplicate.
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
  const targets = library.noted.filter((v) => compare(v, pin) > 0 && compare(v, newest) <= 0)
  if (majorOf(newest) > majorOf(pin)) targets.push(`${majorOf(newest)}.0.0`)
  const target = targets.sort(compare).at(-1)
  if (!target) return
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
        if (filed ? compare(filed, newest) < 0 : reason === `completed`) continue
      }
      const key = `${ref}@${newest}`
      if (logged.has(key)) return
      if (logged.size >= 1024) logged.delete(logged.values().next().value!)
      logged.add(key)
      return log(`${ref} was closed as ${reason.replace(`_`, ` `)}; no ${title}`)
    }
    const labels = [`enhancement`, `p1-tooling`, originLabel(`upgrade`)]
    const ref = await deps.github.createIssue(app, title, upgradeBody(app, library, pin), labels)
    return log(`filed ${ref}: ${title}`)
  }
  const own = upgrades.filter((issue) => engineTitle.test(issue.title))
    .sort((a, b) => b.number - a.number)[0]
  if (!own || compare(engineTitle.exec(own.title)![1], target) >= 0) return
  await deps.github.renameIssue(`${app}#${own.number}`, title)
  log(`renamed ${app}#${own.number} to ${title}`)
}

/**
 * The step a pass awaits, at most once an hour (`hourly.ts`): first each of the owner's live
 * repositories is read as a library, once; then each is read as an app of the others. One failure
 * is a log line and never stops the next. Never throws.
 */
export function hourlyLibraryUpgrades(deps: LibraryUpgradeDeps): () => Promise<void> {
  const logged = new Set<string>()
  return hourly(SOURCE, deps, async (repos) => {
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
}
