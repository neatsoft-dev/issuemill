/**
 * A push of the new engine (docs/engine-pushes.md): its kind, its text and what came of it. The
 * first four kinds are the old engine's.
 *
 * @module
 */

/** What a push is about. The numbers are stored in `pushes.kind`. */
export enum PushKind {
  /** Something needs the owner now: priority urgent. */
  Urgent = 1,
  /** Good news: priority default, at most {@link GOOD_PER_DAY} a day. */
  Good = 2,
  /** A new decision waits for the owner: priority default. */
  Ask = 3,
  /** A supplied digest, priority default. The daily report stays in the panel. */
  Digest = 4,
  /** A test push the owner asked for (docs/engine-pushes.md, "Test pushes"): priority default. */
  Test = 5,
  /** Decisions and warnings: priority default, once per title per engine day. */
  Notice = 6,
}

/** One push to send. */
export interface Push {
  kind: PushKind
  title: string
  body: string
}

/** What came of one push: whether a request went out, and why or why not, for the command's JSON. */
export interface PushOutcome {
  sent: boolean
  detail: string
}

/** Good-news pushes per engine day; the rest are held back. */
export const GOOD_PER_DAY = 3

/** ntfy turns a longer message body into an attachment, so a body stays within it. */
export const NTFY_MAX_BYTES = 4096

/** The text sent instead of one the secret scan flagged or could not check. */
export const HELD_BACK = {
  title: `Push held back`,
  body: `The text was held back: the secret scan flagged it or could not run. ` +
    `A run's final answer is on the machine: deno task engine:run status <run id>.`,
} as const
