/**
 * A run's life (docs/engine-runs.md): `start` records it and launches its unit, `supervise` is the
 * unit's main process and runs Claude Code, `finish` runs after it however it ended, and `stop`,
 * `wait` and `status` act on runs from outside. Only `start` starts anything; its callers are the
 * `engine:run start` command and the dispatcher's starter (`@server/engine-queue/starter.ts`).
 *
 * @module
 */
import postgres from "postgres"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import type { EnvReader } from "@spy4x/platform/server/process"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type Pusher, type PushOutcome } from "@server/engine-pushes/+lib.ts"
import { answerLink } from "@server/engine-asks/+lib.ts"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { pushRunAsks } from "./asks.ts"
import { closeWithSteps, doClosingStep } from "./closing.ts"
import type { AccountFilesPort, SignInReading } from "./account-token.ts"
import { type Agent, agentOf, type AgentPaths, offeredAccounts } from "./agent.ts"
import { agyPath } from "./agy.ts"
import { rememberLeadRefusals } from "./codex-refusal.ts"
import { QuotaSource } from "./quota-history.ts"
import { saveUsage } from "./usage.ts"
import { deadlineWrapText, handoffText, wrapUpText } from "./claude-args.ts"
import { freezeMeter } from "./freeze-meter.ts"
import { answerStatus, finalStatus } from "./final-status.ts"
import { readRunRefusal, readSpentAccounts } from "./limit-refusal.ts"
import type { RunFilesPort } from "./files.ts"
import { failedText, removeLeftovers } from "./leftovers.ts"
import { githubText } from "./github-text.ts"
import { type Harness, rulesThenBrief, runProject } from "./harness.ts"
import { PROMPT_MAX_BYTES } from "./flags.ts"
import { callMicros } from "./cost.ts"
import { ingest } from "./ingest.ts"
import type { StreamState } from "./stream.ts"
import { warnOver } from "./pushes.ts"
import {
  accountOutsideGroup,
  DEFAULT_ACCOUNT,
  failureHold,
  type FollowUpCause,
  groupPauseStop,
  isRepo,
  limitHold,
  noSignIn,
  type OfferedAccount,
  OLD_REPO,
  OTHER,
  pauseHold,
  placeRun,
  Provider,
  PROVIDER_NAMES,
  REPO,
  RunMode,
  signInHold,
  WORKSPACE,
} from "@domain/engine"
import { readProjectChecks } from "@server/engine-settings/checks.ts"
import { ownerRepo } from "@server/engine-settings/install.ts"
import { readAccountProvider } from "@server/engine-settings/account.ts"
import { readAccountPauses, readGroupAccountPauses } from "@server/engine-settings/account-pause.ts"
import {
  readAccountGroupPause,
  readProjectGroupPause,
} from "@server/engine-settings/group-pause.ts"
import { readAccountGroupHold, readRunAccount } from "@server/engine-settings/groups.ts"
import type { GroupPool } from "@server/engine-settings/project-pool.ts"
import {
  ClosingStep,
  DEADLINE_STOP,
  DEADLINE_WRAP_MIN_DEADLINE_SEC,
  DEADLINE_WRAP_SEC,
  GRACEFUL_STOP_SEC,
  HANDOFF_AT_SEC,
  HANDOFF_MIN_DEADLINE_SEC,
  INGEST_POLL_MS,
  isNonLocalRun,
  KEPT_ENV,
  notesDir,
  type Run,
  RUN_LOCALE,
  RunEventKind,
  runFiles,
  RunStatus,
  STATUS_NAMES,
  STOP_LOG_SEC,
  STOP_POLL_MS,
  STOP_RESEND_SEC,
  unitName,
} from "./run.ts"
import type { Runner } from "./runner.ts"
import { deliverMessages } from "./message-request.ts"
import { sendRunPushes } from "./push-request.ts"
import { recordStop } from "./stop-request.ts"
import {
  addEvent,
  closeRun,
  getRun,
  ingestState,
  insertRun,
  lastEvent,
  NoLeadRoom,
  PlacedElsewhere,
  type RunAdmission,
  runningRuns,
} from "./store.ts"

