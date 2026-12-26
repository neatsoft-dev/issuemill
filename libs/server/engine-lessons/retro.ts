/**
 * `deno task engine:retro`, the old `agent-run retro` (docs/engine-lessons.md): it expires lessons,
 * checks the retro's stops, then starts one Read run on the retro's brief through the run
 * lifecycle, which lives in its own unit with its own deadline. Every machine access is a port, so
 * the tests start no run.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { RunMode } from "@domain/engine"
import { localDayBounds } from "@server/engine-overview/days.ts"
import type { EnvReader } from "@spy4x/platform/server/process"
import { guard, readOwnPause } from "@server/engine-queue/+lib.ts"
import { readAccountGroupHold, readRunAccount } from "@server/engine-settings/groups.ts"
import { fillInstall, runProject } from "@server/engine-runs/harness.ts"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { retroBrief } from "./brief.ts"
import type { LessonGroup } from "./lessons.ts"

/**
 * The retro template's file name, in the {@link briefsDir} folder: this folder's `retro-brief.md`,
 * which names only this engine's commands and tables.
 */
export const RETRO_TEMPLATE = `retro-brief.md`

/** The run's name, which {@link RetroDeps.lastRetro} looks for too. */
export const RETRO_NAME = `retro`

/**
 * How many failed or usage-limited retros an engine day may start: the timer retries every 15
 * minutes, and each try may cost up to {@link RETRO_BUDGET_MICROS}.
 */
export const RETRO_DAY_TRIES = 3

/** The statuses of a retro that did no work. */
const UNCOUNTED = [RunStatus.Failed, RunStatus.Limited]

/**
 * The `runs` rows that count as a retro: one that failed or that its provider refused at the usage
 * limit does not.
 */
export const countedRetro = (sql: postgres.Sql) =>
  sql`name = ${RETRO_NAME} AND status NOT IN ${sql(UNCOUNTED)}`

/** The retro run's limits, as the old engine's deadline; its last 8 retros cost $0.83–$2.99. */
export const RETRO_DEADLINE_SEC = 3_600
export const RETRO_BUDGET_MICROS = 10_000_000
export const RETRO_MAX_TURNS = 150

/** The brief's `## Commands` line. */
export const RETRO_COMMANDS =
  `agent-run is \`deno task engine:agent-run\`, with the commands note, link, push and lesson; ` +
  `lessons are also \`deno task engine:lesson\`; ` +
  `a decision row is \`deno task engine:experiment "<row>"\``

/**
 * What the read-only retro run may run besides the read tools (`--allowedTools`): the commands its
 * brief names. A Read run asks for nothing (`dontAsk`), so a command not listed here is refused.
 */
export const RETRO_ALLOW = [
  `Bash(systemctl --user list-timers:*)`,
  `Bash(systemctl --user list-units --all --no-pager --state=failed)`,
  `Bash(systemctl --user status:*)`,
  `Bash(journalctl --user:*)`,
  `Bash(gh issue list:*)`,
  `Bash(gh issue view:*)`,
  `Bash(gh pr list:*)`,
  `Bash(gh pr view:*)`,
  `Bash(gh search:*)`,
  `Bash(gitleaks stdin --redact)`,
  `Bash(deno task engine:agent-run note:*)`,
  `Bash(deno task engine:agent-run link:*)`,
  `Bash(deno task engine:agent-run push:*)`,
  `Bash(deno task engine:agent-run lesson:*)`,
  `Bash(deno task engine:lesson:*)`,
  `Bash(deno task engine:experiment:*)`,
  `Bash(deno task engine:issue:*)`,
  `Bash(deno task engine:retro-sql:*)`,
]

/** The brief's place for {@link deployedLine}. */
export const DEPLOYED_PLACE = `{{deployed}}`

/** The part of the engine update's state file the retro reads: a full commit sha or null. */
const Deployed = type({ deployed: type(/^[0-9a-f]{40}$/).or(`null`) })

/**
 * The brief's sentence on the live engine's commit, from the engine update's state file: `text` is
 * its content, null when it is missing, or the error its read threw. The start folder is
 * a deployed copy with no git history, so this file is the only record. A file that names no
 * commit makes the commit unknown, with the reason; it never stops the retro. The sentence never
 * names the file's path, since the retro run is refused a read outside its start folder.
 */
