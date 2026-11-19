/**
 * The writer of `engine_usage`, the reading a pass with a live project stops on
 * (docs/engine-queue.md, "What it reads"). The dispatcher runs `claude -p /usage` on its polls; the
 * tick never does.
 *
 * @module
 */
import type postgres from "postgres"
import type { Exec } from "./github.ts"
import type { Usage } from "./mirror.ts"
import { liveProjects } from "./store.ts"

/** How often usage is read, as the old engine reads it. */
export const USAGE_READ_EVERY_MS = 6 * 60_000
/** How long one read may take before it is killed. */
export const USAGE_READ_TIMEOUT_MS = 60_000

const USAGE_COMMAND = [`claude`, `-p`, `/usage`, `--no-session-persistence`]
const SESSION_LINE = /^Current session: (\d{1,3})% used/m
const WEEKLY_LINE = /^Current week \(all models\): (\d{1,3})% used/m

/** The usage in the output of `claude -p /usage`, or `null` unless both lines are there. */
export function parseUsage(text: string): Usage | null {
  const session = SESSION_LINE.exec(text)
  const weekly = WEEKLY_LINE.exec(text)
  return session && weekly ? { session: Number(session[1]), weekly: Number(weekly[1]) } : null
}

/** Reads usage through `run`; `null` when the command fails or prints no usage. */
export async function readUsage(run: Exec): Promise<Usage | null> {
  const result = await run(USAGE_COMMAND, { signal: AbortSignal.timeout(USAGE_READ_TIMEOUT_MS) })
  return result.success ? parseUsage(result.stdout) : null
}

/** What the refresher needs from the database. */
export interface UsageStore {
  /** Whether a project is off shadow mode. */
  live(): Promise<boolean>
  /** When the stored reading was taken, or `null` without one. */
  readAt(): Promise<Date | null>
  /** Stores `usage` as the one reading. */
  save(usage: Usage, readAt: Date): Promise<void>
}

/** The {@link UsageStore} on `sql`. */
export function usageStore(sql: postgres.Sql): UsageStore {
  return {
    live: async () => (await liveProjects(sql)).size > 0,
    readAt: async () => {
      const [row] = await sql<{ read_at: Date }[]>`SELECT read_at FROM engine_usage`
      return row?.read_at ?? null
    },
    save: async ({ session, weekly }, readAt) => {
      await sql`
        INSERT INTO engine_usage (session, weekly, read_at)
        VALUES (${session}, ${weekly}, ${readAt})
        ON CONFLICT (id) DO UPDATE
          SET session = excluded.session, weekly = excluded.weekly, read_at = excluded.read_at`
    },
  }
}

/** What {@link usageRefresher} runs on. */
export interface UsageRefresherDeps {
  run: Exec
  store: UsageStore
  now(): Date
}

/**
 * A function to call on every poll. While a project is live it reads usage and stores the reading,
 * at most once per {@link USAGE_READ_EVERY_MS}: the last attempt is remembered, failed ones too, and
 * a stored reading younger than that spares a restarted process the call. A time ahead of the clock
 * counts as old. Rejects when the read or the database fails, and then stores nothing new.
 */
export function usageRefresher(deps: UsageRefresherDeps): () => Promise<void> {
  let lastAttempt: Date | null = null
  const recent = (at: Date) => {
    const age = deps.now().getTime() - at.getTime()
    return age >= 0 && age < USAGE_READ_EVERY_MS
  }
  return async () => {
    if (lastAttempt && recent(lastAttempt)) return
    if (!await deps.store.live()) return
    const readAt = await deps.store.readAt()
    if (readAt && recent(readAt)) return
    lastAttempt = deps.now()
    const usage = await readUsage(deps.run)
    if (!usage) throw new Error(`claude -p /usage failed or printed no usage`)
    await deps.store.save(usage, deps.now())
  }
}
