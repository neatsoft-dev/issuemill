/**
 * `sendPush`: the one way the engine sends a push (docs/engine-pushes.md). It holds back good news
 * past {@link GOOD_PER_DAY} an engine day, delivers the push and records it when ntfy took it.
 * Fails open: it never throws, so a push can never keep a run from closing.
 *
 * @module
 */
import type postgres from "postgres"
import { sha256Hex } from "@spy4x/platform/tokens"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { deliver, type DeliverDeps } from "./deliver.ts"
import type { SlackPushes } from "./slack.ts"
import { GOOD_PER_DAY, type Push, PushKind, type PushOutcome } from "./push.ts"
import { goodSent, noticeSent, recordPush } from "./store.ts"

/** What sending and recording need. */
export interface PushDeps extends Omit<DeliverDeps, `slack`> {
  /** Notices already hold the host's one connection. Look up channels on it. */
  slack?: (sql: postgres.Sql | postgres.TransactionSql) => SlackPushes
  sql: postgres.Sql
  now(): Date
}

/** Sends a push to the engine's topic; the port the run lifecycle and `engine:push` take. */
export type Pusher = (push: Push, runId: string | null, askId?: string) => Promise<PushOutcome>

/** Sends `push`, about run `runId` when given, and answers what came of it. */
export async function sendPush(
  deps: PushDeps,
  push: Push,
  runId: string | null,
): Promise<PushOutcome> {
  let sentDetail = ``
  try {
    if (push.kind === PushKind.Notice) {
      const hash = await sha256Hex(push.title)
      return await deps.sql.begin(async (tx) => {
        if (await noticeSent(tx, hash, deps.now)) {
          return { sent: false, detail: `held: this notice already went out today` }
        }
        return await send(tx, hash)
      })
    }
    if (push.kind === PushKind.Good) {
      const { start, end } = localDayBounds(deps.now())
      if (await goodSent(deps.sql, start, end) >= GOOD_PER_DAY) {
        return { sent: false, detail: `held: ${GOOD_PER_DAY} good-news pushes went out today` }
      }
    }
    return await send(deps.sql, null)
  } catch (error) {
    const message = (error as Error).message
    if (sentDetail) return { sent: true, detail: `${sentDetail}, not recorded: ${message}` }
    return { sent: false, detail: `the push failed: ${message}` }
  }

  /** Remember delivery even if the insert or its transaction later fails. */
  async function send(
    sql: postgres.Sql | postgres.TransactionSql,
    noticeTitleHash: string | null,
  ): Promise<PushOutcome> {
    const delivery = await deliver({ ...deps, slack: deps.slack?.(sql) }, push)
    if (!delivery.sent) return { sent: false, detail: delivery.reason }
    // Not live is the test topic on the owner's instances, and the person's own on a fresh install.
    const topic = delivery.live ? `the live topic` : `ENGINE_NTFY_TOPIC`
    sentDetail = `sent to ${topic}${delivery.heldBack ? `, text held back` : ``}`
    await recordPush(sql, {
      at: deps.now(),
      kind: push.kind,
      title: delivery.title,
      runId,
      live: delivery.live,
      noticeTitleHash,
    })
    return { sent: true, detail: sentDetail }
  }
}

/** {@link sendPush} bound to its deps. */
export function pusher(deps: PushDeps): Pusher {
  return (push, runId, askId) => sendPush({ ...deps, askId }, push, runId)
}
