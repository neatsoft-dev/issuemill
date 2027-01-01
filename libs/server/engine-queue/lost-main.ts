/**
 * Notices a commit on a default branch that never got a build, because GitHub's push message to
 * Woodpecker was lost, and has GitHub send that message again. The build it starts is an ordinary
 * push build, so everything that reads main's checks counts it.
 */
import type { CiPipelines } from "./ci-flake.ts"
import { type GitHub, type MainCommit, Redelivered } from "./github.ts"
import { PUSH_CONTEXT } from "./live-red-main.ts"
import { RedAct, type RedHeads } from "./merge-green.ts"

/** How old main's newest commit is before a missing build counts as lost: 15 minutes. */
export const LOST_MAIN_AFTER_MS = 15 * 60_000

/** What {@link recoverLostMain} needs. */
export interface LostMainDeps {
  github: Pick<GitHub, `redeliverMain`>
  /** `null` on a host without Woodpecker: nothing is recovered. */
  ci: Pick<CiPipelines, `hasPush`> | null
  /** Remembers a commit whose push was looked for, so it is resent once, also after a restart. */
  redHeads: Pick<RedHeads, `has` | `claim`>
  /** Now, in epoch milliseconds. */
  now(): number
  log(line: string): void
}

/**
 * Resends the push of the newest of `commits`, the default branch of `repo` newest first, when no
 * push build reported on it for {@link LOST_MAIN_AFTER_MS}. Only a repository whose earlier commits
 * have push builds is looked at. Woodpecker is asked first: a build it has is only late, and while
 * it does not answer, nothing is sent. Each commit is resent once; a commit without a failed
 * delivery, such as one whose files start no build, is not looked at again. Throws when GitHub
 * cannot be read, and the next pass looks again.
 */
export async function recoverLostMain(
  repo: string,
  commits: readonly MainCommit[],
  deps: LostMainDeps,
): Promise<void> {
  const [tip, ...older] = commits
  const built = (commit: MainCommit) =>
    commit.contexts.some(({ context }) => context.startsWith(PUSH_CONTEXT))
  if (!deps.ci || !tip?.committedAt || built(tip) || !older.some(built)) return
  // An unreadable date gives no age, which is not old enough.
  if (!(deps.now() - Date.parse(tip.committedAt) >= LOST_MAIN_AFTER_MS)) return
  const key = `${repo}#main`
  if (await deps.redHeads.has(key, tip.oid, RedAct.Redelivered)) return
  if (await deps.ci.hasPush(repo, tip.oid) !== false) return
  const at = `main of ${repo} has no build at ${tip.oid.slice(0, 7)}`
  const sent = await deps.github.redeliverMain(repo, tip.oid)
  // Remembered only once GitHub answered, so an engine stopped before that looks again. One stopped
  // in between finds the build this push started, and sends nothing.
  if (sent.kind !== Redelivered.Refused) {
    await deps.redHeads.claim(key, tip.oid, RedAct.Redelivered, key)
  }
  deps.log(
    sent.kind === Redelivered.Sent
      ? `${at}: its lost push was sent again (delivery ${sent.delivery})`
      : `${at}: ${sent.why}`,
  )
}
