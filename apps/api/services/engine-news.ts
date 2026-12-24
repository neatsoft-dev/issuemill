import type postgres from "postgres"
import { ADMIN_MIN_ROLE } from "@domain/identity"
import { listenForEngineChanges } from "@server/engine-mirror/change-notify.ts"
import type { FreshCache } from "@server/engine-overview/fresh-cache.ts"
import type { Realtime } from "./realtime.ts"

/** The part of {@link Realtime} the engine listener calls. */
export type EngineNewsTarget = Pick<Realtime, "notifyEngineChange">

/** The API's kept pages, which news of a change discards. */
export interface KeptPages {
  overview: Pick<FreshCache<unknown>, `invalidate`>
  projects: Pick<FreshCache<unknown>, `invalidate`>
}

/** The ids of the people who may read the engine: operators and above, not blocked or deleted. */
export async function engineReaders(sql: postgres.Sql): Promise<number[]> {
  const rows = await sql<{ id: number }[]>`
    SELECT id FROM users
    WHERE role >= ${ADMIN_MIN_ROLE} AND deleted_at IS NULL AND blocked_at IS NULL`
  return rows.map((row) => Number(row.id))
}

/**
 * Batch notices for one second from the first write or subscription. A write during a flush
 * needs another pass because this one may already have discarded the pages and sent its hint.
 * A flush discards every kept overview and project page before the hint, and reads none: the
 * first page that asks reads anew.
 */
export async function listenForEngineNews(
  listenSql: postgres.Sql,
  readers: () => Promise<number[]>,
  realtime: EngineNewsTarget,
  log: (...data: unknown[]) => void,
  { overview, projects }: KeptPages,
): Promise<() => Promise<void>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let pending = false
  let stopped = false

  function schedule() {
    if (stopped) return
    pending = true
    if (!running && timer === undefined) timer = setTimeout(flush, 1000)
  }

  async function flush() {
    timer = undefined
    running = true
    pending = false
    try {
      overview.invalidate()
      projects.invalidate()
      const ids = await readers()
      if (stopped) return
      realtime.notifyEngineChange(ids)
    } catch (error) {
      log(`error: cannot push the engine change`, error)
      pending = true
    } finally {
      running = false
      if (pending) schedule()
    }
  }

  function cancel() {
    stopped = true
    clearTimeout(timer)
  }

  try {
    const unlisten = await listenForEngineChanges(listenSql, {
      onChange: schedule,
      onListen: schedule,
    })
    return () => {
      cancel()
      return unlisten()
    }
  } catch (error) {
    cancel()
    throw error
  }
}
