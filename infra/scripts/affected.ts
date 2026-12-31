/// <reference lib="deno.ns" />
/**
 * `deno task affected --base <commit>`: which deployed parts the commits since `<commit>` touch,
 * one per line. A path {@link TABLE} does not know affects every part, and so does any doubt about
 * the base, because a part wrongly skipped keeps running stale code.
 *
 * @module
 */
import { fromFileUrl } from "@std/path"
import { exitProcess, processArgs } from "@spy4x/platform/server/process"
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

/** The parts that changes to `paths`, relative to the repository's root, touch. */
export function affectedBy(paths: string[]): Set<Target> {
  return new Set(paths.flatMap(targetsOf))
}

/** What {@link affectedSince} answers; `reason` says why it fell back to every part. */
export interface Affected {
  targets: Set<Target>
  reason?: string
}

/** The parts the commits from `base` to HEAD touch, or every part when that cannot be told. */
export async function affectedSince(base: string | undefined, git: Git): Promise<Affected> {
  const everything = (reason: string): Affected => ({ targets: new Set(TARGETS), reason })
  if (!base) return everything(`no base commit: pass --base <commit>`)
  let step = `cannot find the base commit`
  try {
    // After --end-of-options a base that starts with `-` is read as a revision, not an option.
    const commit = (await git([`rev-parse`, `--verify`, `--end-of-options`, `${base}^{commit}`]))
      .trim()
    step = `cannot show that the base is an ancestor of HEAD`
    await git([`merge-base`, `--is-ancestor`, commit, `HEAD`])
    step = `cannot list the changes since the base`
    // Without --no-renames a move would name only the new path, not the part it left.
    const output = await git([`diff`, `--name-only`, `--no-renames`, `-z`, commit, `HEAD`])
    return { targets: affectedBy(output.split(`\0`).filter(Boolean)) }
  } catch (error) {
    return everything(`${step}: ${(error as Error).message}`)
  }
}

if (import.meta.main) {
  const args = processArgs()
  const base = args.length === 2 && args[0] === `--base` ? args[1] : undefined
  const root = fromFileUrl(new URL(`../../`, import.meta.url))
  const { targets, reason } = await affectedSince(base, gitAt(root))
  if (reason) console.error(`every part is affected: ${reason}`)
  for (const target of TARGETS) if (targets.has(target)) console.log(target)
  exitProcess(0)
}