/** Everything that touches the machine, injected so the tests run none of it. */
export interface EngineDeps {
  /**
   * Bounded reads of the accounts' sign-in folders on the host: an agent whose stream carries no
   * usage reads it from its own files there (`Agent.readLimits`).
   */
  accountFiles: AccountFilesPort
  /** The command shims' folder (`infra/bin`), first on every run's `PATH`. */
  binDir: string
  /** When the machine booted, or `null` when it cannot say. */
  bootedAt(): Promise<Date | null>
  /**
   * Runs `docker` with these arguments and never throws (`runCommand`'s shape): `finish` removes
   * the run's containers with it.
   */
  docker(args: string[]): Promise<RunCommandResult>
  /** Variables the engine's own commands in a unit need: where Postgres is, the runs folder. */
  engineEnv: Record<string, string>
  env: EnvReader
  /**
   * Runs a command to its end in exactly the environment `env`, nothing inherited: the
   * supervisor's agent. The environment never shows on a command line. `signal` ends a command
   * that has a time limit; the agent has none.
   */
  exec(
    argv: string[],
    env: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<RunCommandResult>
  files: RunFilesPort
  /**
   * The installation's harness (`harness.ts`), read when a run's agent starts; `null` for
   * `machine`. Throws when it cannot be read, and the run fails without starting the agent.
   */
  harness(): Promise<Harness | null>
  /** Writes one line to the engine's log (the unit's journal); never throws. */
  log(line: string): void
  now(): Date
  /** Trusted project directions from the memory repository, for the agent's private input only. */
  projectDirections(repo: string): Promise<string>
  /** Sends one push to the engine's topic; never throws (`@server/engine-pushes/send.ts`). */
  push: Pusher
  runner: Runner
  /** The folder of every run's files. */
  runsDir: string
  /** The engine's own command line before its subcommand; its first word is an absolute path. */
  self: string[]
  /**
   * Applies an ended run's answer to the queue item it claimed, or a planning run's to its
   * repository's queue (`@server/engine-queue/settle.ts`).
   */
  settle(run: Run): Promise<void>
  /** Whether systemd, of the machine or of this user, is stopping: a reboot, shutdown or logout. */
  shuttingDown(): Promise<boolean>
  /**
   * What signs `provider`'s agent in as account `account` (an `AccountName`), read from the host
   * when asked (`Agent.readSignIn`); none, with its cause when known, without a sign-in. Never
   * logged, stored or printed.
   */
  signIn(provider: Provider, account: string): Promise<SignInReading>
  /** Waits `ms`, or less when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>
  sql: postgres.Sql
}

/** A command's outcome: its exit code and the one JSON value it prints. */
export interface Outcome {
  code: number
  /** Internal launch signal. Keep private account details in the CLI body only. */
  accountUnavailable?: boolean
  body: { success: true; output: unknown } | { success: false; error: string }
}

const ok = (output: unknown, code = 0): Outcome => ({ code, body: { success: true, output } })
const fail = (error: string, code = 1): Outcome => ({ code, body: { success: false, error } })
const unavailable = (error: string): Outcome => ({ ...fail(error), accountUnavailable: true })

/** A run that is younger than this may still be starting its unit, so it is never closed. */
const YOUNG_MS = 60_000

/** How often `wait` looks. */
export const WAIT_POLL_MS = 10_000

/** What `start` takes, checked already (`flags.ts`). */
export interface StartInput extends RunAdmission {
  account?: string
  name: string
  mode: RunMode
  model: string
  effort: string
  cwd: string
  deadlineSec: number
  budgetMicros: number
  maxTurns: number
  allow: string[]
  brief: string
  /** The run's id, when the caller recorded it before the start; a new one otherwise. */
  id?: string
  /** The issue or pull request it works on, `owner/repo#n`. */
  issue?: string
  /** Why the starter starts it, for a follow-up run; none for a fresh one. */
  cause?: FollowUpCause
  /** The run whose Claude session it continues, forked under its own id (`runs.resume_id`). */
  resume?: string
  /** The start event's text, for a brief that must stay private; the brief's start otherwise. */
  startNote?: string
  /** A read run that gets no built-in tools, but `Read` for an `image` (`Run.noTools`). */
  noTools?: boolean
  /** The picture of a chat question, written to the run's folder. */
  image?: Uint8Array
}

/** Each mode's name, as the CLI prints it. */
const MODE_NAMES: Record<RunMode, string> = {
  [RunMode.Read]: `read`,
  [RunMode.Write]: `write`,
  [RunMode.Lead]: `lead`,
  [RunMode.Plan]: `plan`,
}

/** A run as the CLI prints it. */
export function runView(run: Run) {
  return {
    ...run,
    status: STATUS_NAMES[run.status],
    mode: MODE_NAMES[run.mode],
  }
}

/**
 * The run's id under both names: the engine's commands read one, a lead's brief names the other.
 */
const runIdEnv = (id: string) => ({ ENGINE_RUN_ID: id, AGENT_RUN_ID: id })

/** Cap parallel Deno tests across both clean environments, keeping a lower launch limit. */
function denoJobs(env: EnvReader): string {
  const jobs = Number(env.get(`DENO_JOBS`))
  return Number.isInteger(jobs) && jobs > 0 && jobs < 4 ? String(jobs) : `4`
}

/** Kept variables of the engine's own environment, for a unit or the usage read. */
export function keptEnv(env: EnvReader): Record<string, string> {
  const kept: Record<string, string> = {}
  for (const name of KEPT_ENV) {
    const value = env.get(name)
    if (value !== undefined) kept[name] = value
  }
  return kept
}

/**
 * What only a read run gets. The database's address, since its engine tasks (`engine:lesson`)
 * connect to it; a write run never gets it: it runs the repository's integration tests in
 * worktrees, and an address pointing at the engine's own Postgres would aim those tests at it.
 * And the owner's `harness-rules` gh shim ({@link GH_SHIM_DIR}) first on `PATH`: without it the
 * mod rewrites every Bash command to put the shim there, no `--allowedTools` prefix rule matches
 * the rewrite, and `dontAsk` refused every command a read run's brief names. With it the mod keeps
 * the command as written, and a post still goes through the shim's scan.
 */
export function readRunEnv(env: EnvReader, mode: RunMode): Record<string, string> {
  const extra: Record<string, string> = {}
  if (mode !== RunMode.Read) return extra
  for (const name of [`DB_HOST`, `DB_PORT`]) {
    const value = env.get(name)
    if (value) extra[name] = value
  }
  return { ...extra, ...ghShimEnv(env) }
}

/**
 * `PATH` with the owner's `harness-rules` gh shim ({@link GH_SHIM_DIR}) first, so every `gh issue`
 * or `gh pr` post the child makes goes through the shim's secrets scan. Empty without `HOME`.
 */
export function ghShimEnv(env: Pick<EnvReader, `get`>): Record<string, string> {
  const home = env.get(`HOME`)
  return home ? { PATH: pathWith(`${home}/${GH_SHIM_DIR}`, env.get(`PATH`)) } : {}
}

/**
 * The `harness-rules` mod's gh shim folder under `HOME`, as the mod names it (its `GH_SHIM_DIR`).
 */
export const GH_SHIM_DIR = `.claude/mods/harness-rules/bin`

/** `path` with `dir` first and nowhere else. */
function pathWith(dir: string, path = ``): string {
  return [dir, ...path.split(`:`).filter((d) => d && d !== dir)].join(`:`)
}

/** Where {@link start} places a run, or why it places none. */
export type RunTarget =
  | { problem: null; target: OfferedAccount; pool?: GroupPool; reason?: string }
  /** `target`: the account the run was meant for, or `null` when its project has none. */
  | { problem: string; unavailable: boolean; target: OfferedAccount | null }

/**
 * The account and agent a run of `input` starts on at `now`. In a project it is the next account
 * of the group's pool by weight (`readGroupPools`); a named account, and a resumed run's own, is
 * the only candidate, and one outside the project's group is refused. When none can be placed,
 * `target` is the named account, else the group's first by name, else `null`, and `problem` the
 * named account's pause, hold or missing sign-in, else the group's reason.
 */
export async function runTarget(
  sql: postgres.Sql | postgres.TransactionSql,
  input: Pick<StartInput, `mode` | `issue` | `cwd` | `account` | `resume`>,
  now: Date,
): Promise<RunTarget> {
  const prior = input.resume ? await getRun(sql, input.resume) : null
  if (input.resume && prior?.provider !== Provider.Claude) {
    return { problem: NO_RESUME, unavailable: false, target: null }
  }
  if (prior && input.account && input.account !== prior.account) {
    const problem = `only the original Claude account can resume a session`
    return { problem, unavailable: false, target: null }
  }
  const project = runProject(input.issue ?? null, input.cwd)
  const signIn = await readRunAccount(sql, project, { now, account: input.account })
  const { pool } = signIn
  const named = prior?.account ?? input.account
  const account = named ?? signIn.account ?? pool?.members.keys().next().value
  const target = account ? { account, provider: await readAccountProvider(sql, account) } : null
  if (signIn.problem !== null) return { problem: signIn.problem, unavailable: false, target }
  if (pool && named && !pool.members.has(named)) {
    return { problem: accountOutsideGroup(named), unavailable: false, target }
  }
  const stop = pool && (named ? pool.members.get(named) : pool.reason)
  // Only a group with no account has no target, and its reason says so.
  if (stop || !target) return { problem: stop!, unavailable: true, target }
  const candidates = pool && named
    ? { available: pool.available.filter((entry) => entry.account === named) }
    : pool
  const placement = placeRun(input.mode, target.account, target.provider, candidates)
  if (placement) {
    const reason = input.resume
      ? `resumed session`
      : input.account
      ? `named account`
      : placement.reason
    return {
      problem: null,
      target: { account: placement.account, provider: placement.provider },
      pool,
      reason,
    }
  }
  // Outside a project there is no pool to say why, so the group's or account's own pause or hold does.
  const own = pool ? null : await groupPauseReason(sql, target.account, project, now) ??
    await pauseReason(sql, target.account, now) ??
    await holdReason(sql, target.account, now)
  return { problem: own ?? noneEligible(input.mode), unavailable: true, target }
}

/** Why no account of a group may take a run in `mode` when none is paused or held. */
const noneEligible = (mode: RunMode) =>
  `no eligible account in the group pool for ${MODE_NAMES[mode]}`

/** The pause of `account`'s or `project`'s live group in force at `now`, or `null`. */
async function groupPauseReason(
  sql: postgres.Sql | postgres.TransactionSql,
  account: string,
  project: string | null | undefined,
  now: Date,
): Promise<string | null> {
  const found = await readAccountGroupPause(sql, account, now) ??
    (project ? await readProjectGroupPause(sql, project, now) : null)
  return found
    ? groupPauseStop(found.group.name, found.pause.reason, found.pause.until?.toISOString() ?? null)
    : null
}

/** The pause of `account` in force at `now`, as the panel words it, or `null`. */
async function pauseReason(
  sql: postgres.Sql | postgres.TransactionSql,
  account: string,
  now: Date,
): Promise<string | null> {
  const pause = (await readAccountPauses(sql, now)).get(account)
  return pause ? pauseHold(account, pause.reason, pause.until?.toISOString() ?? null) : null
}

/** The usage-limit, sign-in or failure hold of `account` in force at `now`, or `null`. */
async function holdReason(
  sql: postgres.Sql | postgres.TransactionSql,
  account: string,
  now: Date,
): Promise<string | null> {
  const [held] = await sql<{ until: Date; failures: boolean; signIn: boolean }[]>`
    SELECT until, failures_wait_ms IS NOT NULL AS failures, sign_in AS "signIn"
      FROM engine_account_holds
     WHERE account = ${account} AND until > ${now}`
  if (!held) return null
  const reason = held.signIn ? signInHold : held.failures ? failureHold : limitHold
  return reason(account, held.until.toISOString())
}

/**
 * Whether a weight-placed run still belongs on `selected`, asked in the transaction that records
 * it. The group's lock comes first, so it sees the runs other starts of the group recorded
 * meanwhile. The `last` try only asks that `selected` may still start runs.
 */
async function stillPlaced(
  tx: postgres.TransactionSql,
  deps: EngineDeps,
  input: StartInput,
  group: string,
  selected: string,
  last: boolean,
): Promise<boolean> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('engine-group-pool:' || ${group}, 0))`
  const again = await runTarget(tx, input, deps.now())
  if (again.problem !== null) return false
  return again.target.account === selected ||
    last && !!again.pool?.available.some((entry) => entry.account === selected)
}

/**
 * Records a run, writes its brief and launches its unit. A unit that cannot start ends the run as
 * failed with an error event. A second lead on an issue a lead runs on is refused, and so is a run
 * whose project belongs to no group, whose named account is outside that group, or whose
 * selected account has no sign-in on the host, or is signed in there under
 * two agents, since the run could not tell which to start: each leaves no row, no files and no
 * unit, and other projects' runs go on. {@link runTarget} chooses the account and its agent. When
 * another start changed whose turn it is before this run was recorded, the run is placed again, in
 * `tries` tries at most. A Codex or Antigravity run cannot continue another run's session, so one
 * asked to is refused. A run of any mode is refused while the owner pauses its account
 * (`engine_account_pauses`). A read or planning run is also refused while its account has a hold
 * (`engine_account_holds`) that has not ended, saying until when: it would only meet the
 * provider's refusal. Outside a group's pool a hold refuses no write or lead: the queue and the
 * dispatcher hold those back.
 */
export async function start(deps: EngineDeps, input: StartInput, tries = 3): Promise<Outcome> {
  const placed = await runTarget(deps.sql, input, deps.now())
  if (placed.problem !== null) {
    return placed.unavailable ? unavailable(placed.problem) : fail(placed.problem)
  }
  const { pool, target: { account, provider } } = placed
  const project = runProject(input.issue ?? null, input.cwd)
  const groupPaused = await groupPauseReason(deps.sql, account, project, deps.now())
  if (groupPaused) return unavailable(groupPaused)
  const pause = await pauseReason(deps.sql, account, deps.now())
  if (pause) return unavailable(pause)
  // The dispatcher's room guard reads the group's limit itself, and survives failing to read it.
  if ((pool || input.account) && !input.hasRoom) {
    const hold = await readAccountGroupHold(deps.sql, account, deps.now())
    if (hold) return unavailable(hold)
  }
  if (input.mode === RunMode.Read || input.mode === RunMode.Plan) {
    const held = await holdReason(deps.sql, account, deps.now())
    if (held) return unavailable(held)
  }
  const agents = await hostAgents(deps, account)
  if (agents.length > 1) return fail(`${noSignIn(account)}: ${underTwoAgents(agents)}`)
  if (input.resume && provider !== Provider.Claude) return fail(NO_RESUME)
  const run: Run = {
    id: input.id ?? uuidV7(),
    name: input.name,
    mode: input.mode,
    model: input.model,
    effort: input.effort,
    cwd: input.cwd,
    deadlineSec: input.deadlineSec,
    budgetMicros: input.budgetMicros,
    maxTurns: input.maxTurns,
    allow: input.allow,
    issue: input.issue ?? null,
    startedAt: deps.now(),
    endedAt: null,
    status: RunStatus.Running,
    activity: null,
    costMicros: null,
    turns: null,
    result: null,
    cause: input.cause ?? null,
    account,
    provider,
    resumeId: input.resume ?? null,
  }
  const reading = await deps.signIn(agentOf(run).provider, account)
  if (reading.signIn === null) return fail(noSignIn(account, reading.cause))
  if (input.mode === RunMode.Lead) {
    const asking = { home: deps.env.get(`HOME`), own: account, runId: run.id, now: deps.now() }
    await rememberLeadRefusals(deps.sql, deps.accountFiles, asking, deps.log)
  }
  let brief = input.brief
  if (input.mode === RunMode.Lead) {
    brief += await unusableAccounts(deps.sql, account, deps.now())
  }
  if (!input.noTools && input.mode !== RunMode.Plan) brief += githubText()
  const placedFor = pool && !input.account && !input.resume
    ? (tx: postgres.TransactionSql) =>
      stillPlaced(tx, deps, input, pool.group, account, tries === 1)
    : undefined
  try {
    if (!await insertRun(deps.sql, run, input, placedFor)) {
      return fail(`a lead already runs on ${run.issue}`)
    }
  } catch (error) {
    if (error instanceof PlacedElsewhere) {
      return tries > 1 ? await start(deps, input, tries - 1) : unavailable(noneEligible(input.mode))
    }
    if (error instanceof NoLeadRoom) return fail(`no longer room for a lead`)
    throw error
  }
  const paths = runFiles(deps.runsDir, run.id)
  const started = await (async () => {
    try {
      await deps.files.makePrivateDir(deps.runsDir)
      await deps.files.makePrivateDir(paths.dir)
      await deps.files.makePrivateDir(paths.notes)
      await deps.files.writePrivate(paths.prompt, brief)
      if (input.image) await deps.files.writePrivate(paths.image, input.image)
    } catch (error) {
      return { success: false, error: `the run's files: ${(error as Error).message}` }
    }
    const note = input.startNote ??
      (placed.reason ? `account ${account}: ${placed.reason}\n${input.brief}` : input.brief).slice(
        0,
        300,
      )
    // Recovery can retire a registration if this launcher lost its session during file setup.
    const ready = await deps.sql.begin(async (tx) => {
      const [row] = await tx`SELECT status FROM runs WHERE id = ${run.id} FOR UPDATE`
      if (row.status !== RunStatus.Running) return false
      await addEvent(tx, run.id, RunEventKind.Start, note, deps.now())
      return true
    })
    if (!ready) return { success: false, error: `run closed before launch` }
    return await deps.runner.start({
      id: run.id,
      deadlineSec: run.deadlineSec,
      cwd: run.cwd,
      env: {
        ...keptEnv(deps.env),
        PATH: pathWith(deps.binDir, deps.env.get(`PATH`)),
        ...RUN_LOCALE,
        ...deps.engineEnv,
        DENO_JOBS: denoJobs(deps.env),
        ...runIdEnv(run.id),
      },
      main: [...deps.self, `supervise`, run.id, ...(input.noTools ? [`--no-tools`] : [])],
      stopPost: [...deps.self, `finish`, run.id],
    })
  })()
  if (!started.success) {
    await closeRun(deps.sql, run.id, RunStatus.Failed, deps.now())
    await addEvent(deps.sql, run.id, RunEventKind.Error, started.error ?? `no reason`, deps.now())
    return fail(`the run could not start: ${started.error}`)
  }
  return ok({ id: run.id, unit: unitName(run.id) })
}

