/** The shape of lighthouserc.json that the quick run reads and changes. */
export interface LighthouseConfig {
  ci: {
    collect: { url: string[]; numberOfRuns: number; [key: string]: unknown }
    assert: { assertions: Record<string, [string, ...unknown[]]>; [key: string]: unknown }
    [key: string]: unknown
  }
}

/**
 * The pages a pull request measures (`LIGHTHOUSE_PAGES=quick` in run.sh): the home page left to
 * right and right to left, the pricing page, and the guide with the widest table, which a change
 * to a published doc (a trigger of the step) reaches. Every path must also be in
 * lighthouserc.json, which the nightly run and a tag measure in full.
 */
export const QUICK_PATHS = [`/`, `/ar`, `/pricing`, `/docs/settings`]

/** The performance score's assertion, which a pull request that cannot slow a page only warns on. */
export const PERFORMANCE = `categories:performance`

/**
 * The root files that change what the website's pages load: the dependencies, among them the
 * theme's CSS (`@spy4x/preact-theme`) and the island components, and the Lighthouse step itself.
 */
const PAGE_ROOT_FILES = [
  `deno.json`,
  `deno.jsonc`,
  `deno.lock`,
  `package.json`,
  `.woodpecker/ci-browser.yml`,
]

/**
 * Whether a changed file can change how fast the website's pages load: any file of the MPA
 * (`apps/mpa`, with its styles, islands, static files and this Lighthouse setup), of `libs/ui`
 * (its screens and the CSS the MPA's styles.css imports and Tailwind scans), or a root file in
 * {@link PAGE_ROOT_FILES}. A test file is never part of a page. The step's other triggers
 * (`libs/domain`, `libs/server`, the API files, the catalogs and the guides) change the words or
 * the server, not what a browser loads.
 */
export function feedsPages(path: string): boolean {
  if (/\.test\.tsx?$/.test(path)) return false
  return PAGE_ROOT_FILES.includes(path) || path.startsWith(`apps/mpa/`) ||
    path.startsWith(`libs/ui/`)
}

/**
 * Reads Woodpecker's `CI_PIPELINE_FILES`, the JSON list of the files a pull request changed.
 * Returns `undefined` when it cannot tell: the variable is missing, is not a list of strings, or
 * is empty, which Woodpecker sends when the forge lists no file or too many.
 */
export function changedFiles(value: string | undefined): string[] | undefined {
  if (!value) return undefined
  try {
    const files = JSON.parse(value)
    const valid = Array.isArray(files) && files.length > 0 &&
      files.every((file) => typeof file === `string`)
    return valid ? files : undefined
  } catch {
    return undefined
  }
}

/**
 * Turns the full configuration into the pull-request one: only the {@link QUICK_PATHS}, with the
 * same run count, assertions and settings. Each page is measured three times and asserted on the
 * median, like the full run: a single run on a loaded CI host scored 0.72 to 0.93 on pages no
 * change touched (spy4x/ringmaster#554). The median of three still scored 0.76 at load 110, so
 * when the pull request's `files` are known and none {@link feedsPages}, the performance score
 * only warns; accessibility, best practices and SEO always fail the step. Unknown files keep the
 * performance assertion. Throws when a quick path is missing from the full list, so the two lists
 * cannot drift apart.
 */
export function quickConfig(full: LighthouseConfig, files?: string[]): LighthouseConfig {
  const url = QUICK_PATHS.map((path) => {
    const found = full.ci.collect.url.find((candidate) => new URL(candidate).pathname === path)
    if (!found) throw new Error(`${path} is in QUICK_PATHS but not in lighthouserc.json`)
    return found
  })
  const assertions = { ...full.ci.assert.assertions }
  if (files && !files.some(feedsPages) && assertions[PERFORMANCE]) {
    const [, ...options] = assertions[PERFORMANCE]
    assertions[PERFORMANCE] = [`warn`, ...options]
  }
  return {
    ...full,
    ci: {
      ...full.ci,
      collect: { ...full.ci.collect, url },
      assert: { ...full.ci.assert, assertions },
    },
  }
}

/**
 * The origin every page in lighthouserc.json carries. It names no port: run.sh picks free ones for
 * each run, so two runs on one machine never clash, and {@link withOrigin} swaps this for the
 * run's own nginx.
 */
export const PLACEHOLDER_ORIGIN = `http://lighthouse.invalid`

/**
 * Points every page of the configuration at `origin` (`http://127.0.0.1:<port>`, the run's
 * nginx), keeping each page's path. Throws when `origin` is not a bare origin.
 */
export function withOrigin(config: LighthouseConfig, origin: string): LighthouseConfig {
  if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
    throw new Error(`not an origin: "${origin}"`)
  }
  const url = config.ci.collect.url.map((page) => origin + new URL(page).pathname)
  return { ...config, ci: { ...config.ci, collect: { ...config.ci.collect, url } } }
}

// `deno run quick.ts <full config> <output> <origin> <all|quick> [CI_PIPELINE_FILES]`: writes the
// run's configuration for run.sh, every page on the run's origin, and only the quick pages for
// `quick`.
if (import.meta.main) {
  const [source, output, origin, pages, list] = Deno.args
  if (pages !== `all` && pages !== `quick`) throw new Error(`pages must be all or quick: ${pages}`)
  let config = withOrigin(JSON.parse(await Deno.readTextFile(source)) as LighthouseConfig, origin)
  if (pages === `quick`) {
    const files = changedFiles(list)
    config = quickConfig(config, files)
    const level = config.ci.assert.assertions[PERFORMANCE]?.[0]
    console.log(
      files
        ? `performance ${level === `error` ? `fails` : `only warns`}: ${files.length} changed files`
        : `performance fails: the changed files are unknown`,
    )
  }
  await Deno.writeTextFile(output, JSON.stringify(config, null, 2))
}