export function deployedLine(text: string | null | Error): string {
  const unknown = (why: string) =>
    `The live engine's commit is unknown: the engine update's state file ${why}.`
  if (text === null) return unknown(`is missing`)
  if (text instanceof Error) return unknown(`could not be read: ${text.message}`)
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return unknown(`is not JSON`)
  }
  const state = Deployed(json)
  if (state instanceof type.errors) return unknown(`records no commit sha`)
  if (state.deployed === null) return unknown(`records no deploy yet`)
  return `The live engine runs commit ${state.deployed}, the one the engine update last deployed ` +
    `(read from its state file, which this run may not read itself).`
}

/** What the command needs from the machine. */
export interface RetroDeps {
  env: EnvReader
  /** Closes the expired lessons; answers how many. */
  expire(): Promise<number>
  /** What `systemctl --user is-active` printed for the old engine; throws if it never ran. */
  oldEngineState(): Promise<string>
  /** Why a running deploy or its hold refuses starts (`deploy-marker.ts`), or null. */
  deployRefusal(): Promise<string | null>
  /** Why the new engine is paused (`engine_pause`), or null. */
  ownPause(): Promise<string | null>
  /**
   * Why the group of the account a run in `cwd` signs in as has reached its daily limit
   * (`readAccountGroupHold`), or null.
   */
  groupHold(cwd: string): Promise<string | null>
  /** When the newest counted retro ({@link countedRetro}) started, or null. */
  lastRetro(): Promise<Date | null>
  /** How many failed or usage-limited retros started at or after `since`. */
  retroTries(since: Date): Promise<number>
  /** Every open lesson kind, most minutes first. */
  kinds(): Promise<LessonGroup[]>
  /** A file's text, or null when it is missing. */
  readText(path: string): Promise<string | null>
  /** Starts one run through the lifecycle. */
  start(input: StartInput): Promise<Outcome>
  /** Sets up the run's read-only database role (`ensureRetroRole`); throws when it cannot. */
  ensureRole(): Promise<void>
  now(): Date
  /** Runs `work` unless another `engine:retro` is under way, then answers null. */
  alone<T>(work: () => Promise<T>): Promise<T | null>
  /** The engine's state folder, which `{{state}}` names. */
  state: string
  /** The engine update's state file, whose `deployed` commit `{{deployed}}` names. */
  updateState: string
  /**
   * The deployed checkout the run starts in, where the brief's `deno task`s are defined; the
   * brief's `{{install}}` names it.
   */
  cwd: string
}