/**
 * What a lead's brief ends with while accounts of its run's group are paused, or spent at their
 * usage limit: a section naming each once, its pause before its hold, else nothing. Their command
 * line refuses the call (`infra/scripts/account-shim.sh`). The run's own account is named for a
 * pause only ({@link readSpentAccounts}).
 */
async function unusableAccounts(sql: postgres.Sql, account: string, now: Date): Promise<string> {
  const pauses = await readGroupAccountPauses(sql, account, now)
  const paused = new Set(pauses.map((pause) => pause.account))
  const spent = (await readSpentAccounts(sql, account, now))
    .filter((hold) => !paused.has(hold.account))
  const entries = [
    ...pauses.map((pause) => ({
      ...pause,
      text: pauseHold(pause.account, pause.reason, pause.until?.toISOString() ?? null),
    })),
    ...spent.map((hold) => ({ ...hold, text: limitHold(hold.account, hold.until.toISOString()) })),
  ].sort((a, b) => a.account.localeCompare(b.account))
  if (!entries.length) return ``
  const lines = entries.map(({ provider, text }) => {
    const name = provider === null ? `` : `${PROVIDER_NAMES[provider]}: `
    return `- ${name}${text.replace(/\s+/g, ` `)}\n`
  })
  return `\n\n## Paused or spent accounts\n\n` +
    `Call none of these accounts: their command line refuses. ` +
    `Pick another reviewer.\n\n${lines.join(``)}`
}

