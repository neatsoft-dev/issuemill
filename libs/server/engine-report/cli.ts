/**
 * `engine:report [--since <duration>] [--ntfy]`: the daily report of the window that ends now
 * (docs/engine-report.md). Prints the report's text. `--ntfy` stores it as a `digests` row, and
 * pushes it through the push module only when pushes are live (`ENGINE_PUSHES_LIVE=true`); otherwise
 * it sends and records no push, and the output says so.
 *
 * @module
 */
import type { EnvReader } from "@spy4x/platform/server/process"
import { parseDuration } from "@server/engine-runs/duration.ts"
import { fitPush } from "@server/engine-pushes/fit.ts"
import { NTFY_MAX_BYTES, PushKind } from "@server/engine-pushes/push.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
import { pushesLive } from "@server/engine-pushes/settings.ts"
import {
  type Digest,
  digestText,
  type DoneItem,
  type GroupSection,
  type MemoryState,
  type Obstacle,
} from "./digest.ts"
import type { StoredDigest } from "./store.ts"

/** What the command needs. */
export interface ReportCliDeps {
  now(): Date
  /** Every fact of the window but the obstacles: see `readDigest`. */
  read(since: Date, now: Date): Promise<Omit<Digest, `obstacles` | `memory` | `worktrees`>>
  /** The open `p1-tooling` issues, or `null` when they could not be read. */
  obstacles(): Promise<Obstacle[] | null>
  /** The memory checkout's state, or `null` when git could not read it; left out, it is skipped. */
  memory?(): Promise<MemoryState | null>
  /**
   * Since when and why the engine update deploys nothing (`stoppedDeploys`), or `null`; left
   * out, or when it fails, the report says nothing of it.
   */
  deploys?(): Promise<Digest[`deploys`]>
  /**
   * The red mains that have held merges for long, as of `now` (`readRedMains`); left out, or when
   * it fails, the report says nothing of them.
   */
  redMains?(now: Date): Promise<NonNullable<Digest[`redMains`]>>
  /** The worktrees with no PR and no recent commit (`idleWorktrees`); left out, they are skipped. */
  worktrees?(): Promise<string[]>
  /**
   * The group sections of the window, given its merged issues (`readGroupSections`); left out,
   * or when it fails, the report has none.
   */
  groups?(since: Date, now: Date, done: readonly DoneItem[]): Promise<GroupSection[]>
  env: EnvReader
  push: Pusher
  /** Stores the digest a `--ntfy` run made and answers its id: see `storeDigest`. */
  store(digest: StoredDigest): Promise<string>
  /**
   * A `--ntfy` run's summary of the facts, or `null` for none: see `digestSummary`. Left out, the
   * digest has none.
   */
  summarise?(facts: Digest): Promise<string | null>
}

/** The command's exit code and the text it prints. */
export interface ReportCliOutcome {
  code: number
  text: string
}

/** How the command is called. */
export const USAGE =
  `usage: engine:report [--since <duration>] [--ntfy]   (duration: 90, 30m, 2h, 1d)`

/** The push's title, as the old engine's. */
export const DIGEST_TITLE = `Background lead digest`

/** The line the output ends with when `--ntfy` sent nothing because pushes are not live. */
export const NOT_LIVE_SKIP =
  `Push skipped: ENGINE_PUSHES_LIVE is not true, so this instance pushes no digest.`

/** The checked arguments. */
export interface ReportArgs {
  /** The window's length as given, such as `24h`. */
  since: string
  seconds: number
  ntfy: boolean
}

/** Splits and checks the arguments; throws on an unknown or repeated flag or a bad duration. */
export function reportArgs(args: readonly string[]): ReportArgs {
  let since: string | undefined
  let ntfy = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === `--ntfy` && !ntfy) ntfy = true
    else if (arg === `--since` && since === undefined) {
      since = args[++i]
      if (since === undefined) throw new Error(`--since needs a duration`)
    } else if (arg === `--ntfy` || arg === `--since`) throw new Error(`${arg} is given twice`)
    else throw new Error(`unknown argument ${arg.slice(0, 40)}`)
  }
  const window = since ?? `24h`
  return { since: window, seconds: parseDuration(window), ntfy }
}

/**
 * Makes the report and, with `--ntfy`, asks for its summary, stores both and pushes the summary
 * above the report as kind digest, cut to a push's size. A summary that fails is left out. A bad argument answers exit code 2 and reads nothing; a failed read answers 1. A
 * failed store answers 1 and says so, but never stops the push. A push never fails the command:
 * what came of it is the output's last line.
 */
export async function main(
  args: readonly string[],
  deps: ReportCliDeps,
): Promise<ReportCliOutcome> {
  let parsed
  try {
    parsed = reportArgs(args)
  } catch (error) {
    return { code: 2, text: `${(error as Error).message}\n${USAGE}` }
  }
  const now = deps.now()
  const since = new Date(now.getTime() - parsed.seconds * 1000)
  let facts: Digest
  let text
  try {
    const [read, obstacles, memory, worktrees] = await Promise.all([
      deps.read(since, now),
      deps.obstacles(),
      deps.memory?.(),
      deps.worktrees?.(),
    ])
    // The group sections are extra to the old engine's report: one that fails leaves them out.
    const groups = await Promise.resolve().then(() => deps.groups?.(since, now, read.done))
      .catch(() => undefined)
    const deploys = await Promise.resolve().then(() => deps.deploys?.()).catch(() => undefined)
    const redMains = await Promise.resolve().then(() => deps.redMains?.(now))
      .catch(() => undefined)
    facts = {
      ...read,
      obstacles,
      memory,
      worktrees,
      ...groups ? { groups } : {},
      ...deploys ? { deploys } : {},
      ...redMains?.length ? { redMains } : {},
    }
    text = digestText(facts)
  } catch (error) {
    return { code: 1, text: `the report could not be read: ${(error as Error).message}` }
  }
  if (!parsed.ntfy) return { code: 0, text }
  const summary = await Promise.resolve()
    .then(() => deps.summarise?.(facts) ?? null)
    .catch(() => null)
  let stored = ``
  try {
    await deps.store({ at: now, since, text, facts, summary })
  } catch (error) {
    stored = `${notStored(error)}\n`
  }
  const code = stored ? 1 : 0
  if (!pushesLive(deps.env)) return { code, text: `${text}\n\n${stored}${NOT_LIVE_SKIP}` }
  const body = fitPush(
    summary ? `${summary}\n\n${text}` : text,
    NTFY_MAX_BYTES,
    `deno task engine:report --since ${parsed.since}`,
  )
  const outcome = await deps.push({ kind: PushKind.Digest, title: DIGEST_TITLE, body }, null)
  const said = outcome.sent ? `Push: ${outcome.detail}.` : `Push not sent: ${outcome.detail}.`
  return { code, text: `${text}\n\n${stored}${said}` }
}

/** The longest part of a store error the output keeps, so a database error cannot flood it. */
const ERROR_MAX = 200

/** The line the output gets when the digest could not be stored. */
export function notStored(error: unknown): string {
  return `Digest not stored: ${String((error as Error)?.message ?? error).slice(0, ERROR_MAX)}.`
}
