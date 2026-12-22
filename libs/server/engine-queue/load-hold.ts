/**
 * The old engine's load hold (`loadStop` and `finishCapped` in `src/agent-run.ts`, its limits in
 * `src/limits.ts`): a pass is held while the host's processes wait for the CPU or CI has a backlog.
 * The old engine read only the user's processes.
 * Finishing runs may pass up to a cap. A CI backlog also leaves one separate slot across all
 * repositories for a red main's fix issue. An unreadable signal never holds, and
 * an installation without a Woodpecker (`ENGINE_WOODPECKER_URL`) never reads the CI backlog.
 * The CI backlog leaves out the workflows of superseded pipelines: a pull request whose head moved
 * on or that closed, or a default branch that moved on (docs/engine-queue.md, "One pass"). The same
 * read gives the backlog's split by repository, which the pass stores beside the total.
 *
 * @module
 */
import { readBoundedJson } from "@spy4x/net/bounded-body"
import { type } from "arktype"
import { install } from "@server/engine-settings/install.ts"
import {
  DEFAULT_CI_PENDING,
  DEFAULT_FINISH_CAP,
  DEFAULT_PRESSURE_PERCENT,
  type LoadLimits,
} from "@domain/engine"

/** The `engine_meta` key of the CPU pressure limit in percent, 0 for off. */
export const PRESSURE_KEY = `cpu_pressure_percent`
/** The `engine_meta` key of the CI backlog limit, 0 for off. */
export const CI_KEY = `ci_pending_limit`
/** The `engine_meta` key of the lower CPU pressure limit: above it, only the focus starts. */
export const PRESSURE_OTHER_KEY = `cpu_pressure_other_percent`
/** The `engine_meta` key of the lower CI backlog limit: above it, only the focus starts. */
export const CI_OTHER_KEY = `ci_pending_other_limit`
/** The `engine_meta` key of how many finishing runs may be active in a held pass. */
export const FINISH_CAP_KEY = `load_finish_cap`

export { DEFAULT_CI_PENDING, DEFAULT_FINISH_CAP, DEFAULT_PRESSURE_PERCENT }

/** The whole host's CPU pressure: Docker's CI jobs run outside the user's slice and slow it too. */
export const PRESSURE_FILE = `/proc/pressure/cpu`
/** How long Woodpecker may take: the call runs inside the tick's transaction. */
export const CI_TIMEOUT_MS = 5_000

/** The limits the old engine's Limits page sets; the domain owns the type. */
export type { LoadLimits }

/** The load signals now, each `null` when it cannot be read. */
export interface LoadSignals {
  /** The host's `some avg60` CPU pressure in percent. */
  pressure: () => Promise<number | null>
  /** The CI workflows waiting for an agent. */
  ciPending: () => Promise<number | null>
  /** The same read with its split by repository, when the source has one ({@link CiBacklog}). */
  ciBacklog?: () => Promise<CiBacklog | null>
}

/** The signal that holds a pass, over its limit. */
export interface LoadHold {
  signal: `cpu-pressure` | `ci-pending`
  value: number
  limit: number
  why: string
}

/** One held pass: its hold, the cap and the finishing runs it counts. */
export interface HeldPass {
  hold: LoadHold
  cap: number
  /** The old engine's finishing runs running now. */
  finishing: number
  /** The finishing runs this pass would start: `continue <run id>` or the issue. */
  letThrough: string[]
}

/** The number `value` sets when `valid` accepts its text, else `fallback`. */
const limitOf = (value: string | undefined, valid: RegExp, fallback: number) =>
  value !== undefined && valid.test(value) ? Number(value) : fallback

/** A CPU pressure limit as the old Limits page stores it: a whole number from 0 to 100. */
const PRESSURE_TEXT = /^(0|[1-9][0-9]?|100)$/
/** A CI backlog limit as the old Limits page stores it: a whole number from 0 to 99. */
const CI_TEXT = /^(0|[1-9][0-9]?)$/

/** The CPU pressure limit `value` sets: a whole number from 0 to 100, else the default. */
export const pressureLimitOf = (value: string | undefined): number =>
  limitOf(value, PRESSURE_TEXT, DEFAULT_PRESSURE_PERCENT)

