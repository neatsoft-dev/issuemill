/**
 * `deno task engine:retro`, the old `agent-run retro` (docs/engine-lessons.md): it expires lessons,
 * checks the retro's stops, then starts one Read run on the retro's brief through the run
 * lifecycle, which lives in its own unit with its own deadline. Every machine access is a port, so
 * the tests start no run.
 *
 * @module
 */
import type postgres from "postgres"
import { DAILY_BUDGET_USD, overBudget, projectOf, RunMode } from "@domain/engine"
import type { EnvReader } from "@spy4x/platform/server/process"
import { spentToday, type Usage } from "@server/engine-queue/mirror.ts"
import { ownUsage, readOwnPause, type UsageRow } from "@server/engine-queue/own-settings.ts"
import { guard } from "@server/engine-queue/starter.ts"
import { SESSION_STOP, WEEKLY_STOP } from "@server/engine-queue/stops.ts"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import { readRunAccount } from "@server/engine-settings/groups.ts"
import { retroBrief } from "./brief.ts"
import type { LessonGroup } from "./lessons.ts"

/** The pause the engine sets after two failed tick runs; it does not stop the retro. */
export const FAILURE_PAUSE = `two tick runs failed in a row`

/**
 * The retro template's file name, in the {@link briefsDir} folder: this folder's `retro-brief.md`,
 * which names only this engine's commands and tables.
 */
export const RETRO_TEMPLATE = `retro-brief.md`

/** The run's name, which {@link RetroDeps.lastRetro} looks for too. */
export const RETRO_NAME = `retro`

/** A retro started this recently, running or ended, keeps a second one from starting. */
export const RETRO_REPEAT_MS = 20 * 3_600_000

/** The retro run's limits, as the old engine's deadline; its last 8 retros cost $0.83–$2.99. */
export const RETRO_DEADLINE_SEC = 3_600
export const RETRO_BUDGET_MICROS = 10_000_000
export const RETRO_MAX_TURNS = 150

/** How the brief's `{{database}}` reads the engine's Postgres: each plain query read only, in
 * its container. The option stops an accidental write, not a deliberate one: the brief forbids that.
 */
export const RETRO_DATABASE =
  `docker exec -e PGOPTIONS='-c default_transaction_read_only=on' ringmaster-db psql -U app -d app -Atc "<query>"`

/** The brief's `## Commands` line. */
export const RETRO_COMMANDS =
  `agent-run is \`deno task engine:agent-run\`, with the commands note, link and lesson; ` +
  `lessons are also \`deno task engine:lesson\`; ` +
  `a decision row is \`deno task engine:experiment "<row>"\``

/**
 * What the read-only retro run may run besides the read tools (`--allowedTools`): the commands its
 * brief names. A Read run asks for nothing (`dontAsk`), so a command not listed here is refused.
 */
export const RETRO_ALLOW = [
  `Bash(docker exec -e PGOPTIONS='-c default_transaction_read_only=on' ringmaster-db psql:*)`,
  `Bash(systemctl --user list-timers:*)`,
  `Bash(systemctl --user status:*)`,
  `Bash(journalctl --user:*)`,
  `Bash(gh issue list:*)`,
  `Bash(gh issue view:*)`,
  `Bash(gh issue create:*)`,
  `Bash(gh issue comment:*)`,
  `Bash(gh pr list:*)`,
  `Bash(gh pr view:*)`,
  `Bash(gh search:*)`,
  `Bash(gitleaks stdin:*)`,
  `Bash(deno task engine:agent-run:*)`,
  `Bash(deno task engine:lesson:*)`,
  `Bash(deno task engine:experiment:*)`,
]

/** What the command needs from the machine. */
export interface RetroDeps {
  env: EnvReader
  /** Closes the expired lessons; answers how many. */
  expire(): Promise<number>
  /** What `systemctl --user is-active` printed for the old engine; throws if it never ran. */
  oldEngineState(): Promise<string>
  /** Why a running deploy refuses starts (`deploy-marker.ts`), or null. */
  deployRefusal(): Promise<string | null>
  /** Why the new engine is paused (`engine_pause`), or null. */
  ownPause(): Promise<string | null>
  /** What both engines spent on today's engine day, in millionths of a dollar. */
  spentMicros(): Promise<number>
  /** The daily budget in dollars. */
  budgetUsd(): Promise<number>
  /** The run's account's usage as the queue reads it (`ownUsage`), or null when it is unknown. */
  usage(): Promise<Usage | null>
  /** When the newest run named {@link RETRO_NAME} started, or null. */
  lastRetro(): Promise<Date | null>
  /** Every open lesson kind, most minutes first. */
  kinds(): Promise<LessonGroup[]>
  /** A file's text, or null when it is missing. */
  readText(path: string): Promise<string | null>
  /** Starts one run through the lifecycle. */
  start(input: StartInput): Promise<Outcome>
  now(): Date
  /** The engine's state folder, which `{{state}}` names. */
  state: string
  /** The deployed checkout the run starts in, where the brief's `deno task`s are defined. */
  cwd: string
}

