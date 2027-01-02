/**
 * The REST shortage as the rest of the engine sees it (docs/queue-dispatch.md, "When GitHub's
 * requests run out"): the dispatcher keeps it in one `tick_push_marks` row, which Now and the
 * transcript import read, and sends one push per outage.
 *
 * @module
 */
import type postgres from "postgres"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { type Pusher, PushKind } from "@server/engine-pushes/+lib.ts"
import { failureCategory } from "./failure.ts"
import {
  GITHUB_REST_KEY,
  type KeptShortage,
  PAUSE_MAX_MS,
  readGithubShortage,
  type RestShortage,
} from "./github-rest.ts"
import { localTime } from "./standstill.ts"
import { type PushMarks, sqlMarks } from "./trouble-pushes.ts"

/** What starts every line this step logs. */
const LOG = `github-outage:`
/** How long after a push that did not go out the next one is tried. */
const RETRY_MS = 5 * 60_000

/**
 * One poll's work, for the dispatcher to call on every poll: keeps the shortage `shortage` answers,
 * tells open pages when it changes or ends, and pushes once while the allowance is used up. A
 * guessed reset is never named, and is pushed only once the refusals last. A restart goes on with
 * the kept one. Fails open: an error is one line, and the next poll tries again.
 */
export function githubOutage(deps: {
  shortage(): RestShortage | null
  marks: PushMarks
  /** Tells open pages to read again. */
  announce(): Promise<void>
  push: Pusher
  now(): Date
  log(text: string): void
}): () => Promise<void> {
  const { marks } = deps
  /** What the row holds; `undefined` until it was read. */
  let kept: KeptShortage | null | undefined
  let quietUntil = -Infinity

  const save = async (next: KeptShortage) => {
    await marks.set(GITHUB_REST_KEY, JSON.stringify(next))
    kept = next
  }

  const poll = async () => {
    const now = deps.now()
    if (kept === undefined) kept = await readGithubShortage(marks, now)
    if (kept && kept.reset <= now.getTime()) {
      await marks.clear(GITHUB_REST_KEY)
      kept = null
      await deps.announce()
    }
    const seen = deps.shortage()
    if (seen) {
      // A guessed pause is kept past its end, so the next refusal finds what was already told.
      const reset = seen.guessed ? seen.reset + PAUSE_MAX_MS : seen.reset
      // Headers gave the reset of an outage only guessed so far.
      const learned = kept?.guessed && seen.usedUp && !seen.guessed
      // A used-up allowance ends at its own reset, not at a low mark's.
      const own = learned || (seen.usedUp && !kept?.usedUp)
      // A low mark must not stretch a guessed outage to its own reset.
      const later = reset > (kept?.reset ?? 0) && (seen.usedUp || !kept?.guessed)
      if (!kept || own || later) {
        await save({
          reset: own ? reset : Math.max(reset, kept?.reset ?? 0),
          usedUp: seen.usedUp || (kept?.usedUp ?? false),
          pushed: kept?.pushed ?? false,
          guessed: seen.usedUp ? seen.guessed : kept?.guessed,
          lasting: seen.lasting || kept?.lasting,
        })
        await deps.announce()
      }
    }
    if (!kept?.usedUp || kept.pushed || (kept.guessed && !kept.lasting)) return
    if (now.getTime() < quietUntil) return
    quietUntil = now.getTime() + RETRY_MS
    const until = kept.guessed ? null : localTime(new Date(kept.reset), now)
    const outcome = await deps.push({
      kind: PushKind.Notice,
      title: `Engine: GitHub requests used up${until ? ` until ${until}` : ``}`,
      body: [
        `This GitHub account has used its requests for the hour, so no pull request merges ` +
        `until ${until ?? `GitHub takes them again`}.`,
        `The engine goes on by itself then. This is sent once per outage.`,
      ].join(`\n`),
    }, null)
    deps.log(`${LOG} push: ${outcome.detail}`)
    if (outcome.sent) await save({ ...kept, pushed: true })
  }
  return () => poll().catch((error) => deps.log(`${LOG} failed: ${failureCategory(error)}`))
}

/** {@link githubOutage} on this host's Postgres. */
export const hostGithubOutage = (
  sql: postgres.Sql,
  deps: Pick<Parameters<typeof githubOutage>[0], `shortage` | `push` | `now` | `log`>,
) => githubOutage({ ...deps, marks: sqlMarks(sql), announce: () => announceEngineChange(sql, 1) })