/** The CI backlog limit `value` sets: a whole number from 0 to 99, else the default. */
export const ciLimitOf = (value: string | undefined): number =>
  limitOf(value, CI_TEXT, DEFAULT_CI_PENDING)

/**
 * The lower limit of an `upper` limit without a valid setting: half of it, rounded up, since
 * rounding down would turn an upper limit of 1 into off. An upper limit of 0 gives 0.
 */
const halfLimit = (upper: number) => Math.ceil(upper / 2)

/** The lower CPU pressure limit `value` sets, else half of the effective `upper` limit. */
export const pressureOtherLimitOf = (value: string | undefined, upper: number): number =>
  limitOf(value, PRESSURE_TEXT, halfLimit(upper))

/** The lower CI backlog limit `value` sets, else half of the effective `upper` limit. */
export const ciOtherLimitOf = (value: string | undefined, upper: number): number =>
  limitOf(value, CI_TEXT, halfLimit(upper))

/** The finishing-run cap `value` sets: a whole number from 0, else the default. */
export const finishCapOf = (value: string | undefined): number =>
  limitOf(value, /^(0|[1-9]\d*)$/, DEFAULT_FINISH_CAP)

/** The `some avg60` percent in the text of {@link PRESSURE_FILE}, or `null` without a valid one. */
export function pressureOf(text: string | null): number | null {
  const match = /^some .*\bavg60=(\d{1,3}(?:\.\d{1,2})?)(?:\s|$)/m.exec(text ?? ``)
  const value = match ? Number(match[1]) : NaN
  return value >= 0 && value <= 100 ? value : null
}

/** `WOODPECKER_CI_TOKEN` in the account tokens file's text, or `null` when it has none. */
export const ciTokenOf = (env: string | null): string | null =>
  /^WOODPECKER_CI_TOKEN=(.*)$/m.exec(env ?? ``)?.[1]?.trim() || null

const QueueInfo = type({
  stats: { pending_count: `number.integer >= 0`, running_count: `number.integer >= 0` },
  "pending?": `unknown[] | null`,
})

/** The longest Woodpecker answer read, in bytes; a longer one counts as a failed read. */
export const CI_ANSWER_MAX_BYTES = 4 * 1024 * 1024
/** How many of a repository's newest pipelines are read to find its pending ones' commits. */
export const PIPELINES_READ = 50
/** How long the read of the open pull requests' heads may take: it runs inside the transaction. */
export const HEADS_TIMEOUT_MS = 10_000
/** A repository's full name as GitHub writes it, safe to put in a GraphQL string. */
const REPO_NAME = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
/** A pull request's ref in Woodpecker: group 1 is its number. */
const PULL_REF = /^refs\/pull\/(\d{1,9})\/(?:head|merge)$/

/** A pending workflow in Woodpecker's queue: the pipeline it belongs to. */
const QueueTask = type({
  repo_id: `0 < number.integer < 1000000000`,
  pipeline_number: `0 < number.integer < 1000000000`,
  labels: { repo: `string` },
})
/** The part of a pipeline in Woodpecker's list read. */
const ListedPipeline = type({ number: `number.integer`, ref: `string`, commit: `string` })
/** The part of GitHub's answer about one repository read. */
const RepoHeads = type({
  defaultBranchRef: type({ name: `string`, target: { oid: `string` } }).or(`null`),
  pullRequests: {
    totalCount: `number.integer`,
    nodes: type({ number: `number.integer`, headRefOid: `string` }).array(),
  },
}).or(`null`)
/** GitHub's GraphQL answer: one {@link RepoHeads} per alias `r<index>`. */
const HeadsAnswer = type({ data: { "[string]": `unknown` } })

/** The heads a repository's pipelines are compared with. */
export interface Heads {
  /** The default branch's name and head commit, or `null` when GitHub names none. */
  branch: { name: string; oid: string } | null
  /** Each open pull request's head commit, by number; `null` when GitHub listed only some. */
  pulls: Map<number, string> | null
}