/**
 * The retro's database reads, on the new engine's own tables. The usage is that of the account the
 * run in `cwd` signs in as (`readRunAccount`, as the lifecycle picks it); none for a project with
 * no account, whose run would not start.
 */
export function retroReads(
  sql: postgres.Sql,
  now: () => Date,
  cwd: string,
): Pick<RetroDeps, `ownPause` | `spentMicros` | `budgetUsd` | `usage` | `lastRetro`> {
  return {
    ownPause: () => readOwnPause(sql, now()),
    spentMicros: () => spentToday(sql, now()),
    budgetUsd: async () => {
      const [row] = await sql<{ usd: number }[]>`SELECT usd FROM daily_budget`
      return row?.usd ?? DAILY_BUDGET_USD
    },
    usage: async () => {
      const { account } = await readRunAccount(sql, projectOf(null, cwd))
      const [row] = await sql<UsageRow[]>`
        SELECT session, weekly, read_at, session_resets_at, weekly_resets_at
          FROM engine_usage WHERE account = ${account}`
      return ownUsage(row, now())
    },
    lastRetro: async () => {
      const [row] = await sql<{ at: Date | null }[]>`
        SELECT MAX(started_at) AS at FROM runs WHERE name = ${RETRO_NAME}`
      return row?.at ?? null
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

/** Why a pause stops the retro, or null: any pause, unless two failed tick runs set it. */
export function retroStop(paused: string | null): string | null {
  return paused && !paused.startsWith(FAILURE_PAUSE) ? `paused: ${paused}` : null
}

/** `$12.34` from millionths of a dollar. */
const dollars = (micros: number) => `$${(micros / 1e6).toFixed(2)}`

/**
 * Why the retro starts nothing today, or null, checked in this order: the old engine may run or a
 * deploy runs; the own pause; today's spend reached the budget; session or weekly usage is high; a
 * retro started within {@link RETRO_REPEAT_MS}. Unknown usage does not stop it: a once-a-day job is
 * not lost to a stale usage read.
 */
export async function retroStops(deps: RetroDeps): Promise<string | null> {
  const old = await guard(deps)
  if (old) return old
  const paused = retroStop(await deps.ownPause())
  if (paused) return paused
  const [spent, budget] = [await deps.spentMicros(), await deps.budgetUsd()]
  if (overBudget(spent, budget)) return `today's ${dollars(spent)} reached the $${budget} budget`
  const usage = await deps.usage()
  if (usage && usage.session >= SESSION_STOP) return `session usage at ${usage.session}%`
  if (usage && usage.weekly >= WEEKLY_STOP) return `weekly usage at ${usage.weekly}%`
  const last = await deps.lastRetro()
  if (last && deps.now().getTime() - last.getTime() < RETRO_REPEAT_MS) {
    return `one already ran at ${last.toISOString()}`
  }
  return null
}

/** The retro run, in the deployed checkout, on `brief`. */
export const retroInput = (brief: string, cwd: string): StartInput => ({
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

/**
 * Expires lessons first, as the old retro did, then stops on {@link retroStops} with exit 0, else
 * starts the retro run. A missing `ENGINE_BRIEFS_DIR`, an unreadable template, a failed query or a
 * start that answers a failure is exit code 1.
 */
export async function main(args: readonly string[], deps: RetroDeps): Promise<RetroOutcome> {
  if (args.length > 0) return { code: 2, text: `usage: engine:retro (it takes no arguments)` }
  try {
    // Checked first, so a unit without it fails on a stopped day too.
    const path = `${briefsDir(deps.env)}/${RETRO_TEMPLATE}`
    const expired = `Expired ${await deps.expire()} lessons.`
    const stop = await retroStops(deps)
    if (stop) return { code: 0, text: `${expired}\nretro: ${stop}` }
    const template = await deps.readText(path)
    if (template === null) throw new Error(`no retro template at ${path}`)
    const brief = retroBrief(template, {
      database: RETRO_DATABASE,
      state: deps.state,
      commands: RETRO_COMMANDS,
    }, await deps.kinds())
    const { body } = await deps.start(retroInput(brief, deps.cwd))
    if (!body.success) throw new Error(body.error)
    return { code: 0, text: `${expired}\nretro: started ${JSON.stringify(body.output)}` }
  } catch (error) {
    return { code: 1, text: `the retro could not run: ${(error as Error).message}` }
  }
}
