import { expect } from "@std/expect"

/**
 * The scripts that may build a pool of their own: `db-migrate.ts` runs in a container, and
 * `seed-data.ts` only in development. Every other host script takes `createHostSql`.
 */
const OWN_POOL = [`infra/scripts/db-migrate.ts`, `infra/scripts/seed-data.ts`]

/** The host scripts whose pass holds a lock on a connection of its own while it queries. */
const LOCKING = [
  `infra/scripts/engine-direction-review.ts`,
  `infra/scripts/engine-dispatch.ts`,
  `infra/scripts/engine-docs.ts`,
  `infra/scripts/engine-import.ts`,
  `infra/scripts/engine-retro.ts`,
  `infra/scripts/engine-review.ts`,
  `infra/scripts/engine-tick.ts`,
]

/** The non-test scripts in infra/scripts, tracked or not, whose text matches `pattern`. */
async function scriptsMatching(pattern: string): Promise<string[]> {
  const { code, stdout, stderr } = await new Deno.Command(`git`, {
    args: [`grep`, `--untracked`, `-l`, `-F`, pattern, `--`, `infra/scripts/*.ts`],
  }).output()
  // git grep exits 1 when nothing matches, 2 or more on an error.
  if (code > 1) throw new Error(new TextDecoder().decode(stderr))
  return new TextDecoder().decode(stdout).split(`\n`)
    .filter((path) => path && !path.endsWith(`.test.ts`))
    .sort()
}

Deno.test(`every host script opens its Postgres pool through createHostSql`, async () => {
  const own = await scriptsMatching(`createSqlFromEnv(`)
  const offenders = own.filter((path) => !OWN_POOL.includes(path))
  expect(offenders, `call createHostSql instead of createSqlFromEnv in: ${offenders}`).toEqual([])
  expect(await scriptsMatching(`createHostSql(`)).toContain(`infra/scripts/engine-run.ts`)
})

Deno.test(`only the scripts that hold a lock connection get a second connection`, async () => {
  expect(await scriptsMatching(`, HOST_LOCK_POOL_MAX)`)).toEqual(LOCKING)
})