/**
 * The agents `account` is signed in to on the host, read now as the dispatcher reads them
 * (`offeredAccounts`); none without `HOME`. The dispatcher offers a name under two agents under
 * neither, so its `engine_accounts` row is missing and `readAccountProvider` would answer Claude
 * Code.
 */
async function hostAgents(deps: EngineDeps, account: string): Promise<Provider[]> {
  const home = deps.env.get(`HOME`)
  if (!home) return []
  const offered = await offeredAccounts(deps.accountFiles, home)
  return offered.filter((entry) => entry.account === account).map((entry) => entry.provider)
}

/** Why a run on an account signed in under each of `agents` is refused at its start. */
const underTwoAgents = (agents: Provider[]) =>
  `it is signed in under two agents (${
    agents.map((agent) => PROVIDER_NAMES[agent]).join(`, `)
  }), so sign it out of one`

/** Why a Codex or Antigravity run that continues another run's session is refused at its start. */
export const NO_RESUME = `only a Claude Code run can continue another run's session`

/**
 * The shell line that feeds the brief to the agent's CLI and appends its output to the run's files,
 * which it creates private (600), as the brief is.
 */
const FEED = `umask 077; p=$1 e=$2 r=$3; shift 3; exec "$@" < "$p" >> "$e" 2>> "$r"`

/** Fresh private context on every launch, including a retry or a resumed worktree. */
async function projectContext(deps: EngineDeps, run: Run): Promise<string> {
  if (run.mode === RunMode.Read) return ``
  const project = runProject(run.issue, run.cwd)
  if (!run.issue && (project === OTHER || project === WORKSPACE)) return ``
  const slug = run.issue?.split(`#`)[0] ?? ownerRepo(project)
  const directions = await deps.projectDirections(isRepo(slug) ? REPO : slug)
  const checks = await readProjectChecks(deps.sql, isRepo(slug) ? OLD_REPO.split(`/`)[1] : project)
  const policy = checks.manualOnly
    ? `Manual merge only. This overrides all merge instructions below and in delegated work. ` +
      `Keep independent review and CI. Leave the PR open for a person to merge. Never merge, ` +
      `enable auto-merge or enter a train. After review, return parked with the PR in merge.`
    : ``
  const context = directions
    ? `Private project direction. Follow it and brief delegates on applicable constraints. ` +
      `Never publish this text.\n\n${directions}`
    : ``
  return [policy, context].filter(Boolean).join(`\n\n`)
}

/**
 * The file `supervise` feeds the agent: the brief (`prompt.md`) for Claude Code, which takes the
 * harness's rules as a flag, and for any agent without {@link Agent.stdin} on a read or planning
 * run or without a harness. Any other agent reads the harness's rules in front of the brief
 * ({@link rulesThenBrief}), in the form its `stdin` gives, from a file of their own written anew
 * each time, so `prompt.md` stays the brief and a second supervisor never adds the rules or the
 * wrapping twice. Throws when the brief is missing or over {@link PROMPT_MAX_BYTES}.
 */
async function agentPrompt(
  files: RunFilesPort,
  run: Run,
  agent: Agent,
  harness: Harness | null,
  paths: ReturnType<typeof runFiles>,
  context: string,
): Promise<string> {
  const rules = harness !== null && run.mode !== RunMode.Read && run.mode !== RunMode.Plan &&
      agent.provider !== Provider.Claude
    ? harness.rules
    : null
  if (!context && rules === null && !agent.stdin) return paths.prompt
  const brief = await files.readFrom(paths.prompt, 0, PROMPT_MAX_BYTES + 1)
  if (brief === null) throw new Error(`the brief is missing`)
  if (brief.length > PROMPT_MAX_BYTES) {
    throw new Error(`the brief is over ${PROMPT_MAX_BYTES} bytes`)
  }
  const decoded = new TextDecoder().decode(brief)
  const input = context ? `${context}\n\n${decoded}` : decoded
  const text = rules === null ? input : rulesThenBrief(rules, input)
  await files.writePrivate(paths.rulesPrompt, agent.stdin ? agent.stdin(text) : text)
  return paths.rulesPrompt
}

/**
 * The unit's main process: runs the run's agent ({@link agentOf}) in an empty environment plus the
 * kept variables, a read run's database address ({@link readRunEnv}) and its account's sign-in
 * (`Agent.signInEnv`), read from the host now. With no sign-in the run fails with an error event
 * and the agent never starts, so it never falls back to the machine's default login. While it runs
 * it, about once a minute reads its new events into the database and turns an overdue graceful stop
 * into an immediate one, and every {@link STOP_POLL_MS} stops a run at its deadline, frozen time
 * left out ({@link deadlineCheck}), acts on a stop asked from the API
 * ({@link stopCheck}), hands the owner's messages to the model and records those its hook has shown
 * ({@link deliverMessages}), and sends
 * the run's own pushes ({@link sendRunPushes}), once more after the agent exits.
 * Exits with the agent's code. `noTools` comes from the unit's `--no-tools` flag (`Run.noTools`),
 * and a read run whose folder holds an image gets `Run.imageDir`.
 */
export async function supervise(
  deps: EngineDeps,
  id: string,
  options: { noTools?: boolean } = {},
): Promise<Outcome> {
  const run = await getRun(deps.sql, id)
  if (!run) return fail(`no run ${id}`)
  if (run.status !== RunStatus.Running) return fail(`run ${id} is ${STATUS_NAMES[run.status]}`)
  const paths = runFiles(deps.runsDir, id)
  const account = run.account
  if (!account) return fail(`run has no account`)
  const agent = agentOf(run)
  /** A start failure: an Error event with `reason`, which never holds a command's output. */
  const failed = async (reason: string) => {
    await addEvent(deps.sql, id, RunEventKind.Error, reason, deps.now())
    return fail(reason)
  }
  if (agent.provider === Provider.Codex && run.mode === RunMode.Read) {
    return await failed(`Codex does not support read runs`)
  }
  const reading = await deps.signIn(agent.provider, account)
  const signIn = reading.signIn
  if (signIn === null) return await failed(noSignIn(account, reading.cause))
  let harness: Harness | null
  try {
    harness = await deps.harness()
  } catch (error) {
    return await failed(`the harness could not be read: ${(error as Error).message}`)
  }
  let prompt: string
  try {
    const context = await projectContext(deps, run)
    prompt = await agentPrompt(deps.files, run, agent, harness, paths, context)
  } catch (error) {
    return await failed(`the prompt could not be written: ${(error as Error).message}`)
  }
  let imageDir: string | undefined
  if (run.mode === RunMode.Read) {
    try {
      if (await deps.files.size(paths.image) !== null) imageDir = paths.dir
    } catch (error) {
      return await failed(`the image could not be read: ${(error as Error).message}`)
    }
  }
  const env = childEnv(deps.env, run, agent, signIn, paths)
  for (const file of agent.runFiles(paths)) await deps.files.writePrivate(file.path, file.text)
  const child = deps.exec([
    `/bin/sh`,
    `-c`,
    FEED,
    `sh`,
    prompt,
    paths.events,
    paths.stderr,
    ...agent.args(
      { ...run, noTools: options.noTools, imageDir },
      paths,
      harness,
      !!env.ANTHROPIC_API_KEY,
    ),
  ], env)
  const done = new AbortController()
  // A failed step is logged and tried again on the next tick: the run itself goes on.
  const every = async (ms: number, step: SuperviseStep, once: () => Promise<void>) => {
    while (!done.signal.aborted) {
      await deps.sleep(ms, done.signal)
      if (done.signal.aborted) break
      await once().catch((error) => deps.log(stepFailure(id, step, error)))
    }
  }
  const flag = { written: false }
  const frozenMs = freezeMeter(deps.now)
  const loops = Promise.all([
    every(INGEST_POLL_MS, `ingest`, () => watchOnce(deps, run, frozenMs)),
    every(STOP_POLL_MS, `stop-check`, () => stopCheck(deps, id, flag)),
    every(STOP_POLL_MS, `message`, () => deliverMessages(deps, id)),
    every(STOP_POLL_MS, `push`, () => sendRunPushes(deps, id)),
    every(STOP_POLL_MS, `deadline`, () => deadlineCheck(deps, run, frozenMs)),
  ])
  const outcome = await child
  done.abort()
  await loops
  // A push asked just before the agent exited still goes out.
  await sendRunPushes(deps, id).catch((error) => deps.log(stepFailure(id, `push`, error)))
  const code = outcome.code < 0 ? 1 : outcome.code
  return outcome.success ? ok({ id, code }) : fail(
    `${PROVIDER_NAMES[agent.provider]} exited with ${outcome.code}${
      outcome.error ? `: ${outcome.error}` : ``
    }`,
    code,
  )
}