/** A pipeline with a pending workflow: what it runs on. */
export interface PendingPipeline {
  ref: string
  commit: string
}

/** What {@link machineSignals} reads through. */
export interface SignalHost {
  /** The text of {@link PRESSURE_FILE}, `null` when it cannot be read. */
  readPressure: () => Promise<string | null>
  /** A file's text, `null` when it does not exist. */
  readText: (path: string) => Promise<string | null>
  fetch: typeof fetch
  /** The account tokens file (`ENGINE_ACCOUNTS_FILE`), or `undefined` when none is known. */
  accountsFile: string | undefined
  /**
   * Runs `gh` with `args` and answers what it printed; `null` without one, so the open pull
   * requests are never read and every pending workflow counts.
   */
  gh: ((args: string[], signal: AbortSignal) => Promise<string>) | null
}

/**
 * Whether the pipeline `pipeline` of `repo` runs on a commit that is no longer what it tests: a
 * pull request whose head moved on or that is no longer open, or a default branch that moved on.
 * Any other ref (a tag, another branch) and a repository GitHub did not describe are never
 * superseded, so they count as they did before.
 */
export function superseded(pipeline: PendingPipeline, heads: Heads | undefined): boolean {
  if (!heads) return false
  const pull = PULL_REF.exec(pipeline.ref)
  if (pull) {
    if (!heads.pulls) return false
    return heads.pulls.get(Number(pull[1])) !== pipeline.commit
  }
  if (heads.branch && pipeline.ref === `refs/heads/${heads.branch.name}`) {
    return heads.branch.oid !== pipeline.commit
  }
  return false
}

/** The GraphQL query for the default branch and open pull requests of each of `repos`. */
export function headsQuery(repos: readonly string[]): string {
  const parts = repos.map((repo, index) => {
    const [owner, name] = repo.split(`/`)
    return `r${index}: repository(owner: "${owner}", name: "${name}") { ` +
      `defaultBranchRef { name target { oid } } ` +
      `pullRequests(states: OPEN, first: 100) { totalCount nodes { number headRefOid } } }`
  })
  return `query { ${parts.join(` `)} }`
}

/**
 * The heads of each of `repos` GitHub describes, by name, in one GraphQL call. A repository GitHub
 * cannot find or answers in another shape is left out. Throws when `gh` prints no JSON.
 */
async function readHeads(
  gh: NonNullable<SignalHost[`gh`]>,
  repos: readonly string[],
): Promise<Map<string, Heads>> {
  const heads = new Map<string, Heads>()
  if (repos.length === 0) return heads
  const args = [`api`, `graphql`, `-f`, `query=${headsQuery(repos)}`]
  const answer = HeadsAnswer(JSON.parse(await gh(args, AbortSignal.timeout(HEADS_TIMEOUT_MS))))
  if (answer instanceof type.errors) return heads
  for (const [index, repo] of repos.entries()) {
    const node = RepoHeads(answer.data[`r${index}`])
    if (node instanceof type.errors || node === null) continue
    const { nodes, totalCount } = node.pullRequests
    heads.set(repo, {
      branch: node.defaultBranchRef &&
        { name: node.defaultBranchRef.name, oid: node.defaultBranchRef.target.oid },
      pulls: totalCount > nodes.length
        ? null
        : new Map(nodes.map((pull) => [pull.number, pull.headRefOid])),
    })
  }
  return heads
}

/** Woodpecker's answer to `url` with `token`, or `null` on a non-2xx answer. */
async function woodpecker(host: SignalHost, token: string, url: string): Promise<unknown> {
  const response = await host.fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(CI_TIMEOUT_MS),
  })
  if (!response.ok) {
    await response.body?.cancel()
    return null
  }
  return await readBoundedJson(response, { maxBytes: CI_ANSWER_MAX_BYTES })
}

/**
 * The pipelines of repository `id` among its {@link PIPELINES_READ} newest, by number; none when
 * the read fails, so its pending workflows all count.
 */
