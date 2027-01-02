/// <reference lib="deno.ns" />
/**
 * `deno task affected --base <commit>`: which deployed parts the commits since `<commit>` touch,
 * one per line. A path {@link TABLE} does not know affects every part, and so does any doubt about
 * the base, because a part wrongly skipped keeps running stale code.
 *
 * With `--check-scopes` it is CI's check on the hourly run's limits: it fails when
 * `AFFECTED_SCOPES` misses a step ({@link CI_STEPS}), or `AFFECTED_TIERS` a tier of browser specs
 * ({@link tiersFor}), that the changes since `AFFECTED_BASE` need.
 *
 * @module
 */
import { fromFileUrl } from "@std/path"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { TIERS } from "./e2e-local-plan.ts"
import { type Git, gitAt } from "./git-at.ts"

/**
 * The deployed parts: `api` is one image (API, worker, migrations, demo seed and operator
 * commands), `engine` is what runs on the host through systemd.
 */
export const TARGETS = [`api`, `spa`, `admin`, `mpa`, `engine`] as const
export type Target = typeof TARGETS[number]

/** The parts that bundle or serve the browser code and the API's shared code, not the engine. */
const WEB: readonly Target[] = [`api`, `spa`, `admin`, `mpa`]

/**
 * Path prefix to the parts a change under it touches; the longest matching prefix wins. A prefix is
 * a folder, a file, or, when it ends in `-`, the start of a file's name. A new folder goes here;
 * until it does, it affects every part. `tests/affected-graph.test.ts` holds the table to the
 * import graph.
 */
export const TABLE: Readonly<Record<string, readonly Target[]>> = {
  "apps/api": [`api`],
  "apps/worker": [`api`],
  // The API's and the website's images both run it as their health check.
  "apps/healthcheck.ts": [`api`, `mpa`],
  "apps/spa": [`spa`],
  "apps/admin": [`admin`],
  "apps/mpa": [`mpa`],
  // The admin app's blog editor previews the website's post figures.
  "apps/mpa/post-figures.tsx": [`admin`, `mpa`],
  "apps/mpa/components/post-figure.tsx": [`admin`, `mpa`],
  "apps/mpa/islands/post": [`admin`, `mpa`],
  "libs/domain": TARGETS,
  "libs/platform": WEB,
  // Tailwind scans it as text, so even a file no app imports changes their styles.
  "libs/ui": WEB,
  "libs/server": [`api`, `engine`],
  // Only the engine's scripts load these.
  "libs/server/engine-mirror": [`engine`],
  "libs/server/engine-projects": [`engine`],
  // The demo seed writes these posts, and the website serves their pictures.
  "libs/server/blog/seed-posts": [`api`, `mpa`],
  "i18n/app": TARGETS,
  "i18n/errors": TARGETS,
  // Mail is written by the API and the engine only.
  "i18n/mail": [`api`, `engine`],
  "i18n/admin": WEB,
  "i18n/site": [`spa`, `admin`, `mpa`],
  // The website serves these videos and pictures.
  "media": [`mpa`],
  "infra/scripts/engine-": [`engine`],
  "infra/systemd": [`engine`],
  // The API's image runs these.
  "infra/scripts/db-migrate.ts": [`api`],
  "infra/scripts/migration-run.ts": [`api`],
  "infra/scripts/seed-data.ts": [`api`],
  "docs": [],
  // The website publishes these: the `!docs/*.md` lines of `.dockerignore`.
  "docs/api-errors.md": [`mpa`],
  "docs/backups.md": [`mpa`],
  "docs/certificates.md": [`mpa`],
  "docs/deploy.md": [`mpa`],
  "docs/install.md": [`mpa`],
  "docs/operator-access.md": [`mpa`],
  "docs/releases.md": [`mpa`],
  "docs/restore.md": [`mpa`],
  "docs/security-headers.md": [`mpa`],
  "docs/settings.md": [`mpa`],
  "docs/start-with-issuemill.md": [`mpa`],
  // These never run in a deployed part.
  "tests": [],
  "e2e": [],
  "infra/scripts/test.ts": [],
}

/** The parts a change to `path` touches. */
function targetsOf(path: string): readonly Target[] {
  // `Dockerfile.base` copies every manifest, so each image starts from all of them.
  if (/(^|\/)deno\.jsonc?$/.test(path)) return TARGETS
  let best = ``
  for (const prefix in TABLE) {
    const matches = path === prefix ||
      path.startsWith(prefix.endsWith(`-`) ? prefix : `${prefix}/`)
    if (matches && prefix.length > best.length) best = prefix
  }
  return best ? TABLE[best] : TARGETS
}