/** The retro's database reads and its lock, on the new engine's own tables. */
export function retroReads(
  sql: postgres.Sql,
  now: () => Date,
): Pick<RetroDeps, `ownPause` | `groupHold` | `lastRetro` | `retroTries` | `alone`> {
  return {
    // Holds one connection while `work` queries on another, so the pool needs two. The key names
    // the schema, as `withTickLock`'s does: an advisory lock spans the database.
    alone: async <T>(work: () => Promise<T>) => {
      const outcome = await sql.begin(async (tx) => {
        const [{ locked }] = await tx<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtext('engine-retro:' || current_schema())) AS locked`
        return { value: locked ? await work() : null }
      })
      return outcome.value as T | null
    },
    ownPause: () => readOwnPause(sql, now()),
    groupHold: async (cwd) => {
      // A run the start would refuse for its account is not held here: the start says why.
      const { account } = await readRunAccount(sql, runProject(null, cwd))
      return account === null ? null : await readAccountGroupHold(sql, account, now())
    },
    lastRetro: async () => {
      const [row] = await sql<{ at: Date | null }[]>`
        SELECT MAX(started_at) AS at FROM runs WHERE ${countedRetro(sql)}`
      return row?.at ?? null
    },
    retroTries: async (since) => {
      const [row] = await sql<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM runs
        WHERE name = ${RETRO_NAME} AND status IN ${sql(UNCOUNTED)} AND started_at >= ${since}`
      return row.n
    },
  }
}

/** The command's exit code and the text it prints. */
export interface RetroOutcome {
  code: number
  text: string
}

/** The folder of the brief templates: `ENGINE_BRIEFS_DIR`, an absolute path; throws without it. */
export function briefsDir(env: EnvReader): string {
  const dir = env.get(`ENGINE_BRIEFS_DIR`)?.trim()
  if (!dir) throw new Error(`Missing environment variable: ENGINE_BRIEFS_DIR`)
  if (!dir.startsWith(`/`)) throw new Error(`ENGINE_BRIEFS_DIR must be an absolute path`)
  return dir.replace(/\/+$/, ``)
}

/**
 * Why a pause stops the retro, or null: every pause does, whatever its text, because only the
 * owner sets the new engine's pause (`engine_pause`); a failing account is held, never paused.
 */
export function retroStop(paused: string | null): string | null {
  return paused ? `paused: ${paused}` : null
}

/**
 * Why the engine day needs no further retro, or null: a counted one started in it, or one of an
 * earlier day started so recently that it may still run ({@link RETRO_DEADLINE_SEC}), or
 * {@link RETRO_DAY_TRIES} tries of the day failed or hit the usage limit.
 */
async function doneForToday(deps: RetroDeps): Promise<string | null> {
  const now = deps.now()
  const today = localDayBounds(now).start
  const last = await deps.lastRetro()
  if (last && (last >= today || now.getTime() - last.getTime() < RETRO_DEADLINE_SEC * 1000)) {
    return `one already ran at ${last.toISOString()}`
  }
  if (await deps.retroTries(today) >= RETRO_DAY_TRIES) {
    return `${RETRO_DAY_TRIES} tries today failed or hit the usage limit`
  }
  return null
}

/**
 * Why the retro cannot start now, or null, checked in this order: the old engine may run or a
 * deploy runs; the own pause; its account's group reached its daily limit. Usage percentages do
 * not stop it.
 */
export async function retroStops(deps: RetroDeps): Promise<string | null> {
  const old = await guard(deps)
  if (old) return old
  const paused = retroStop(await deps.ownPause())
  if (paused) return paused
  return await deps.groupHold(deps.cwd)
}

/** The retro run, in the deployed checkout, on `brief`. */
const retroInput = (brief: string, cwd: string): StartInput => ({
  name: RETRO_NAME,
  mode: RunMode.Read,
  model: `opus`,
  effort: `high`,
  cwd,
  deadlineSec: RETRO_DEADLINE_SEC,
  budgetMicros: RETRO_BUDGET_MICROS,
  maxTurns: RETRO_MAX_TURNS,
  allow: [...RETRO_ALLOW],
  brief,
})

/** {@link main}'s work, on the template at `path`. */
async function runRetro(path: string, deps: RetroDeps): Promise<RetroOutcome> {
  const done = await doneForToday(deps)
  if (done) return { code: 0, text: `retro: ${done}` }
  const expired = `Expired ${await deps.expire()} lessons.`
  const stop = await retroStops(deps)
  if (stop) return { code: 0, text: `${expired}\nretro: ${stop}` }
  await deps.ensureRole()
  const template = await deps.readText(path)
  if (template === null) throw new Error(`no retro template at ${path}`)
  const update = await deps.readText(deps.updateState).catch((error: Error) => error)
  const filled = fillInstall(template, deps.cwd)
    .replaceAll(DEPLOYED_PLACE, deployedLine(update))
  const brief = retroBrief(filled, {
    database: `deno task engine:retro-sql "<query>"`,
    state: deps.state,
    commands: RETRO_COMMANDS,
  }, await deps.kinds())
  const { body, accountUnavailable } = await deps.start(retroInput(brief, deps.cwd))
  if (!body.success) {
    if (accountUnavailable) return { code: 0, text: `${expired}\nretro: ${body.error}` }
    throw new Error(body.error)
  }
  return { code: 0, text: `${expired}\nretro: started ${JSON.stringify(body.output)}` }
}

/**
 * Holds {@link RetroDeps.alone} from the first check to the start, so two calls at once start one
 * retro; the second exits with 0. Exits with 0 at once when the day needs no retro
 * ({@link doneForToday}), before the expiry, so a later pass cannot expire the lessons a running
 * retro reads. Else it expires lessons, then stops on {@link retroStops} with exit 0, else sets up
 * the run's read-only database role and starts the retro run. A start refused for an unavailable account is a stop too: the timer tries again. A
 * missing `ENGINE_BRIEFS_DIR`, an unreadable template, a failed query, a role it cannot set up or
 * any other failed start is exit code 1.
 */
export async function main(args: readonly string[], deps: RetroDeps): Promise<RetroOutcome> {
  if (args.length > 0) return { code: 2, text: `usage: engine:retro (it takes no arguments)` }
  try {
    // Checked first, so a unit without it fails on a stopped day too.
    const path = `${briefsDir(deps.env)}/${RETRO_TEMPLATE}`
    return await deps.alone(() => runRetro(path, deps)) ??
      { code: 0, text: `retro: another start is under way` }
  } catch (error) {
    return { code: 1, text: `the retro could not run: ${(error as Error).message}` }
  }
}
