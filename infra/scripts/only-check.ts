/**
 * `deno task only:check`: fails when a tracked test file holds a focused test (`it.only(`,
 * `describe.only(`, `test.only(`, `Deno.test.only(`, or `only: true` in test options). In a file
 * with a top-level hook a focused test still passes, so a forgotten one silently cuts the file to
 * that test (docs/development.md).
 *
 * @module
 */

/** The tracked files this check reads: unit, integration and browser tests. */
export const TEST_FILES = [`*.test.ts`, `*.test.tsx`, `*.e2e.ts`, `*.mpa.ts`, `*.spa.ts`]

const FOCUSED = /\b(?:it|describe|test)\.only\s*\(|\bonly\s*:\s*true\b/

/** The 1-based numbers of the lines in `source` that focus a test. */
export function focusedLines(source: string): number[] {
  return source.split(`\n`).flatMap((line, i) => FOCUSED.test(line) ? [i + 1] : [])
}

if (import.meta.main) {
  const { success, stdout, stderr } = await new Deno.Command(`git`, {
    args: [`ls-files`, `-z`, `--`, ...TEST_FILES],
  }).output()
  const decoder = new TextDecoder()
  if (!success) throw new Error(`git ls-files failed: ${decoder.decode(stderr).trim()}`)
  const found: string[] = []
  for (const path of decoder.decode(stdout).split(`\0`).filter(Boolean)) {
    for (const line of focusedLines(await Deno.readTextFile(path))) found.push(`${path}:${line}`)
  }
  if (found.length) {
    console.error(`A focused test runs only itself; remove its .only before committing:`)
    for (const place of found) console.error(`  ${place}`)
    Deno.exit(1)
  }
}