async function readPipelines(
  host: SignalHost,
  origin: string,
  token: string,
  id: number,
): Promise<Map<number, PendingPipeline>> {
  const found = new Map<number, PendingPipeline>()
  try {
    const url = `${origin}/api/repos/${id}/pipelines?per_page=${PIPELINES_READ}`
    const page = await woodpecker(host, token, url)
    for (const entry of Array.isArray(page) ? page : []) {
      const pipeline = ListedPipeline(entry)
      if (pipeline instanceof type.errors) continue
      found.set(pipeline.number, { ref: pipeline.ref, commit: pipeline.commit })
    }
  } catch {
    // A failed read leaves this repository's workflows counted.
  }
  return found
}

/** A pending workflow that passed {@link QueueTask} and {@link REPO_NAME}. */
type PendingTask = typeof QueueTask.infer

/**
 * The workflows of `tasks` that belong to a superseded pipeline ({@link superseded}): one list of
 * pipelines per repository with a pending workflow, and one GraphQL call for all of their heads,
 * run side by side. A workflow whose pipeline, repository or heads cannot be read is not in the
 * set, so a failed read leaves the whole backlog counted, as before.
 */
async function supersededTasks(
  host: SignalHost,
  origin: string,
  token: string,
  pending: PendingTask[],
): Promise<Set<PendingTask>> {
  if (pending.length === 0 || !host.gh) return new Set()
  const ids = [...new Set(pending.map((task) => task.repo_id))]
  const repos = [...new Set(pending.map((task) => task.labels.repo))]
  const gh = host.gh
  const [lists, heads] = await Promise.all([
    Promise.all(ids.map(async (id) => [id, await readPipelines(host, origin, token, id)] as const)),
    readHeads(gh, repos).catch(() => new Map<string, Heads>()),
  ])
  const pipelines = new Map(lists)
  return new Set(pending.filter((task) => {
    const pipeline = pipelines.get(task.repo_id)?.get(task.pipeline_number)
    return pipeline !== undefined && superseded(pipeline, heads.get(task.labels.repo))
  }))
}

/** The CI backlog one Woodpecker read gives. */
export interface CiBacklog {
  /** The pending workflows less the superseded ones: what holds a pass. */
  pending: number
  /**
   * The same read split by repository (`owner/repo`), the superseded workflows left out and
   * repositories with none left omitted; `null` when the queue answer has no pending list, `{}`
   * when it is empty. It can sum to less than `pending`: the list can be shorter than
   * Woodpecker's count, and a workflow that fails the queue's shape or a repository name check is
   * in the count only.
   */
  byRepo: Record<string, number> | null
}

/**
 * Woodpecker's live backlog: its pending workflows less those of superseded pipelines
 * ({@link supersededTasks}), and their split by repository. `null`, which never holds a pass,
 * without a Woodpecker (`ENGINE_WOODPECKER_URL`) or a token, and on a network error, a timeout, a
 * non-2xx or a malformed queue answer. The token goes nowhere but the `Authorization` header to
 * that server.
 */
async function ciBacklog(host: SignalHost): Promise<CiBacklog | null> {
  const origin = install().woodpeckerUrl
  if (!origin || !host.accountsFile) return null
  try {
    const token = ciTokenOf(await host.readText(host.accountsFile))
    if (!token) return null
    const info = QueueInfo(await woodpecker(host, token, `${origin}/api/queue/info`))
    if (info instanceof type.errors) return null
    const pending = (info.pending ?? []).flatMap((task) => {
      const checked = QueueTask(task)
      return checked instanceof type.errors || !REPO_NAME.test(checked.labels.repo) ? [] : [checked]
    })
    const stale = await supersededTasks(host, origin, token, pending)
      .catch(() => new Set<PendingTask>())
    const byRepo: Record<string, number> = {}
    for (const task of pending) {
      if (!stale.has(task)) byRepo[task.labels.repo] = (byRepo[task.labels.repo] ?? 0) + 1
    }
    return {
      pending: Math.max(0, info.stats.pending_count - stale.size),
      byRepo: info.pending ? byRepo : null,
    }
  } catch {
    return null
  }
}