/**
 * Agents get the kept variables of the engine’s own environment, a read run’s
 * extras ({@link readRunEnv}), the locale, the run's id, its notes folder, the agent's sign-in and its own variables
 * for the run's `paths` (`Agent.runEnv`). Nothing else of
 * the engine's environment reaches the child, so neither an API key nor another account's sign-in
 * the host may hold (`OPENAI_API_KEY`, `CODEX_API_KEY`, `ANTHROPIC_API_KEY`) ever does: the only
 * `ANTHROPIC_API_KEY` a child gets is its own Claude account's, from that account's `api-key`
 * file, never one from the engine's environment. An agent
 * other than Claude Code also gets the gh shim first on `PATH` ({@link ghShimEnv}): Claude Code
 * loads the owner's `harness-rules` mod, which puts the shim there itself; the others load no mod.
 */
export function childEnv(
  env: EnvReader,
  run: Run,
  agent: Agent,
  signIn: string,
  paths: AgentPaths,
): Record<string, string> {
  if (agent.provider === Provider.Codex && run.mode === RunMode.Read) {
    return { PATH: env.get(`PATH`) ?? `/usr/bin:/bin`, ...RUN_LOCALE, ...agent.signInEnv(signIn) }
  }
  const child: Record<string, string> = {
    ...keptEnv(env),
    ...readRunEnv(env, run.mode),
    ...(agent.provider === Provider.Claude ? {} : ghShimEnv(env)),
    ...RUN_LOCALE,
    DENO_JOBS: denoJobs(env),
    ...runIdEnv(run.id),
    AGENT_RUN_NOTES: notesDir(paths.dir),
    ...agent.signInEnv(signIn),
    ...agent.runEnv?.(paths),
  }
  // The merge guard needs the engine address even in read runs such as the retro.
  for (const name of [`DB_HOST`, `DB_PORT`]) {
    const value = env.get(name)
    if (value) child[`ENGINE_${name}`] = value
  }
  if (agent.provider === Provider.Antigravity) {
    child.PATH = agyPath(child.PATH ?? ``) || `/usr/bin:/bin`
  }
  return child
}

/** The supervisor's repeating steps. */
export type SuperviseStep = `ingest` | `stop-check` | `message` | `push` | `deadline`

/** The log line of a supervisor step that threw: one JSON object naming the run and the step. */
export function stepFailure(runId: string, step: SuperviseStep, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return JSON.stringify({ level: `error`, event: `supervise.step_failed`, runId, step, message })
}

/**
 * One minute of supervision: new events into the database, one urgent push the first time the
 * cost estimate passes the run alert, the wrap-up request ({@link askWrapUp}) and the handoff nudge
 * ({@link nudgeHandoff}), then a graceful stop older than {@link GRACEFUL_STOP_SEC} becomes an
 * immediate one, without waiting, since this runs inside the unit it stops.
 */
export async function watchOnce(
  deps: EngineDeps,
  run: Run,
  frozenMs: () => number = () => 0,
): Promise<void> {
  const events = runFiles(deps.runsDir, run.id).events
  const agent = agentOf(run)
  await ingest(deps.sql, deps.files, run.id, events, deps.now, false, readerOf(agent, run))
  // A usage that cannot be read never keeps the budget stop or the graceful stop from running.
  await readAgentLimits(deps, run).catch((error) =>
    deps.log(`watch: the usage of ${run.account} was not read: ${(error as Error).message}`)
  )
  const estimate = (await ingestState(deps.sql, run.id))?.estimate.micros ?? 0
  await warnOver(deps.sql, deps.push, run, estimate, `estimate`, deps.now())
  await askWrapUp(deps, run, frozenMs)
  await nudgeHandoff(deps, run, frozenMs)
  if (
    !agent.enforcesBudget && estimate > run.budgetMicros &&
    !await lastEvent(deps.sql, run.id, RunEventKind.Stop)
  ) {
    const usd = (run.budgetMicros / 1_000_000).toFixed(2)
    const why = `${BUDGET_STOP} (estimate over $${usd})`
    logStopFailure(deps, run.id, `ingest`, await stopNow(deps, run.id, why, false))
    return
  }
  const asked = await lastEvent(deps.sql, run.id, RunEventKind.StopRequest)
  if (!asked || await lastEvent(deps.sql, run.id, RunEventKind.Stop)) return
  if (deps.now().getTime() - asked.at.getTime() < GRACEFUL_STOP_SEC * 1000) return
  const why = `graceful stop deadline passed (${asked.detail})`
  logStopFailure(deps, run.id, `ingest`, await stopNow(deps, run.id, why, false))
}

/**
 * The start of the Stop event's detail when the supervisor stops a run of an agent that enforces
 * no budget itself (`Agent.enforcesBudget`) because its estimate passed the run's budget: `finish`
 * ends such a run `budget`, not `stopped`.
 */
export const BUDGET_STOP = `budget passed`

/**
 * Stops the unit once the run's own time, frozen time left out, reaches its deadline. A stop already
 * there wins: {@link stopCheck} sends a refused one again. With the database down the unit is still
 * asked to stop, since systemd's own limit lies a day further on.
 */
export async function deadlineCheck(
  deps: EngineDeps,
  run: Run,
  frozenMs: () => number = () => 0,
): Promise<void> {
  const worked = deps.now().getTime() - run.startedAt.getTime() - frozenMs()
  if (worked < run.deadlineSec * 1000) return
  try {
    if (await lastEvent(deps.sql, run.id, RunEventKind.Stop)) return
    const why = `${DEADLINE_STOP} (${run.deadlineSec} s of work)`
    logStopFailure(deps, run.id, `deadline`, await stopNow(deps, run.id, why, false))
  } catch (error) {
    deps.log(stepFailure(run.id, `deadline`, error))
    const sent = await deps.runner.stop(run.id, { wait: false })
    logStopFailure(deps, run.id, `deadline`, sent.success ? null : sent.error ?? STOP_FAILED)
  }
}

/** The stream reader of `run`'s agent, for `ingest`. */
const readerOf =
  (agent: Agent, run: Run) => (lines: readonly string[], state: StreamState | null) =>
    agent.readEvents(lines, run, state)

/**
 * Stores the usage of `run`'s account as its agent recorded it on the host, for an agent whose
 * stream carries none (`Agent.readLimits`); nothing for one whose stream does, or without a
 * sign-in or a reading yet.
 */
async function readAgentLimits(deps: EngineDeps, run: Run): Promise<void> {
  const agent = agentOf(run)
  if (!agent.readLimits) return
  const account = run.account ?? DEFAULT_ACCOUNT
  const { signIn } = await deps.signIn(agent.provider, account)
  if (signIn === null) return
  const files = { run: deps.files, account: deps.accountFiles }
  const observed = await agent.readLimits(files, signIn, runFiles(deps.runsDir, run.id).events)
  if (observed?.observedAt && observed.observedAt.getTime() <= deps.now().getTime()) {
    await saveUsage(deps.sql, account, observed.reading, observed.observedAt, QuotaSource.HostFiles)
  }
}

