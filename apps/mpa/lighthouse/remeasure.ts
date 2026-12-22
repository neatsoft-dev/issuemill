import { type LighthouseConfig, PERFORMANCE } from "./quick.ts"

/**
 * The most pages a round may find slow and still measure them again. A busy host slows a few
 * pages; more than this looks like a change that slowed the website.
 */
export const MOST_SLOW_PAGES = 4

/** An entry of Lighthouse CI's assertion-results.json, the fields the decision reads. */
interface AssertionResult {
  url: string
  auditId: string
  auditProperty?: string
  /** Absent counts as `error`, as in Lighthouse CI. */
  level?: string
  passed: boolean
}

/** The fields of a Lighthouse report (`lhr-<digits>.json`) that the metric line prints. */
export interface Lhr {
  requestedUrl: string
  environment?: { benchmarkIndex?: number }
  categories?: { performance?: { score: number | null } }
  audits?: Record<string, { numericValue?: number }>
}

/**
 * The configuration that measures only the slow pages again, or `undefined` when the failure
 * stands: no assertion results (Lighthouse CI stopped before its assert step), an error other than
 * a performance score, no slow page, more than {@link MOST_SLOW_PAGES}, or a slow address the run
 * did not ask for. A performance warning is not a failure. Throws when `results` is not JSON.
 */
export function remeasureConfig(
  config: LighthouseConfig,
  results: string | undefined,
): LighthouseConfig | undefined {
  const parsed: unknown = results === undefined ? [] : JSON.parse(results)
  if (!Array.isArray(parsed)) return
  const errors = (parsed as AssertionResult[]).filter((r) => !r.passed && r.level !== `warn`)
  if (!errors.every((r) => `${r.auditId}:${r.auditProperty}` === PERFORMANCE)) return
  const slow = new Set(errors.map((r) => r.url))
  const url = config.ci.collect.url.filter((page) => slow.has(page))
  if (!slow.size || slow.size > MOST_SLOW_PAGES || url.length !== slow.size) return
  return { ...config, ci: { ...config.ci, collect: { ...config.ci.collect, url } } }
}

/**
 * One line for one Lighthouse run, so a log says which metric moved. A low `benchmarkIndex` (the
 * CPU speed the run saw) means a busy or slow host. A value the run lacks prints as `-`.
 */
export function metricLine(lhr: Lhr): string {
  const ms = (audit: string) => {
    const value = lhr.audits?.[audit]?.numericValue
    return value === undefined ? `-` : `${Math.round(value)} ms`
  }
  return [
    new URL(lhr.requestedUrl).pathname,
    `score ${lhr.categories?.performance?.score?.toFixed(2) ?? `-`}`,
    `FCP ${ms(`first-contentful-paint`)}`,
    `LCP ${ms(`largest-contentful-paint`)}`,
    `TBT ${ms(`total-blocking-time`)}`,
    `SI ${ms(`speed-index`)}`,
    `benchmarkIndex ${lhr.environment?.benchmarkIndex ?? `-`}`,
  ].join(` `)
}

/** The file's text, or `undefined` when there is no such file. */
async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await Deno.readTextFile(path)
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error
  }
}

// `deno run remeasure.ts <reports folder> [run's config]`: run.sh calls it after every round. It
// prints a line per Lighthouse run. Given the config, which run.sh passes after a failed round that
// has a round left, it rewrites it to the pages to measure again and exits 0. It exits 1 when there
// is nothing to measure again.
if (import.meta.main) {
  const [reports, path] = Deno.args
  const names = (await Array.fromAsync(Deno.readDir(reports), (entry) => entry.name))
    .filter((name) => /^lhr-\d+\.json$/.test(name))
  for (const name of names.sort()) {
    console.log(metricLine(JSON.parse(await Deno.readTextFile(`${reports}/${name}`))))
  }
  if (!path) Deno.exit(1)
  const next = remeasureConfig(
    JSON.parse(await Deno.readTextFile(path)),
    await readIfPresent(`${reports}/assertion-results.json`),
  )
  if (!next) Deno.exit(1)
  await Deno.writeTextFile(path, JSON.stringify(next, null, 2))
  const pages = next.ci.collect.url.map((page) => new URL(page).pathname)
  console.log(`only performance failed: measuring again ${pages.join(` `)}`)
}
