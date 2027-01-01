/**
 * `engine:report [--since <duration>] [--date <YYYY-MM-DD>] [--store]`: the daily report of the
 * window that ends now (docs/engine-report.md). Prints the report's text. `--store` stores it as a
 * `digests` row (with no AI summary) and builds group-scoped `daily_digests` calendar-day records,
 * catching up missed dates through yesterday. `--date` regenerates one explicit engine date.
 * It pushes nothing: the owner reads the digest in the panel.
 *
 * @module
 */
import { type } from "arktype"
import { isIsoCalendarDate } from "@domain/engine"
import { parseDuration } from "@server/engine-runs/duration.ts"
import { missedEngineDates } from "./day-window.ts"
import {
  type Digest,
  digestText,
  type DoneItem,
  type GroupSection,
  type MemoryState,
  type Obstacle,
  renameDigest,
} from "./digest.ts"
import type { Rename } from "@server/engine-queue/+lib.ts"
import type { StoredDigest } from "./store.ts"

/** What the command needs. */
export interface ReportCliDeps {
  now(): Date
  /** Every fact of the window but the obstacles: see `readDigest`. */
  read(since: Date, now: Date): Promise<Omit<Digest, `obstacles` | `memory` | `worktrees`>>
  /** The open `p1-tooling` issues, or `null` when they could not be read. */
  obstacles(): Promise<Obstacle[] | null>
  /**
   * Each repository's merged PRs and their waits (`readMergeWaits`), or `null` when they could not
   * be read, as when this fails; left out, the report says nothing of them.
   */
  mergeWaits?(since: Date, now: Date): Promise<Digest[`mergeWaits`]>
  /** The latest Sunday scan status, null if the scanner has never published one. */
  scanStatus?(): Promise<string | null>
  /** The memory checkout's state, or `null` when git could not read it; left out, it is skipped. */
  memory?(): Promise<MemoryState | null>
  /**
   * The manual update hold or a long automatic stop (`stoppedDeploys`), or `null`; left
   * out, or when it fails, the report says nothing of it.
   */
  deploys?(): Promise<Digest[`deploys`]>
  /**
   * The red mains that have lasted long, as of `now` (`readRedMains`); left out, or when
   * it fails, the report says nothing of them.
   */
  redMains?(now: Date): Promise<NonNullable<Digest[`redMains`]>>
  /**
   * The window's long stretches in which a group stood still (`readStretches`); left out, or on
   * failure, none.
   */
  standstills?(since: Date, now: Date): Promise<NonNullable<Digest[`standstills`]>>
  /** The window's days with no retro (`readMissedRetros`); left out, or on failure, none. */
  missedRetros?(since: Date, now: Date): Promise<string[]>
  /** The window's docs check troubles (`readDocsTroubles`); left out, or on failure, none. */
  docsTroubles?(since: Date, now: Date): Promise<NonNullable<Digest[`docsTroubles`]>>
  /** Each app's lag behind Seed (`readSeedLags`); left out, or on failure, none. */
  seedLags?(): Promise<NonNullable<Digest[`seedLags`]>>
  /** The worktrees with no PR and no recent commit (`idleWorktrees`); left out, they are skipped. */
  worktrees?(): Promise<string[]>
  /**
   * The group sections of the window, given its merged issues (`readGroupSections`); left out,
   * or when it fails, the report has none.
   */
  groups?(since: Date, now: Date, done: readonly DoneItem[]): Promise<GroupSection[]>
  /**
   * The current names of renamed repositories (`readCurrentNames`), for the text and the summary;
   * left out, or when it fails, both keep the registered names. Stored facts always keep them.
   */
  names?(): Promise<Rename>
  /** When the newest digest stored before `now` was made, `null` for none: see `lastDigestAt`. */
  lastStored(now: Date): Promise<Date | null>
  /** Stores the digest a `--store` run made and answers its id: see `storeDigest`. */
  store(digest: StoredDigest): Promise<string>
  /** The newest `engine_date` stored in `daily_digests`, or `null` when none exists. */
  lastDayDate?(): Promise<string | null>
  /** Computes and upserts `daily_digests` records for one engine date. */
  storeDay?(engineDate: string, now: Date): Promise<unknown>
}

const statusSchema = type({
  week: /^\d{4}-\d{2}$/,
  updated: `string.date.iso`,
  retry: `string[]`,
  projects: {
    "[string]": {
      scanned: `0 | 1`,
      "filed?": `number.integer >= 0`,
      retry: `string[]`,
    },
  },
})
const slug = type(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/)

/** Take confirmed weekly totals once, even if a retry found no new head to scan. */
async function weeklyScan(deps: ReportCliDeps, since: Date, now: Date): Promise<Digest[`scan`]> {
  if (!deps.scanStatus) return undefined
  const raw = await deps.scanStatus()
  if (raw === null) return `none`
  const status = statusSchema(JSON.parse(raw))
  if (status instanceof type.errors) return null
  const updated = new Date(status.updated)
  if (updated < since || updated >= now) return `none`
  const projects = []
  for (const [repo, row] of Object.entries(status.projects)) {
    const failed = row.retry.length > 0
    if (!slug.allows(repo) || (!failed && row.filed === undefined)) return null
    projects.push({ repo, failed, scanned: !!row.scanned, filed: row.filed ?? null })
  }
  const failed = status.retry.length > 0
  return failed || projects.length ? { week: status.week, failed, projects } : `none`
}

/** The command's exit code and the text it prints. */
export interface ReportCliOutcome {
  code: number
  text: string
}