/**
 * The cost of the subagents `run`'s agent spawned itself (`Agent.readChildCost`), which its stream
 * does not count; 0 for an agent with none or without a sign-in. Only `finish` reads it, once: a
 * child's files can be large, so the supervisor's budget check each minute sees the parent alone.
 */
async function readChildCost(deps: EngineDeps, run: Run): Promise<number> {
  const agent = agentOf(run)
  if (!agent.readChildCost) return 0
  const { signIn } = await deps.signIn(agent.provider, run.account ?? DEFAULT_ACCOUNT)
  if (signIn === null) return 0
  const files = { run: deps.files, account: deps.accountFiles }
  return await agent.readChildCost(files, signIn, runFiles(deps.runsDir, run.id).events, run)
}

/**
 * Advises a lead run with a long deadline to hand off, once, {@link HANDOFF_AT_SEC} after its
 * launch, unless a stop or the wrap-up was asked already. The advice is the flag file's text and an
 * event, never a stop: a later graceful stop replaces the text. The flag comes first, because a
 * failed step is tried again on the next tick and an event without its flag would end the retries.
 */
async function nudgeHandoff(deps: EngineDeps, run: Run, frozenMs: () => number): Promise<void> {
  // The clock first: a freeze between the two calls then only makes the run look younger.
  const now = deps.now()
  const worked = now.getTime() - run.startedAt.getTime() - frozenMs()
  if (run.mode !== RunMode.Lead || run.deadlineSec <= HANDOFF_MIN_DEADLINE_SEC) return
  if (worked < HANDOFF_AT_SEC * 1000) return
  const [settled] = await deps.sql`
    SELECT 1 FROM run_events
    WHERE run_id = ${run.id} AND kind IN (${RunEventKind.StopRequest}, ${RunEventKind.StopNowRequest},
      ${RunEventKind.Stop}, ${RunEventKind.HandoffNudge}, ${RunEventKind.DeadlineWrap})
    LIMIT 1`
  if (settled) return
  await deps.files.writePrivate(runFiles(deps.runsDir, run.id).stopFlag, handoffText(now))
  const detail = `${HANDOFF_AT_SEC / 60} min of work`
  await addEvent(deps.sql, run.id, RunEventKind.HandoffNudge, detail, now)
}

/**
 * Asks a run of any mode with a deadline longer than {@link DEADLINE_WRAP_MIN_DEADLINE_SEC} to wrap
 * up, once, in the last {@link DEADLINE_WRAP_SEC} before its deadline (frozen time added), unless a
 * stop was asked already. It replaces a handoff nudge's text. As with the nudge, the request is the
 * flag file's text and an event, flag first, and never a stop: {@link deadlineCheck} still ends the
 * run as `timeout`, which counts as a failed attempt.
 */
async function askWrapUp(deps: EngineDeps, run: Run, frozenMs: () => number): Promise<void> {
  const now = deps.now()
  const frozen = frozenMs()
  if (run.deadlineSec <= DEADLINE_WRAP_MIN_DEADLINE_SEC) return
  const deadline = new Date(run.startedAt.getTime() + run.deadlineSec * 1000 + frozen)
  if (deadline.getTime() - now.getTime() > DEADLINE_WRAP_SEC * 1000) return
  const [settled] = await deps.sql`
    SELECT 1 FROM run_events
    WHERE run_id = ${run.id} AND kind IN (${RunEventKind.StopRequest}, ${RunEventKind.StopNowRequest},
      ${RunEventKind.Stop}, ${RunEventKind.DeadlineWrap})
    LIMIT 1`
  if (settled) return
  const text = deadlineWrapText(now, deadline)
  await deps.files.writePrivate(runFiles(deps.runsDir, run.id).stopFlag, text)
  const detail = `cut at ${deadline.toISOString()}`
  await addEvent(deps.sql, run.id, RunEventKind.DeadlineWrap, detail, now)
}

/**
 * One look for a stop asked from the API, which cannot reach the host: a stop now that no stop
 * followed yet stops the unit at once, without waiting, since this runs inside it; a graceful stop
 * writes the wrap-up flag with the time it was asked, once per supervisor (`flag.written`). The
 * same text the CLI's `stop` writes, so writing it again changes nothing. A supervisor still here
 * {@link STOP_RESEND_SEC} after a stop asks systemd to stop its unit again, with no new event. The
 * first refused resend of a supervisor is logged, then one each {@link STOP_LOG_SEC}
 * (`flag.refusalLoggedAt`). One query.
 */
export async function stopCheck(
  deps: EngineDeps,
  id: string,
  flag: { written: boolean; refusalLoggedAt?: number },
): Promise<void> {
  const rows = await deps.sql<{ kind: number; at: Date; detail: string }[]>`
    SELECT DISTINCT ON (kind) kind, at, detail FROM run_events
    WHERE run_id = ${id} AND kind IN (${RunEventKind.StopRequest}, ${RunEventKind.Stop},
      ${RunEventKind.StopNowRequest})
    ORDER BY kind, id DESC`
  const latest = (kind: RunEventKind) => rows.find((row) => row.kind === kind)
  const stop = latest(RunEventKind.Stop)
  if (stop) {
    if (deps.now().getTime() - stop.at.getTime() < STOP_RESEND_SEC * 1000) return
    const sent = await deps.runner.stop(id, { wait: false })
    if (sent.success) return
    const at = deps.now().getTime()
    if (at - (flag.refusalLoggedAt ?? -Infinity) < STOP_LOG_SEC * 1000) return
    flag.refusalLoggedAt = at
    logStopFailure(deps, id, `stop-check`, sent.error ?? STOP_FAILED)
    return
  }
  const now = latest(RunEventKind.StopNowRequest)
  if (now) {
    const why = `stop now asked (${now.detail})`
    logStopFailure(deps, id, `stop-check`, await stopNow(deps, id, why, false))
    return
  }
  const asked = latest(RunEventKind.StopRequest)
  if (!asked || flag.written) return
  await deps.files.writePrivate(runFiles(deps.runsDir, id).stopFlag, wrapUpText(asked.at))
  flag.written = true
}

/** Why a run with no result ended stopped rather than failed, in its End event. */
const SHUTDOWN = `the machine is shutting down`
const RESTART = `the machine restarted`

/** What the End event of a run says when its unit ended without running `finish`. */
const GONE = `unit gone without finish`

/** systemd's `Result` (`SERVICE_RESULT` in `ExecStopPost`), or null when it is not one. */
function serviceResult(value: string | undefined): string | null {
  return value && /^[a-z-]{1,32}$/.test(value) ? value : null
}

/**
 * The unit's `ExecStopPost`: reads the last events, then records the status, the cost (the CLI's,
 * or the estimate when no result came or the CLI reports none, plus the cost of the subagents the
 * stream does not count: {@link readChildCost}) and the end time. Before the close it records the
 * messages the hook showed since the supervisor's last look, writing no new file
 * ({@link deliverMessages}). The close stores, in one transaction, the asks its answer holds, the
 * hold of an account refused at its limit and the steps still due ({@link closeWithSteps}). The
 * call that closes the run then does those steps: the run's own pushes not sent yet, the cost alert
 * when it was not sent yet, what its answer asks for, one `denied` lesson per command the run was
 * refused, and the hold of the run's account after two of its lead runs failed in a row. Between the
 * last two it moves the queue item the run claimed, and it pushes each new decision. A step it does
 * not finish stays due ({@link finishClosingSteps}). A run with no result, no
 * stop and no timeout that was cut off by a shutdown or a restart of the machine ends stopped. A
 * second call changes and sends nothing.
 *
 * @param gone what {@link activeRuns} knows of a unit that ended without its `finish`, when it
 *   finishes the run instead: systemd's `result` replaces `SERVICE_RESULT`, `restarted` says the
 *   run started before the machine's last boot, and the End event says the unit was gone
 */
