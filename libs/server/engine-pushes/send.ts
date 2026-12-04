/**
 * `sendPush`: the one way the engine sends a push (docs/engine-pushes.md). It holds back good news
 * past {@link GOOD_PER_DAY} an engine day, delivers the push and records it when ntfy took it.
 * Fails open: it never throws, so a push can never keep a run from closing.
 *
 * @module
 */
import type postgres from "postgres"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { deliver, type DeliverDeps } from "./deliver.ts"
import { GOOD_PER_DAY, type Push, PushKind, type PushOutcome } from "./push.ts"
import { goodSent, recordPush } from "./store.ts"

/** What sending and recording need. */
export interface PushDeps extends DeliverDeps {
  sql: postgres.Sql
  now(): Date
}

/** Sends a push to the engine's topic; the port the run lifecycle and `engine:push` take. */
export type Pusher = (push: Push, runId: string | null) => Promise<PushOutcome>

/** Sends `push`, about run `runId` when given, and answers what came of it. */
export async function sendPush(
  deps: PushDeps,
  push: Push,
  runId: string | null,
): Promise<PushOutcome> {
  try {
    if (push.kind === PushKind.Good) {
      const { start, end } = localDayBounds(deps.now())
      if (await goodSent(deps.sql, start, end) >= GOOD_PER_DAY) {
        return { sent: false, detail: `held: ${GOOD_PER_DAY} good-news pushes went out today` }
      }
    }
    const delivery = await deliver(deps, push)
    if (!delivery.sent) return { sent: false, detail: delivery.reason }
    // Not live is the test topic on the owner's instances, and the person's own on a fresh install.
    const topic = delivery.live ? `the live topic` : `ENGINE_NTFY_TOPIC`
    const detail = `sent to ${topic}${delivery.heldBack ? `, text held back` : ``}`
    const sent = {
      at: deps.now(),
      kind: push.kind,
      title: delivery.title,
      runId,
      live: delivery.live,
    }
    const recorded = await recordPush(deps.sql, sent).then(
      () => ``,
      (error) => `, not recorded: ${(error as Error).message}`,
    )
    return { sent: true, detail: `${detail}${recorded}` }
  } catch (error) {
    return { sent: false, detail: `the push failed: ${(error as Error).message}` }
  }
}

/** {@link sendPush} bound to its deps. */
export function pusher(deps: PushDeps): Pusher {
  return (push, runId) => sendPush(deps, push, runId)
}