/** What makes a CI step needed: a change to one of `targets` or under one of `paths`. */
interface StepNeeds {
  targets: readonly Target[] | `always`
  paths?: readonly string[]
}

const BROWSER_FILES = [`e2e`, `tests/stack-database.ts`]

/**
 * The CI steps of a manual run on main, by name. `.woodpecker/` filters each step that is not
 * `always` by these names; `tests/affected-graph.test.ts` holds `paths` to what the steps load.
 * `ready` is not listed by a part: the browser steps need it ({@link stepsFor}).
 */
export const CI_STEPS: Readonly<Record<string, StepNeeds>> = {
  "check": { targets: `always` },
  "secrets": { targets: `always` },
  "integration": { targets: `always` },
  "runtimes": { targets: [`api`, `mpa`], paths: [`tests/runtimes`, `tests/stack-database.ts`] },
  "image-api": { targets: [`api`] },
  "image-spa-prod": { targets: [`spa`] },
  "image-admin-prod": { targets: [`admin`] },
  "image-mpa-prod": { targets: [`mpa`] },
  "browser": { targets: [`api`, `spa`, `mpa`], paths: BROWSER_FILES },
  "lighthouse": { targets: [`mpa`] },
  "e2e-full": { targets: [`api`, `spa`, `admin`], paths: BROWSER_FILES },
  "ready": { targets: [] },
}

/** The CI steps that changes to `paths`, relative to the repository's root, need. */
export function stepsFor(paths: string[]): Set<string> {
  const targets = affectedBy(paths)
  const under = (prefix: string) =>
    paths.some((path) => path === prefix || path.startsWith(`${prefix}/`))
  const steps = new Set(
    Object.entries(CI_STEPS).filter(([, needs]) =>
      needs.targets === `always` || needs.targets.some((target) => targets.has(target)) ||
      needs.paths?.some(under)
    ).map(([name]) => name),
  )
  if ([`browser`, `lighthouse`, `e2e-full`].some((name) => steps.has(name))) steps.add(`ready`)
  return steps
}

const HIDDEN_TIER = `seed-hidden`

/**
 * The files that only Issuemill's own pages load, so a change to them cannot break a spec of a
 * hidden Seed page. `tests/affected-graph.test.ts` fails when anything but `app.tsx`, which draws
 * the pages, or another file here loads one. A page whose view the shell loads too (Now, Runs, a
 * run, a project, the overview) is on every screen, so it is not here.
 */
export const SHOWN_ONLY: ReadonlySet<string> = new Set([
  `apps/spa/src/state/group-limit-actions.ts`,
  `apps/spa/src/state/limits-actions.ts`,
  `apps/spa/src/state/priorities-actions.ts`,
  `apps/spa/src/views/AllGroupsView.tsx`,
  `apps/spa/src/views/ChatView.tsx`,
  `apps/spa/src/views/DigestView.tsx`,
  `apps/spa/src/views/DigestsView.tsx`,
  `apps/spa/src/views/LimitsView.tsx`,
  `apps/spa/src/views/PrioritiesView.tsx`,
  `apps/spa/src/views/ProjectAddView.tsx`,
  `apps/spa/src/views/ProjectsView.tsx`,
  `apps/spa/src/views/SpendView.tsx`,
  `libs/ui/all-groups-screen.tsx`,
  `libs/ui/all-groups-text.ts`,
  `libs/ui/budget-field.tsx`,
  `libs/ui/digests-screen.tsx`,
  `libs/ui/limits-parts.tsx`,
  `libs/ui/limits-pushes.tsx`,
  `libs/ui/limits-screen.tsx`,
  `libs/ui/priorities-draft.ts`,
  `libs/ui/priorities-screen.tsx`,
  `libs/ui/project-add-screen.tsx`,
  `libs/ui/project-add-text.ts`,
  `libs/ui/projects-screen.tsx`,
  `libs/ui/spend-screen.tsx`,
])

/** Whether a change to `path` is known not to affect the specs of {@link HIDDEN_TIER}. */
function sparesHidden(path: string): boolean {
  const shownSpec = Object.entries(TIERS).some(([tier, specs]) =>
    tier !== HIDDEN_TIER && specs.some((name) => path === `e2e/${name}`)
  )
  return shownSpec || SHOWN_ONLY.has(path) || /\.test\.tsx?$/.test(path) ||
    !stepsFor([path]).has(`e2e-full`)
}

