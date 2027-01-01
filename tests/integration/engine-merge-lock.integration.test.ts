import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { withMergeLocks } from "@server/engine-queue/merge-lock.ts"

/**
 * The merge passes' repository locks on a real Postgres. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and
 * `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping. It
 * reads and writes no table: advisory locks alone, on repository names of its own.
 */

const run = `merge-lock-${Date.now()}`
const REPO = `acme/${run}-a`
const OTHER = `acme/${run}-b`

const connect = () => postgres({ ...buildPostgresOptions(requireDbConnection()), max: 1 })

/** The dispatcher's pool of one and a second process's connection, both closed after `body`. */
async function withPools(body: (pool: postgres.Sql, other: postgres.Sql) => Promise<void>) {
  const pool = connect()
  const other = connect()
  try {
    await body(pool, other)
  } finally {
    await Promise.all([pool.end({ timeout: 5 }), other.end({ timeout: 5 })])
  }
}

/** Whether another process could take `repo`'s lock now. */
async function free(other: postgres.Sql, repo: string): Promise<boolean> {
  const key = `queue-batch:${repo}`
  const [row] = await other`SELECT pg_try_advisory_lock(hashtextextended(${key},0)) AS won`
  if (row.won) await other`SELECT pg_advisory_unlock(hashtextextended(${key},0))`
  return row.won
}

/** A merge of `repo` that has started and runs until `end`. */
async function merging(pool: postgres.Sql, repo: string) {
  const started = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  const pass = withMergeLocks(pool, (locked) =>
    locked(repo, () => {
      started.resolve()
      return done.promise
    }))
  await Promise.race([started.promise, pass])
  return { pass, end: () => (done.resolve(), pass) }
}

/** Whether a pass over `repo` runs its merge. */
async function merges(pool: postgres.Sql, repo: string): Promise<boolean> {
  let ran = false
  await withMergeLocks(pool, (locked) =>
    locked(repo, () => {
      ran = true
      return Promise.resolve()
    }))
  return ran
}

Deno.test(`passes for two repositories merge at once on one session`, async () => {
  await withPools(async (pool, other) => {
    const first = await merging(pool, REPO)
    const second = await merging(pool, OTHER)
    expect([await free(other, REPO), await free(other, OTHER)]).toEqual([false, false])
    await first.end()
    // The session stays reserved for the second, which still holds its lock on it.
    expect([await free(other, REPO), await free(other, OTHER)]).toEqual([true, false])
    expect(await merges(pool, REPO)).toBe(true)
    await second.end()
    expect(await free(other, OTHER)).toBe(true)
    // Released: the pool's one connection serves a plain query again.
    expect(await pool`SELECT 1 AS one`).toHaveLength(1)
  })
})

Deno.test(`a second pass of one process leaves a repository being merged alone`, async () => {
  await withPools(async (pool, other) => {
    const first = await merging(pool, REPO)
    expect(await merges(pool, REPO)).toBe(false)
    expect(await free(other, REPO)).toBe(false)
    await first.end()
    expect(await merges(pool, REPO)).toBe(true)
  })
})

Deno.test(`a repository another process holds is merged once that one lets go`, async () => {
  await withPools(async (pool, other) => {
    const key = `queue-batch:${REPO}`
    await other`SELECT pg_advisory_lock(hashtextextended(${key},0))`
    expect(await merges(pool, REPO)).toBe(false)
    await other`SELECT pg_advisory_unlock(hashtextextended(${key},0))`
    expect(await merges(pool, REPO)).toBe(true)
  })
})

Deno.test(`a merge that throws gives its repository back`, async () => {
  await withPools(async (pool, other) => {
    await expect(
      withMergeLocks(
        pool,
        (locked) => locked(REPO, () => Promise.reject(new Error(`merge broke`))),
      ),
    )
      .rejects.toThrow(`merge broke`)
    expect(await free(other, REPO)).toBe(true)
    expect(await merges(pool, REPO)).toBe(true)
  })
})

Deno.test(`a failed reserve does not stop the next pass`, async () => {
  await withPools(async (pool) => {
    let fail = true
    const flaky = {
      reserve: () => fail ? Promise.reject(new Error(`no connection`)) : pool.reserve(),
    }
    const both = [merges(flaky as postgres.Sql, REPO), merges(flaky as postgres.Sql, OTHER)]
    for (const pass of both) await expect(pass).rejects.toThrow(`no connection`)
    fail = false
    expect(await merges(flaky as postgres.Sql, REPO)).toBe(true)
  })
})

Deno.test(`a lost session fails its pass, and later passes get a new one`, async () => {
  await withPools(async (pool, other) => {
    const first = await merging(pool, REPO)
    const failed = expect(first.pass).rejects.toThrow()
    // The session holding this test's own key: other files' locks on the shared server stay.
    const [{ pid }] = await other`
      SELECT pid FROM pg_locks
      WHERE locktype = 'advisory' AND granted AND objsubid = 1
        AND ((classid::bigint << 32) | objid::bigint)
          = hashtextextended(${`queue-batch:${REPO}`},0)`
    await other`SELECT pg_terminate_backend(${pid}, 5000)`
    // A second pass on the lost session fails and retires it while the first still holds it.
    await expect(merges(pool, OTHER)).rejects.toThrow()
    expect(await merges(pool, OTHER)).toBe(true)
    first.end().catch(() => {})
    await failed
    expect(await merges(pool, REPO)).toBe(true)
    expect(await free(other, REPO)).toBe(true)
  })
})
