/**
 * The old tick's two holds on a queued item (`src/agent-run.ts`): `idleHold`, a hold on the whole
 * project its idle streak or `agent-run stop --project` set, and `emptyParkHold`, the hold on an
 * issue after its runs parked with nothing done (`emptyPark`). Pure: no I/O; the mirror reads the
 * inputs (`readInputs`).
 *
 * @module
 */
import { type } from "arktype"
import { accountOf } from "@domain/engine"
import { isOwnRef } from "@server/engine-settings/install.ts"
import type { Inputs } from "./mirror.ts"
import { pipelineUrl } from "./wakes.ts"

/** The hold after one empty park; each further empty park in a row doubles it. */
export const EMPTY_PARK_HOLD_MS = 3600_000
/** The longest hold empty parks in a row reach. */
export const EMPTY_PARK_HOLD_MAX_MS = 24 * 3600_000
/** How many of an issue's last ended runs the old tick reads for its streak. */
export const EMPTY_PARK_RUNS = 6
/** The idle hold `agent-run stop --project` sets: it never ends on its own. */
export const HOLD_UNTIL_UNPAUSED = `9999-12-31T23:59:59.999Z`
/** Words in a park's summary or handoff that name a tag or a release: a step that moves on its own. */
export const RELEASE_WORDS = /\b(tag(ged|s)?|releases?|released|v\d+\.\d+\.\d+)\b/i

/** A `merge` entry the old `parseMerges` keeps: a pull request of the owner's and a full commit. */
const Merge = type({
  pr: type(/^([\w.-]+\/[\w.-]+)#(\d+)$/).narrow((ref) => isOwnRef(ref)),
  head: /^[0-9a-f]{40}$/,
})
/**
 * A `watch` entry the old `parseWatches` keeps: a pipeline on the installation's Woodpecker
 * (`ENGINE_WOODPECKER_URL`, {@link pipelineUrl}); without one, no entry.
 */
const Watch = type({
  pipeline: type(`string`).narrow((url) => pipelineUrl().test(url)),
  after: type(`string`).narrow((after) => after.trim() !== ``),
})

/** An issue's ended run, as the empty-park hold reads it. */
export interface EndedRun {
  status: string
  startedAt: Date
  endedAt: Date | null
  /** The run's answer, as mirrored: any JSON value, or `null`. */
  result: unknown
}

/** Whether `raw` is a list with at least one entry `entry` accepts. */
const anyValid = (raw: unknown, entry: typeof Merge | typeof Watch) =>
  Array.isArray(raw) && raw.some((each) => !(entry(each) instanceof type.errors))

/** The `prs` entries of a run's answer, `[]` when it holds no list. */
const prsOf = (result: unknown): unknown[] => {
  const prs = (result as { prs?: unknown } | null | undefined)?.prs
  return Array.isArray(prs) ? prs : []
}

/**
 * Whether a run parked with nothing to show: no PR, no valid merge or pipeline watch for the tick
 * to wait on, and no tag or release named in its summary or handoff. A PR counts only when the
 * issue's `previous` ended run did not list it: a PR named again with no merge or watch stored is
 * no new work (a run that keeps pushing to one open PR normally stores a merge or watch). A `null`
 * result reads as `{}`, as the old `JSON.parse(result ?? '{}')`, and fields are read from any
 * other value as the old code reads them, so a non-object answer is an empty park too.
 */
export function emptyPark(
  run: Pick<EndedRun, `status` | `result`>,
  previous?: Pick<EndedRun, `result`>,
): boolean {
  if (run.status !== `parked`) return false
  const result = (run.result ?? {}) as Record<string, unknown>
  const seen = prsOf(previous?.result)
  const prs = prsOf(result).filter((pr) => !seen.includes(pr))
  return !prs.length && !anyValid(result.merge, Merge) && !anyValid(result.watch, Watch) &&
    !RELEASE_WORDS.test(`${result.summary ?? ``}\n${result.handoff ?? ``}`)
}

/**
 * When the hold on an issue after empty parks ends, or `null` when none holds at `now`. `runs` are
 * the issue's last ended runs, newest first (only the first {@link EMPTY_PARK_RUNS} count): `n`
 * empty parks in a row hold it `EMPTY_PARK_HOLD_MS * 2^(n-1)` after the newest ended (or started,
 * with no end), at most {@link EMPTY_PARK_HOLD_MAX_MS}.
 */
export function emptyParkHold(runs: readonly EndedRun[], now: Date): Date | null {
  const last = runs.slice(0, EMPTY_PARK_RUNS)
  const streak = last.findIndex((run, i) => !emptyPark(run, last[i + 1]))
  const parks = streak === -1 ? last.length : streak
  if (parks === 0) return null
  const ended = (last[0].endedAt ?? last[0].startedAt).getTime()
  const until = ended + Math.min(EMPTY_PARK_HOLD_MS * 2 ** (parks - 1), EMPTY_PARK_HOLD_MAX_MS)
  return until > now.getTime() ? new Date(until) : null
}

/**
 * When the idle hold on `project` ends (its `idle_hold:<project>` value, an ISO time), or `null`
 * when none holds at `now`. A value that is no time holds nothing, as `Date.parse` reads it.
 */
export function idleHold(
  holds: ReadonlyMap<string, string>,
  project: string,
  now: Date,
): string | null {
  const until = holds.get(project)
  return until && Date.parse(until) > now.getTime() ? until : null
}

/** When a hold ends, in words: `until unpaused`, or `until` its ISO time (UTC). */
const holdEnd = (until: string) =>
  until === HOLD_UNTIL_UNPAUSED ? `until unpaused` : `until ${until}`

/** The reason an item, a planning run or a continuation of a stopped project records. */
export const projectStopped = (reason: string) => `its project is stopped: ${reason}`

/** The reason an item, planning run or continuation of a project on a held account records. */
export const accountHeld = (reason: string) => `its account is held: ${reason}`

/** The reason an item, planning run or continuation of a project whose group is held records. */
export const groupHeld = (reason: string) => `its group is held: ${reason}`

/**
 * Why nothing of `project` starts now, or `null`: its own stop (`inputs.stops`) first, else the
 * hold of the account it runs on (`inputs.accountHolds`), else its group's daily limit
 * (`inputs.groupHolds`). A project with no account is in `inputs.stops` already
 * (`readOwnInputs`). A run already going is never stopped by any of them.
 */
export function projectHold(
  inputs: Pick<Inputs, `stops` | `accounts` | `accountHolds` | `groupHolds`>,
  project: string,
): string | null {
  const stop = inputs.stops.get(project)
  if (stop !== undefined) return projectStopped(stop)
  const account = accountOf(inputs.accounts, project)
  const held = account === null ? undefined : inputs.accountHolds.get(account)
  if (held !== undefined) return accountHeld(held)
  const group = inputs.groupHolds.get(project)
  return group === undefined ? null : groupHeld(group)
}

/** How the reason an item of an idle-held project records starts. */
export const PROJECT_HELD = `its project is held `
/** The reason an item of an idle-held project records. */
export const projectHeld = (until: string) => `${PROJECT_HELD}${holdEnd(until)}`

/** The reason an item held after empty parks records. */
export const emptyParkHeld = (until: Date) =>
  `parked with nothing done, held ${holdEnd(until.toISOString())}`