/** How the command is called. */
export const USAGE =
  `usage: engine:report [--since <duration>] [--date <YYYY-MM-DD>] [--store]   (duration: 90, 30m, 2h, 1d)`

/** The checked arguments. */
export interface ReportArgs {
  /** The window's length `--since` gives, in seconds; `null` without it. */
  seconds: number | null
  /** Explicit engine calendar date (`YYYY-MM-DD`) to regenerate; `null` without `--date`. */
  date: string | null
  store: boolean
}

/** Splits and checks the arguments; throws on an unknown or repeated flag or a bad duration/date. */
export function reportArgs(args: readonly string[]): ReportArgs {
  let since: string | undefined
  let date: string | undefined
  let store = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === `--store` && !store) store = true
    else if (arg === `--since` && since === undefined) {
      since = args[++i]
      if (since === undefined) throw new Error(`--since needs a duration`)
    } else if (arg === `--date` && date === undefined) {
      date = args[++i]
      if (date === undefined) throw new Error(`--date needs a YYYY-MM-DD date`)
      if (!isIsoCalendarDate(date)) throw new Error(`--date must be a valid YYYY-MM-DD date`)
    } else if (arg === `--store` || arg === `--since` || arg === `--date`) {
      throw new Error(`${arg} is given twice`)
    } else throw new Error(`unknown argument ${arg.slice(0, 40)}`)
  }
  return {
    seconds: since === undefined ? null : parseDuration(since),
    date: date ?? null,
    store,
  }
}

/** The window's length without `--since`, when no stored digest says where it starts. */
const DAY_SEC = 86_400

/**
 * Makes the report and, with `--store`, stores the legacy digest without any AI summary and
 * computes/upserts structured `daily_digests` calendar-day records. With `--date YYYY-MM-DD` and
 * `--store`, regenerates only that engine date's structured records. A bad argument answers exit
 * code 2 and reads nothing; a failed read or store answers 1. It never calls a model or pushes.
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
  if (parsed.date !== null) {
    if (!parsed.store) return { code: 0, text: `Daily digest date ${parsed.date} (dry run).` }
    try {
      await deps.storeDay?.(parsed.date, now)
      return { code: 0, text: `Daily digest stored for ${parsed.date}.` }
    } catch (error) {
      return { code: 1, text: notStored(error) }
    }
  }
  let since = new Date(now.getTime() - (parsed.seconds ?? DAY_SEC) * 1000)
  let facts: Digest
  let shown: Digest
  let text
  try {
    if (parsed.store && parsed.seconds === null) since = await deps.lastStored(now) ?? since
    const [read, obstacles, memory, worktrees, rename] = await Promise.all([
      deps.read(since, now),
      deps.obstacles(),
      deps.memory?.(),
      deps.worktrees?.(),
      Promise.resolve().then(() => deps.names?.()).catch(() => undefined),
    ])
    // The group sections are extra to the old engine's report: one that fails leaves them out.
    const groups = await Promise.resolve().then(() => deps.groups?.(since, now, read.done))
      .catch(() => undefined)
    const deploys = await Promise.resolve().then(() => deps.deploys?.()).catch(() => undefined)
    const redMains = await Promise.resolve().then(() => deps.redMains?.(now))
      .catch(() => undefined)
    const missedRetros = await Promise.resolve().then(() => deps.missedRetros?.(since, now))
      .catch(() => undefined)
    const docsTroubles = await Promise.resolve().then(() => deps.docsTroubles?.(since, now))
      .catch(() => undefined)
    const standstills = await Promise.resolve().then(() => deps.standstills?.(since, now))
      .catch(() => undefined)
    const seedLags = await Promise.resolve().then(() => deps.seedLags?.()).catch(() => undefined)
    const mergeWaits = await Promise.resolve().then(() => deps.mergeWaits?.(since, now))
      .catch(() => null)
    const scan = await weeklyScan(deps, since, now).catch(() => null)
    facts = {
      ...read,
      ...scan !== undefined ? { scan } : {},
      obstacles,
      memory,
      worktrees,
      ...groups ? { groups } : {},
      ...deploys ? { deploys } : {},
      ...redMains?.length ? { redMains } : {},
      ...missedRetros?.length ? { missedRetros } : {},
      ...docsTroubles?.length ? { docsTroubles } : {},
      ...standstills?.length ? { standstills } : {},
      ...seedLags?.length ? { seedLags } : {},
      ...mergeWaits === null || mergeWaits?.length ? { mergeWaits } : {},
    }
    shown = rename ? renameDigest(facts, rename) : facts
    text = digestText(shown)
  } catch (error) {
    return { code: 1, text: `the report could not be read: ${(error as Error).message}` }
  }
  if (!parsed.store) return { code: 0, text }
  try {
    await deps.store({ at: now, since, text, facts, summary: null })
    if (deps.storeDay) {
      const lastDate = deps.lastDayDate ? await deps.lastDayDate() : null
      for (const date of missedEngineDates(now, lastDate)) {
        await deps.storeDay(date, now)
      }
    }
  } catch (error) {
    return { code: 1, text: `${text}\n\n${notStored(error)}` }
  }
  return { code: 0, text }
}

/** The longest part of a store error the output keeps, so a database error cannot flood it. */
const ERROR_MAX = 200

/** The line the output gets when the digest could not be stored. */
export function notStored(error: unknown): string {
  return `Digest not stored: ${String((error as Error)?.message ?? error).slice(0, ERROR_MAX)}.`
}
