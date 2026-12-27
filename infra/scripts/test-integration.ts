/**
 * `deno task test:integration`: the integration tests, against your Postgres and Valkey, with
 * `ENV=test` and the grants they need.
 *
 * - No paths: runs every file in `tests/integration`. On a Woodpecker pull request, only those
 *   whose imports reach a change (`relatedFlags` in `test.ts`), and says how many it skipped.
 * - File or folder paths (`deno task test:integration tests/integration/notes.integration.test.ts`):
 *   runs only those.
 * - Arguments that start with `-` (`--parallel`, `--filter=…`, `--filter …`) go to `deno test`.
 *   With `--no-run`, reports a dry run without counting skipped files.
 *
 * Exits with the exit code of `deno test`.
 */
import { filesLine, filesRun, relatedFlags, runGroup, splitArgs, testFiles } from "./test.ts"

/** What the tests read from disk; each is in `RUN_ALL`, so a change to it runs every test. */
export const READS = [
  `libs/server/db/migrations`,
  `libs/server/db/schema.sql`,
  `libs/server/blog/seed-posts`,
]

const FOLDER = `tests/integration`

/**
 * The `deno test` arguments for the task's arguments: flags pass through, no path → the folder,
 * limited by the `related` flags.
 */
export function integrationArgs(args: string[], related: string[] = []): string[] {
  const { flags, paths } = splitArgs(args)
  return [
    `test`,
    `--no-prompt`,
    `-E`,
    `-N`,
    // engine-account-shim.integration.test.ts runs the real shim. db-migrate.integration.test.ts
    // runs the migrate script in a `deno` of its own, in a temp dir.
    `--allow-run=sh,deno`,
    `--allow-write=/tmp`,
    `-R=${READS.map((path) => `./${path}`).join(`,`)}`,
    ...flags,
    ...paths.length ? paths : [...related, FOLDER],
  ]
}

if (import.meta.main) {
  const { flags, paths } = splitArgs(Deno.args)
  const dryRun = flags.includes(`--no-run`)
  const { flags: related, note } = paths.length ? { flags: [], note: `` } : await relatedFlags()
  if (dryRun) console.log(`test:integration: dry run (--no-run)`)
  else if (note) console.log(`test:integration: ${note}`)
  const { code, output } = await runGroup(
    integrationArgs(Deno.args, related),
    related.length ? `related` : `integration`,
  )
  if (related.length && !dryRun) {
    const total = (await testFiles()).filter((file) => file.startsWith(`${FOLDER}/`)).length
    console.log(filesLine(`test:integration`, filesRun(output), total))
  }
  Deno.exit(code)
}
