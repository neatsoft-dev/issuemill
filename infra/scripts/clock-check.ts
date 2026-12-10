/**
 * `deno task clock:check`: fails when a tracked test file holds more upper bounds on a duration
 * measured from the real clock than `infra/scripts/clock-check.allow` allows it. Such a bound
 * (`expect(performance.now() - started).toBeLessThan(1_000)`) fails on a busy host with no defect
 * in the code; a test counts the work (calls, rows, bytes) instead. The allowance file holds the
 * bounds that existed when the check came, so it only refuses new ones (docs/development.md).
 *
 * @module
 */

import { TEST_FILES } from "./only-check.ts"

/** The allowance file, relative to the repository root. */
export const ALLOW_FILE = `infra/scripts/clock-check.allow`

/** The real clock minus something, outside `new Date(…)`, which only dates a fixture. */
const NOW_MINUS = /(?<!new Date\(\s*)\b(?:performance|Date)\.now\(\)\s*-/
const DECLARED = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=(.*)/
/** Assertions that the term in the first group is below a limit. */
const UPPER_BOUNDS = [
  /\bexpect\((.+?)\)\.toBeLessThan/,
  /\bassertLess(?:OrEqual)?\((.+?),/,
  /\bassert\((.+?)<(?!<)/,
]

/**
 * The 1-based numbers of the lines in `source` that assert an upper bound on a duration measured
 * from the real clock: on `performance.now() - x` or `Date.now() - x` itself, or on a variable the
 * file assigns from such an expression. Variables are tracked per file, not per scope.
 */
export function clockBoundLines(source: string): number[] {
  const measured = new Set<string>()
  const isMeasured = (term: string) =>
    NOW_MINUS.test(term) || (term.match(/[A-Za-z_$][\w$]*/g) ?? []).some((id) => measured.has(id))
  return source.split(`\n`).flatMap((line, i) => {
    const declared = line.match(DECLARED)
    if (declared && NOW_MINUS.test(declared[2])) measured.add(declared[1])
    const hit = UPPER_BOUNDS.some((bound) => {
      const term = line.match(bound)?.[1]
      return term !== undefined && isMeasured(term)
    })
    return hit ? [i + 1] : []
  })
}

/** Reads the allowance file into counts per path; exits 1 naming a malformed line. */
async function readAllowance(): Promise<Map<string, number>> {
  const text = await Deno.readTextFile(ALLOW_FILE).catch((error) => {
    if (error instanceof Deno.errors.NotFound) return ``
    throw error
  })
  const allowed = new Map<string, number>()
  text.split(`\n`).forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith(`#`)) return
    const entry = line.match(/^(\d+) (\S+)$/)
    if (!entry) {
      console.error(`${ALLOW_FILE}:${i + 1}: expected "<count> <path>", found "${line}"`)
      Deno.exit(1)
    }
    allowed.set(entry[2], Number(entry[1]))
  })
  return allowed
}

if (import.meta.main) {
  const allowed = await readAllowance()
  const { success, stdout, stderr } = await new Deno.Command(`git`, {
    args: [`ls-files`, `-z`, `--`, ...TEST_FILES],
  }).output()
  const decoder = new TextDecoder()
  if (!success) throw new Error(`git ls-files failed: ${decoder.decode(stderr).trim()}`)
  const over: string[] = []
  const found = new Map<string, number>()
  for (const path of decoder.decode(stdout).split(`\0`).filter(Boolean)) {
    const lines = clockBoundLines(await Deno.readTextFile(path))
    if (lines.length) found.set(path, lines.length)
    if (lines.length > (allowed.get(path) ?? 0)) over.push(...lines.map((n) => `${path}:${n}`))
  }
  for (const [path, limit] of allowed) {
    const count = found.get(path) ?? 0
    if (count < limit) {
      console.log(`${path}: ${count} found, ${limit} allowed; lower its entry in ${ALLOW_FILE}`)
    }
  }
  if (over.length) {
    console.error(`A test file bounds a duration measured from the clock more than ${ALLOW_FILE}`)
    console.error(`allows; such a bound fails on a busy host. Count the work (calls, rows, bytes)`)
    console.error(`instead, as the tests skill's "Count the work, not the clock" says:`)
    for (const place of over) console.error(`  ${place}`)
    Deno.exit(1)
  }
}
