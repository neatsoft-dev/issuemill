/**
 * The repository locks of the merge passes (docs/queue-merge.md): all passes of one process share
 * one reserved connection of the `mergeLocks` pool, whose size is 1. It stays reserved while any
 * pass uses it, since postgres.js recycles an unreserved connection by age, which drops its locks.
 */
import type postgres from "postgres"

type Pool = Pick<postgres.Sql, `reserve`>

interface Session {
  users: number
  reserved: Promise<postgres.ReservedSql>
}

interface Holder {
  /** Where new passes join; a session whose query failed is not here any more. */
  session?: Session
  /** Postgres grants one session the same advisory lock twice, so the process records its own. */
  merging: Set<string>
}

const holders = new WeakMap<Pool, Holder>()

/** Runs `work` while nobody else merges `repo`, else leaves the repository alone. */
export type Locked = (repo: string, work: () => Promise<void>) => Promise<void>

/**
 * Runs `pass` with a {@link Locked} on the pool's shared session, reserved by the first pass and
 * released by the last. After a failed lock query, later passes reserve a session of their own.
 * Throws when none can be reserved.
 */
export async function withMergeLocks(
  pool: Pool,
  pass: (locked: Locked) => Promise<void>,
): Promise<void> {
  const holder = holders.get(pool) ?? { merging: new Set<string>() }
  holders.set(pool, holder)
  const session = holder.session ??= { users: 0, reserved: pool.reserve() }
  const retire = () => {
    if (holder.session === session) holder.session = undefined
  }
  session.users++
  let lock: postgres.ReservedSql | undefined
  try {
    const reserved = lock = await session.reserved
    const query = async <T>(run: PromiseLike<T>): Promise<T> => {
      try {
        return await run
      } catch (error) {
        retire()
        throw error
      }
    }
    await pass(async (repo, work) => {
      if (holder.merging.has(repo)) return
      holder.merging.add(repo)
      try {
        // Keep the same lock key as dispatchers still finishing a pass during the update.
        const key = `queue-batch:${repo}`
        const [row] = await query(
          reserved`SELECT pg_try_advisory_lock(hashtextextended(${key},0)) AS won`,
        )
        if (!row.won) return
        try {
          await work()
        } finally {
          await query(reserved`SELECT pg_advisory_unlock(hashtextextended(${key},0))`)
        }
      } finally {
        holder.merging.delete(repo)
      }
    })
  } finally {
    if (--session.users === 0) {
      retire()
      lock?.release()
    }
  }
}