/** This machine's signals, read through `host` each time they are asked for. */
export const machineSignals = (host: SignalHost): LoadSignals => ({
  pressure: () => host.readPressure().then(pressureOf, () => null),
  ciPending: () => ciBacklog(host).then((backlog) => backlog?.pending ?? null),
  ciBacklog: () => ciBacklog(host),
})

/** The signals of one pass, and what the pass read of the CI backlog. */
export interface PassSignals extends LoadSignals {
  /**
   * The CI backlog this pass read, both `null` when nothing asked for it, the read failed or it
   * was unreadable. It never starts a read, and waits for one in flight.
   */
  readBacklog: () => Promise<{ pending: number | null; byRepo: CiBacklog[`byRepo`] }>
}

/**
 * `signals` for one pass: each is read at most once, however many limits are compared with it, as
 * the old engine's tick reads them. The count and the split come from one backlog read.
 */
export function readOnce(signals: LoadSignals): PassSignals {
  let pressure: Promise<number | null> | undefined
  let backlog: Promise<CiBacklog | null> | undefined
  const read = () =>
    backlog ??= signals.ciBacklog
      ? signals.ciBacklog()
      : signals.ciPending().then((pending) => pending === null ? null : { pending, byRepo: null })
  return {
    pressure: () => pressure ??= signals.pressure(),
    ciPending: () => read().then((value) => value?.pending ?? null),
    ciBacklog: read,
    readBacklog: async () => {
      const value = await backlog?.catch(() => null)
      return { pending: value?.pending ?? null, byRepo: value?.byRepo ?? null }
    },
  }
}

/**
 * The signal over its limit, or `null`. Pressure is read first and only when its limit is on;
 * Woodpecker is asked only when its limit is on and the pressure did not hold. A value equal to
 * its limit does not hold.
 */
async function overLimits(
  signals: LoadSignals,
  pressureMax: number,
  ciMax: number,
): Promise<LoadHold | null> {
  const pressure = pressureMax === 0 ? null : await signals.pressure()
  if (pressure !== null && pressure > pressureMax) {
    return {
      signal: `cpu-pressure`,
      value: pressure,
      limit: pressureMax,
      why: `host CPU pressure ${pressure}% over ${pressureMax}%`,
    }
  }
  const pending = ciMax === 0 ? null : await signals.ciPending()
  if (pending !== null && pending > ciMax) {
    return {
      signal: `ci-pending`,
      value: pending,
      limit: ciMax,
      why: `CI backlog ${pending} pending over ${ciMax}`,
    }
  }
  return null
}

/** The signal over its upper limit, which holds the pass, or `null`: see {@link overLimits}. */
export const heldBy = (limits: LoadLimits, signals: LoadSignals): Promise<LoadHold | null> =>
  overLimits(signals, limits.pressure, limits.ci)

/** Pace new starts as the CI hold lifts, even when the focus restriction is off. */
export function ciPacingReason(ci: number, pending: number | null): string | null {
  return pending !== null && pending > ci / 2 && pending <= ci
    ? `CI backlog ${pending} pending over ${ci / 2}`
    : null
}

/**
 * Why work outside the focus waits and new starts are capped this pass, or `null`: a signal over
 * its lower limit, read as {@link heldBy} reads the upper ones (the old `headroomHold`).
 */
export async function headroomHold(
  limits: LoadLimits,
  signals: LoadSignals,
): Promise<string | null> {
  return (await overLimits(signals, limits.pressureOther, limits.ciOther))?.why ?? null
}

/**
 * Why a held pass lets no more finishing runs through, or `null` while it may. The runs this pass
 * would already start count, because the old engine marks each start at once.
 */
export function finishCapped(held: HeldPass): string | null {
  const active = held.finishing + held.letThrough.length
  if (active < held.cap) return null
  return `held: ${held.hold.why}; ${active} finishing run(s) active, the cap while held is ${held.cap}`
}

/** The `stopped` row that ends a held pass. */
export function heldStop(held: HeldPass): string {
  const through = held.letThrough.length
  return through
    ? `${held.hold.why}; new work held, ${through} finishing run(s) let through`
    : held.hold.why
}