export async function finish(
  deps: EngineDeps,
  id: string,
  gone?: { result: string; restarted: boolean },
): Promise<Outcome> {
  const paths = runFiles(deps.runsDir, id)
  const before = await getRun(deps.sql, id)
  if (!before) return fail(`no run ${id}`)
  // Only the call that closes the run: later, somebody else may have started the same project.
  if (await removeContainers(deps, id) && before.status === RunStatus.Running) {
    const failed = await removeLeftovers(deps, id)
    if (failed) await addEvent(deps.sql, id, RunEventKind.Error, failed, deps.now())
  }
  if (before.status === RunStatus.Running) {
    const reader = readerOf(agentOf(before), before)
    await ingest(deps.sql, deps.files, id, paths.events, deps.now, true, reader)
  }
  const run = (await getRun(deps.sql, id))!
  if (run.status !== RunStatus.Running) return ok({ id, status: STATUS_NAMES[run.status] })
  const agent = agentOf(run)
  // The account's last reading, so a refusal at its limit holds it until the reset that shows.
  await readAgentLimits(deps, run).catch((error) =>
    deps.log(`finish: the usage of ${run.account} was not read: ${(error as Error).message}`)
  )
  const stop = await lastEvent(deps.sql, id, RunEventKind.Stop)
  // The supervisor's stop at the deadline ends a run as systemd's own deadline does.
  const late = stop !== null && stop.detail.startsWith(DEADLINE_STOP)
  const systemd = late ? `timeout` : serviceResult(gone?.result ?? deps.env.get(`SERVICE_RESULT`))
  // The supervisor's stop at the budget ends a run as the CLI's own budget stop would, unless the
  // run wrote its answer first: then the answer and its status stand.
  const overBudget = !agent.enforcesBudget && stop !== null && stop.detail.startsWith(BUDGET_STOP)
  const stopped = stop !== null && !overBudget && !late
  const answer = run.result
  const result = overBudget && !answerStatus(answer) ? { subtype: `error_max_budget_usd` } : answer
  // A run cut off by a reboot or shutdown ends stopped, not failed, so by itself it costs its issue
  // no attempt; `settleRun` counts one only for the same work left unpushed twice in a row.
  const unanswered = !result && !stopped && systemd !== `timeout`
  const restarted = unanswered && gone?.restarted === true
  const shutdown = restarted || unanswered && await deps.shuttingDown().catch(() => false)
  const ingested = await ingestState(deps.sql, id)
  // A refusal at the usage limit ends a run limited, not failed; a stopped or timed-out run is
  // none.
  const refusal = stop !== null || systemd === `timeout` ? null : await readRunRefusal(
    deps.files,
    paths.events,
    ingested?.offset ?? 0,
    agent.readRefusal,
    paths.stderr,
  )
    .catch(() => null)
  const status = finalStatus(systemd, result, stopped, shutdown, refusal !== null)
  // Thinking whose message never came is in no call yet. That message's prompt is unknown, so it
  // is priced at the short-prompt rate, at the init line's model: `run.model` is only an alias.
  const stream = ingested?.stream
  const pending = stream?.model && stream.thinking
    ? callMicros(stream.model, { output_tokens: stream.thinking })
    : 0
  const estimate = (ingested?.estimate.micros ?? 0) + pending
  // A cost that cannot be read never keeps the run open: the estimate stands alone then.
  const children = await readChildCost(deps, run).catch((error) => {
    deps.log(`finish: the subagents' cost of ${id} was not read: ${(error as Error).message}`)
    return 0
  })
  const cost = run.result && agent.reportsCost ? run.costMicros : estimate + children || null
  const pushes: PushOutcome[] = []
  const asks: string[] = []
  let askError: string | null = null
  let lessonError: string | null = null
  let settleError: string | null = null
  let pauseError: string | null = null
  // What the hook showed since the supervisor's last look; an ended run gets no new file.
  await deliverMessages(deps, id, false).catch((error) =>
    deps.log(`finish: the read messages of ${id} were not recorded: ${(error as Error).message}`)
  )
  const stored = await closeWithSteps(deps, { ...run, status }, {
    cost,
    refusal: status === RunStatus.Limited ? refusal : null,
    end: (held) =>
      `${STATUS_NAMES[status]} (${
        restarted ? `${RESTART}, ` : shutdown ? `${SHUTDOWN}, ` : ``
      }${held}${gone ? `${GONE}, ` : ``}${systemd ?? `?`})`,
  })
  if (stored) {
    const ended = (await getRun(deps.sql, id))!
    /** Does a due step; one that fails stays due, and the event says what failed. */
    const step = async (due: ClosingStep, failure = `a push of the run was not sent`) => {
      if (!stored.steps.includes(due)) return null
      try {
        const sent = await doClosingStep(deps, ended, due)
        if (sent) pushes.push(sent)
        return null
      } catch (error) {
        const message = `${failure}: ${(error as Error).message}`.slice(0, 300)
        await addEvent(deps.sql, id, RunEventKind.Error, message, deps.now())
        return message
      }
    }
    // A push asked just before a stop or a deadline has no supervisor left to send it. No new one
    // can be asked of a closed run.
    await step(ClosingStep.RunPushes, `the run's pushes were not sent`)
    await step(ClosingStep.SignInNotice)
    await step(ClosingStep.OverAlert)
    await step(ClosingStep.AlertPush)
    await step(ClosingStep.GoodPush)
    askError = stored.askError
    asks.push(...stored.asks.map((ask) => ask.id))
    pushes.push(...await pushRunAsks(deps.sql, deps.push, stored.asks, answerLink(deps.env)))
    lessonError = await step(ClosingStep.Lessons, `the run's denied lessons were not recorded`)
    try {
      await deps.settle(ended)
    } catch (error) {
      // The run stays closed; the dispatcher settles it later (`settle-ended.ts`).
      settleError = `the run's queue item was not settled: ${(error as Error).message}`
        .slice(0, 300)
      await addEvent(deps.sql, id, RunEventKind.Error, settleError, deps.now())
    }
    pauseError = await step(ClosingStep.FailureHold, `the failure hold was not checked`)
    try {
      // closeRun announced the end before the steps above wrote the queue item and the hold, so an
      // open page reads again once they are in.
      await announceEngineChange(deps.sql, 1)
    } catch (error) {
      // A missed hint only delays a page; the run stays closed, and the event says what failed.
      const message = `the settled run was not announced: ${(error as Error).message}`
      await addEvent(deps.sql, id, RunEventKind.Error, message.slice(0, 300), deps.now())
    }
  }
  await deps.files.remove(paths.stopFlag).catch(() => {})
  await deps.files.removeDir(paths.notes).catch((error) =>
    deps.log(`finish: the notes of ${id} were not deleted: ${(error as Error).message}`)
  )
  const closed = STATUS_NAMES[(await getRun(deps.sql, id))!.status]
  return ok({
    id,
    status: closed,
    ...(pushes.length > 0 ? { pushes } : {}),
    ...(asks.length > 0 ? { asks } : {}),
    ...(askError ? { askError } : {}),
    ...(lessonError ? { lessonError } : {}),
    ...(settleError ? { settleError } : {}),
    ...(pauseError ? { pauseError } : {}),
  })
}

/**
 * Removes every container labelled `agent-run=<id>` (`infra/bin/docker` labels what a run starts),
 * stopped ones too, with their anonymous volumes. Idempotent. A docker that is missing or fails
 * records one error event, and `finish` goes on. Answers whether it succeeded.
 */
export async function removeContainers(deps: EngineDeps, id: string): Promise<boolean> {
  const listed = await deps.docker([`ps`, `-aq`, `--filter`, `label=agent-run=${id}`])
  const ids = listed.success ? listed.stdout.split(/\s+/).filter(Boolean) : []
  const removed = ids.length ? await deps.docker([`rm`, `-f`, `-v`, ...ids]) : listed
  if (!removed.success) {
    const reason = removed.stderr || removed.error || `exit ${removed.code}`
    const text = failedText(`containers`, reason)
    await addEvent(deps.sql, id, RunEventKind.Error, text, deps.now())
  }
  return removed.success
}

