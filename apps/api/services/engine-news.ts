import type postgres from "postgres"
import type { CommandBus } from "@spy4x/platform/cqrs"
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

/** Discards every kept overview and project page; the next request for one reads it anew. */
export function discardKeptPages({ overview, projects }: KeptPages): void {
  overview.invalidate()
  projects.invalidate()
}

/**
 * `bus`, discarding the kept pages after each command that succeeds and before its answer, so a
 * page read right after shows what it saved. A command that throws keeps them.
 */
export function discardingPages(
  bus: Pick<CommandBus, `execute`>,
  pages: KeptPages,
): Pick<CommandBus, `execute`> {
  return {
    async execute(command) {
      const result = await bus.execute(command)
      discardKeptPages(pages)
      return result
    },
  }
}

/** The ids of the people who may read the engine: operators and above, not blocked or deleted. */
export async function engineReaders(sql: postgres.Sql): Promise<number[]> {
  const rows = await sql<{ id: number }[]>`
    SELECT id FROM users
    WHERE role >= ${ADMIN_MIN_ROLE} AND deleted_at IS NULL AND blocked_at IS NULL`
  return rows.map((row) => Number(row.id))
}

/**
 * Every write or subscription heard discards the kept overview and project pages at once. Its hint
 * waits: notices are batched for one second from the first one. A write during a flush needs
 * another pass because this one may already have sent its hint. A flush discards the pages again
 * before the hint, and reads none: the first page that asks reads anew.
 */
export async function listenForEngineNews(
  listenSql: postgres.Sql,
  readers: () => Promise<number[]>,
  realtime: EngineNewsTarget,
  log: (...data: unknown[]) => void,
  pages: KeptPages,
): Promise<() => Promise<void>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let pending = false
  let stopped = false

  function schedule() {
    if (stopped) return
    discardKeptPages(pages)
    pending = true
    if (!running && timer === undefined) timer = setTimeout(flush, 1000)
  }

  async function flush() {
    timer = undefined
    running = true
    pending = false
    try {
      discardKeptPages(pages)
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
