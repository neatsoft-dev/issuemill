import type postgres from "postgres"

/**
 * Runs `step` while `write` holds its row locks uncommitted, and commits `write` once `step` waits
 * for it, so `step` read the rows as they were before. Answers what `step` did; fails when `step`
 * never waits.
 */
export async function landsFirst<T>(
  sql: postgres.Sql,
  write: (tx: postgres.TransactionSql) => Promise<unknown>,
  step: () => Promise<T>,
): Promise<T> {
  const { running } = await sql.begin(async (tx) => {
    await write(tx)
    const [{ pid }] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    const running = step()
    running.catch(() => {}) // Awaited below; a throw here must not end the process.
    const deadline = Date.now() + 5000
    // Only this test's own connections count: another file's `CREATE INDEX CONCURRENTLY` waits for
    // every open transaction, this one too.
    while (
      (await sql`SELECT 1 FROM pg_stat_activity
        WHERE application_name = current_setting('application_name')
          AND ${pid}::int = ANY(pg_blocking_pids(pid))`).length === 0
    ) {
      if (Date.now() > deadline) throw new Error(`the step never waited for the write`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    return { running }
  }) as { running: Promise<T> }
  return await running
}

/** Undoes an answer as `undoAnswer` does, on a transaction the caller keeps open. */
export const undo = (tx: postgres.TransactionSql, answerId: string) =>
  tx`UPDATE ask_answers SET undone_at = now() WHERE id = ${answerId}`
