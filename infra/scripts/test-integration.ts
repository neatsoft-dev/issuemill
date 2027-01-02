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
 * Exits with the first nonzero group status, or zero if all groups passed.
 */
import { filesLine, filesRun, relatedFlags, runGroup, splitArgs, testFiles } from "./test.ts"

/** What the tests read from disk; each is in `RUN_ALL`, so a change to it runs every test. */
export const READS = [
  `libs/server/db/migrations`,
  `libs/server/engine-lessons/retro-brief.md`,
  `infra/backup/end-access.sql`,
  `libs/server/blog/seed-posts`,
]

const FOLDER = `tests/integration`
const GROUP_SIZE = 50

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

/** Return the last non-empty `--shard` value passed to `deno test`, if any. */
function shardOf(flags: string[]): string | undefined {
  let shard: string | undefined
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i]
    if (flag.startsWith(`--shard=`)) {
      shard = flag.slice(`--shard=`.length).trim() || undefined
    } else if (flag === `--shard`) {
      shard = i + 1 < flags.length ? flags[++i].trim() || undefined : undefined
    }
  }
  return shard
}

/** Run the selected tests and return the task's exit code. */
export async function runIntegration(
  args: string[],
  related: string[],
  files = testFiles,
  run = runGroup,
) {
  const { flags, dryRun } = splitArgs(args)
  const inventory = async () => (await files()).filter((file) => file.startsWith(`${FOLDER}/`))
  // Only split plain full runs. Filters, reports and other flags can span the whole selection.
  if (!related.length && args.every((arg) => arg === `--parallel` || arg === `--no-check`)) {
    const tests = await inventory()
    if (!tests.length) throw new Error(`No test files in ${FOLDER}`)
    let status = 0
    let failed = 0
    for (let i = 0; i < tests.length; i += GROUP_SIZE) {
      const group = tests.slice(i, i + GROUP_SIZE)
      const { code } = await run(integrationArgs([...args, ...group]), `integration`)
      if (code) {
        failed++
        console.error(`test:integration: exit ${code} for ${group.join(` `)}`)
        status ||= code
      }
    }
    const passed = Math.ceil(tests.length / GROUP_SIZE) - failed
    const summary = `Integration: ${passed} groups passed, ${failed} failed`
    if (failed) console.error(summary)
    else console.log(summary)
    return status
  }
  const { code, output } = await run(
    integrationArgs(args, related),
    related.length ? `related` : `integration`,
  )
  if (related.length && !dryRun) {
    const total = (await inventory()).length
    const ran = filesRun(output)
    const shard = shardOf(flags)
    console.log(
      shard
        ? `test:integration: ${ran} of ${total} test files ran (shard ${shard})`
        : filesLine(`test:integration`, ran, total),
    )
  }
  return code
}

if (import.meta.main) {
  const { paths, dryRun } = splitArgs(Deno.args)
  const { flags: related, note } = paths.length ? { flags: [], note: `` } : await relatedFlags()
  if (dryRun) console.log(`test:integration: dry run (--no-run)`)
  else if (note) console.log(`test:integration: ${note}`)
  Deno.exit(await runIntegration(Deno.args, related))
}
