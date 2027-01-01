/**
 * The outage push (docs/queue-pushes.md, "Trouble pushes"): one urgent push when no tick has
 * committed for {@link OUTAGE_MS}. A failed tick has no decisions, so the dispatcher's loop and
 * its passes tell this module of each good and each failed one. The last good tick is read from
 * `tick_passes` and the push is marked in `tick_push_marks`, so a restart neither forgets an
 * outage nor pushes it twice. Fails open: a database error is one line, and the rule goes on with
 * what memory knows.
 *
 * @module
 */
import type postgres from "postgres"
import { type Pusher, PushKind } from "@server/engine-pushes/+lib.ts"
import { failureCategory } from "./failure.ts"
import { localTime } from "./standstill.ts"
import { type PushMarks, sqlMarks } from "./trouble-pushes.ts"

/** What starts every line this step logs. */
const LOG = `tick-outage:`
/** The mark of the outage push: when it last went out, an ISO time. */
export const NO_TICK_KEY = `no_tick`
/** How long no tick may commit before the push: an hour. */
const OUTAGE_MS = 60 * 60_000
/** How long ticks must have kept failing before the push, so one after a restart is not enough. */
const STREAK_MS = 10 * 60_000
/** Failures further apart than this are no streak: the machine slept. */
const GAP_MS = 30 * 60_000
/** Once a push is due, how often the database is asked and the push tried. */
const RETRY_MS = 5 * 60_000

/** What the dispatcher tells of its ticks. */
export interface TickOutage {
  /** A tick committed. */
  good(): void
  /** A tick, a pass or a signals read failed with this safe cause. Never throws. */
  failed(cause: string): Promise<void>
}

/**
 * The outage rule. A push goes out once the last good tick is {@link OUTAGE_MS} old and ticks have
 * failed for {@link STREAK_MS}; with no good tick known, the time of this call counts as one. One
 * push per outage: it counts as sent while it is later than the last good tick. One that did not go
 * out, or whose mark was not stored, is tried again at a later failure.
 */
export function tickOutage(deps: {
  /** When the newest committed tick started, or `null` when there is none. */
  lastTick(): Promise<Date | null>
  marks: Pick<PushMarks, `get` | `set`>
  push: Pusher
  now(): Date
  log(text: string): void
}): TickOutage {
  const { marks, log } = deps
  const time = () => deps.now().getTime()
  const started = time()
  let lastGood: number | null = null
  let streak: { since: number; latest: number } | null = null
  /** When the push went out, and whether its mark is stored. */
  let pushed = { at: -Infinity, stored: true }
  let busy = false
  let quietUntil = -Infinity

  const failedTo = (what: string) => (error: unknown) => {
    log(`${LOG} ${what}: ${failureCategory(error)}`)
    return null
  }
  const goodAt = () => lastGood ?? started
  const due = (now: number) =>
    streak !== null && now - streak.since >= STREAK_MS && now - goodAt() >= OUTAGE_MS

  const check = async (now: number, cause: string) => {
    const read = await deps.lastTick().catch(failedTo(`last good tick not read`))
    if (read) lastGood = Math.max(lastGood ?? -Infinity, read.getTime())
    if (!due(now)) return
    if (pushed.at <= goodAt()) {
      const mark = await marks.get(NO_TICK_KEY).catch(failedTo(`mark not read`))
      const at = Date.parse(mark ?? ``)
      // A mark no push can have left, one of the future, holds nothing back.
      if (at > goodAt() && at <= now) pushed = { at, stored: true }
    }
    // A tick may have committed while the database answered.
    if (!due(now)) return
    if (pushed.at <= goodAt()) {
      const outcome = await deps.push({
        kind: PushKind.Urgent,
        title: `Engine: no pass works`,
        body: [
          `No pass has finished since ${localTime(new Date(goodAt()), new Date(now))}, so the ` +
          `engine starts nothing.`,
          `Last cause: ${cause}`,
          `To read why, run: journalctl --user -u issuemill-engine-dispatcher`,
          `This is sent once, until a pass finishes.`,
        ].join(`\n`),
      }, null)
      log(`${LOG} push: ${outcome.detail}`)
      if (!outcome.sent) return
      pushed = { at: now, stored: false }
    }
    pushed.stored ||= await marks.set(NO_TICK_KEY, new Date(pushed.at).toISOString())
      .then(() => true).catch(failedTo(`mark not stored`)) ?? false
  }

  return {
    good() {
      lastGood = time()
      streak = null
    },
    async failed(cause) {
      const now = time()
      if (!streak || now - streak.latest > GAP_MS) streak = { since: now, latest: now }
      streak.latest = now
      // With no good tick in memory, the database may know one older than this process.
      const early = now - streak.since < STREAK_MS ||
        (lastGood !== null && now - lastGood < OUTAGE_MS)
      if (early || busy || now < quietUntil) return
      busy = true
      try {
        await check(now, cause)
      } catch (error) {
        failedTo(`check failed`)(error)
      } finally {
        busy = false
      }
      quietUntil = now + RETRY_MS
    },
  }
}

/** {@link tickOutage} on this host's Postgres. */
export function hostTickOutage(
  sql: postgres.Sql,
  push: Pusher,
  now: () => Date,
  log: (text: string) => void,
): TickOutage {
  return tickOutage({
    lastTick: async () =>
      (await sql<{ at: Date | null }[]>`SELECT max(started_at) AS at FROM tick_passes`)[0].at,
    marks: sqlMarks(sql),
    push,
    now,
    log,
  })
}