/** Stops run `id`'s unit at once and records why; the run's `finish` closes it. */
async function stopNow(
  deps: EngineDeps,
  id: string,
  why: string,
  wait: boolean,
): Promise<string | null> {
  await addEvent(deps.sql, id, RunEventKind.Stop, why, deps.now())
  const stopped = await deps.runner.stop(id, { wait })
  return stopped.success ? null : stopped.error ?? STOP_FAILED
}

/** What a failed stop with no words of its own reports. */
const STOP_FAILED = `the stop failed`

/** Logs a stop the runner refused inside the supervisor's `step`; `null` is a stop it took. */
function logStopFailure(
  deps: EngineDeps,
  id: string,
  step: SuperviseStep,
  error: string | null,
): void {
  if (error !== null) deps.log(stepFailure(id, step, error))
}

/**
 * The runs still going. A row marked running whose unit is gone (it ended before `finish` ran)
 * gets the {@link finish} it missed, with the unit's systemd result and whether the machine booted
 * since the run started, so its cost and containers are seen to and an answer it left in its events
 * still counts, pushes and asks. A finish that throws or fails is logged, and a row it left running
 * is closed here: as stopped when a stop was asked or the machine restarted, else as failed, with
 * its stored cost or else its stored estimate ({@link closeRun}), with the asks and closing steps
 * `finish` would store ({@link closeWithSteps}). Such a row's queue item moves on
 * and it counts toward its account's failure hold; a failure of the settle or of a step is logged
 * and the next row still goes on. A row under a minute old, or one whose unit systemd
 * cannot report, is kept rather than guessed. Another machine's row (`workerNode`) or a cloud run
 * (`place = RunPlace.Cloud`) is kept too, without asking: its unit is not here.
 */
export async function activeRuns(deps: EngineDeps): Promise<Run[]> {
  const active: Run[] = []
  const logError = (event: string, runId: string, error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    deps.log(JSON.stringify({ level: `error`, event, runId, message }))
  }
  let booted: Promise<Date | null> | undefined
  for (const run of await runningRuns(deps.sql)) {
    if (isNonLocalRun(run)) {
      active.push(run)
      continue
    }
    const state = await deps.runner.status(run.id)
    const young = deps.now().getTime() - run.startedAt.getTime() < YOUNG_MS
    if (!state || state.alive || young) {
      active.push(run)
      continue
    }
    booted ??= deps.bootedAt().catch(() => null)
    const bootedAt = await booted
    const restarted = bootedAt !== null && run.startedAt < bootedAt
    try {
      const finished = await finish(deps, run.id, { result: state.result, restarted })
      if (!finished.body.success) logError(`run.finish_failed`, run.id, finished.body.error)
    } catch (error) {
      logError(`run.finish_failed`, run.id, error)
    }
    // Only a finish that did not close the row leaves it to be closed here.
    const stop = await lastEvent(deps.sql, run.id, RunEventKind.Stop)
    // A stop at the deadline is no asked stop: it keeps costing the attempt a failed run does.
    const late = stop !== null && stop.detail.startsWith(DEADLINE_STOP)
    const status = !late && (stop || restarted) ? RunStatus.Stopped : RunStatus.Failed
    const cause = !stop && restarted ? `${RESTART}, ` : ``
    const why = `${STATUS_NAMES[status]} (${cause}${GONE}, ${state.result})`
    const left = (await getRun(deps.sql, run.id))!
    const stored = await closeWithSteps(deps, { ...left, status }, {
      refusal: null,
      end: () => why,
    })
    if (stored) {
      const ended = (await getRun(deps.sql, run.id))!
      const step = async (due: ClosingStep) => {
        try {
          await doClosingStep(deps, ended, due)
        } catch (error) {
          const failure = due === ClosingStep.FailureHold ? `failure_hold` : `closing_step`
          logError(`run.${failure}_failed`, run.id, error)
        }
      }
      const later = [ClosingStep.Asks, ClosingStep.FailureHold]
      for (const due of stored.steps.filter((due) => !later.includes(due))) await step(due)
      try {
        await pushRunAsks(deps.sql, deps.push, stored.asks, answerLink(deps.env))
      } catch (error) {
        logError(`run.ask_push_failed`, run.id, error)
      }
      try {
        await deps.settle(ended)
      } catch (error) {
        logError(`run.settle_failed`, run.id, error)
      }
      await step(ClosingStep.FailureHold)
      try {
        // As in finish: once the queue item and the hold are written.
        await announceEngineChange(deps.sql, 1)
      } catch (error) {
        logError(`run.announce_failed`, run.id, error)
      }
    }
  }
  return active
}

/**
 * Stops run `id`. Without `now` it asks the run to wrap up and park, once: a stop-request event and
 * the flag file its hook reads; the supervisor stops it at once after {@link GRACEFUL_STOP_SEC}.
 * With `now` it stops the unit and waits for it to go. A stop that outlasts that wait is still ok
 * once the run's row is closed: `finish` closes it before it pushes unpushed work (`rescue.ts`).
 * A running run of another machine (`workerNode`) or a cloud run (`place = RunPlace.Cloud`) is
 * refused: nothing here can stop it.
 */
export async function stop(deps: EngineDeps, id: string, now: boolean): Promise<Outcome> {
  const run = await getRun(deps.sql, id)
  if (!run) return fail(`no run ${id}`, 2)
  if (run.status === RunStatus.Running && isNonLocalRun(run)) {
    return fail(
      run.workerNode
        ? `run ${id} is on another machine and cannot be stopped from here`
        : `run ${id} is a cloud run and cannot be stopped from here`,
    )
  }
  const active = await activeRuns(deps)
  if (!active.some((run) => run.id === id)) {
    return ok({ id, status: STATUS_NAMES[(await getRun(deps.sql, id))!.status] })
  }
  if (!now) {
    const asked = await recordStop(deps.sql, id, false, `engine:run stop`, deps.now())
    if (asked.added) {
      const at = new Date(asked.stop.askedAt)
      await deps.files.writePrivate(runFiles(deps.runsDir, id).stopFlag, wrapUpText(at))
    }
    return ok({ id, status: `stopping`, graceSec: GRACEFUL_STOP_SEC })
  }
  const error = await stopNow(deps, id, `engine:run stop --now`, true)
  if (error) {
    const { status } = (await getRun(deps.sql, id))!
    if (status === RunStatus.Running) return fail(`the stop failed: ${error}`)
    return ok({ id, status: STATUS_NAMES[status] })
  }
  // `finish` normally closes the row; if it never ran, the unit is gone now and this closes it.
  await activeRuns(deps)
  return ok({ id, status: STATUS_NAMES[(await getRun(deps.sql, id))!.status] })
}

/** The exit code `wait` gives a run that ended with `status`. */
export function waitCode(status: RunStatus): number {
  if (status === RunStatus.Done) return 0
  if (status === RunStatus.Blocked) return 3
  return 4
}

/**
 * Waits up to `timeoutSec` for run `id` to end, and answers it: exit code 0 when done, 3 when
 * blocked, 4 otherwise, and 124 when it still runs at the timeout.
 */
export async function wait(deps: EngineDeps, id: string, timeoutSec: number): Promise<Outcome> {
  const until = deps.now().getTime() + timeoutSec * 1000
  while (true) {
    await activeRuns(deps)
    const run = await getRun(deps.sql, id)
    if (!run) return fail(`no run ${id}`, 2)
    if (run.status !== RunStatus.Running) return ok(runView(run), waitCode(run.status))
    if (deps.now().getTime() >= until) return fail(`run ${id} is still running`, 124)
    await deps.sleep(Math.min(WAIT_POLL_MS, until - deps.now().getTime()))
  }
}

/** One run, or the active runs when no id is given. */
export async function status(deps: EngineDeps, id: string | undefined): Promise<Outcome> {
  if (id === undefined) return ok((await activeRuns(deps)).map(runView))
  const run = await getRun(deps.sql, id)
  return run ? ok(runView(run)) : fail(`no run ${id}`, 2)
}