/**
 * The {@link TIERS} of browser specs that `e2e-full` must run for changes to `paths`: all of them,
 * unless every path is known to spare the hidden pages.
 */
export function tiersFor(paths: string[]): Set<string> {
  const spared = paths.every(sparesHidden)
  return new Set(Object.keys(TIERS).filter((tier) => tier !== HIDDEN_TIER || !spared))
}

/** The parts that changes to `paths`, relative to the repository's root, touch. */
export function affectedBy(paths: string[]): Set<Target> {
  return new Set(paths.flatMap(targetsOf))
}

/** What {@link affectedSince} answers; `reason` says why it fell back to every part. */
export interface Affected {
  targets: Set<Target>
  reason?: string
}

/** The paths the commits from `base` to `head` change, or why that cannot be told. */
async function changedSince(
  base: string | undefined,
  git: Git,
  head: string,
): Promise<{ paths: string[] } | { reason: string }> {
  if (!base) return { reason: `no base commit: pass --base <commit>` }
  let step = `cannot find the base commit`
  try {
    // After --end-of-options a base that starts with `-` is read as a revision, not an option.
    const commit = (await git([`rev-parse`, `--verify`, `--end-of-options`, `${base}^{commit}`]))
      .trim()
    step = `cannot show that the base is an ancestor of ${head}`
    await git([`merge-base`, `--is-ancestor`, commit, head])
    step = `cannot list the changes since the base`
    // Without --no-renames a move would name only the new path, not the part it left.
    const output = await git([`diff`, `--name-only`, `--no-renames`, `-z`, commit, head])
    return { paths: output.split(`\0`).filter(Boolean) }
  } catch (error) {
    return { reason: `${step}: ${(error as Error).message}` }
  }
}

/** The parts the commits from `base` to `head` touch, or every part when that cannot be told. */
export async function affectedSince(
  base: string | undefined,
  git: Git,
  head = `HEAD`,
): Promise<Affected> {
  const changed = await changedSince(base, git, head)
  if (`reason` in changed) return { targets: new Set(TARGETS), reason: changed.reason }
  return { targets: affectedBy(changed.paths) }
}

/**
 * The CI steps and the tiers of browser specs the commits from `base` to `head` need, or all of
 * them when that cannot be told.
 */
export async function neededSteps(
  base: string | undefined,
  git: Git,
  head = `HEAD`,
): Promise<{ steps: Set<string>; tiers: Set<string>; reason?: string }> {
  const changed = await changedSince(base, git, head)
  if (`reason` in changed) {
    return {
      steps: new Set(Object.keys(CI_STEPS)),
      tiers: new Set(Object.keys(TIERS)),
      reason: changed.reason,
    }
  }
  return { steps: stepsFor(changed.paths), tiers: tiersFor(changed.paths) }
}

/**
 * Fails when the run's `AFFECTED_SCOPES` or `AFFECTED_TIERS` leaves out what its changes need; an
 * empty one leaves out nothing.
 */
async function checkScopes(git: Git): Promise<number> {
  const env = processEnv
  const scopes = env.get(`AFFECTED_SCOPES`)
  const tierList = env.get(`AFFECTED_TIERS`)
  if (!scopes && !tierList) return 0
  const { steps, tiers, reason } = await neededSteps(env.get(`AFFECTED_BASE`), git)
  const missing = (list: string | undefined, needed: Set<string>) => {
    const listed = new Set(list?.split(`,`))
    return list ? [...needed].filter((name) => !listed.has(name)) : []
  }
  const missingSteps = missing(scopes, steps)
  const missingTiers = missing(tierList, tiers)
  if (!missingSteps.length && !missingTiers.length) return 0
  if (reason) console.error(`every step and tier is needed: ${reason}`)
  if (missingSteps.length) {
    console.error(`AFFECTED_SCOPES misses needed steps: ${missingSteps.join(`, `)}`)
  }
  if (missingTiers.length) {
    console.error(`AFFECTED_TIERS misses needed tiers: ${missingTiers.join(`, `)}`)
  }
  return 1
}

if (import.meta.main) {
  const args = processArgs()
  const base = args.length === 2 && args[0] === `--base` ? args[1] : undefined
  const git = gitAt(fromFileUrl(new URL(`../../`, import.meta.url)))
  if (args.length === 1 && args[0] === `--check-scopes`) exitProcess(await checkScopes(git))
  const { targets, reason } = await affectedSince(base, git)
  if (reason) console.error(`every part is affected: ${reason}`)
  for (const target of TARGETS) if (targets.has(target)) console.log(target)
  exitProcess(0)
}
