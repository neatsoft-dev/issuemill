import type postgres from "postgres"
import { ADMIN_MIN_ROLE } from "@domain/identity"
import { listenForEngineChanges } from "@server/engine-mirror/change-notify.ts"
import type { Realtime } from "./realtime.ts"

/** The part of {@link Realtime} the engine listener calls. */
export type EngineNewsTarget = Pick<Realtime, "notifyEngineChange">

/** The ids of the people who may read the engine: operators and above, not blocked or deleted. */
export async function engineReaders(sql: postgres.Sql): Promise<number[]> {
  const rows = await sql<{ id: number }[]>`
    SELECT id FROM users
    WHERE role >= ${ADMIN_MIN_ROLE} AND deleted_at IS NULL AND blocked_at IS NULL`
  return rows.map((row) => Number(row.id))
}

/**
 * Turns a mirror pass that changed rows into a hint on every operator's sockets, and returns a
 * function that stops listening. The hint carries no data: an open dashboard reads the overview
 * over REST. The same hint goes out each time the channel is subscribed again, since a change may
 * have been missed while the connection was down. `outdated` runs first, so a page that reads on
 * the hint never gets an answer from before the change. The API calls it once at start-up.
 */
export async function listenForEngineNews(
  listenSql: postgres.Sql,
  readers: () => Promise<number[]>,
  realtime: EngineNewsTarget,
  log: (...data: unknown[]) => void,
  outdated: () => void = () => {},
): Promise<() => Promise<void>> {
  const tell = () => {
    outdated()
    readers().then((ids) => realtime.notifyEngineChange(ids)).catch((error) =>
      log(`error: cannot push the engine change`, error)
    )
  }
  return await listenForEngineChanges(listenSql, { onChange: tell, onListen: tell })
}
