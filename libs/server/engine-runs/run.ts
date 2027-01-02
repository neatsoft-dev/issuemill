/**
 * A run of the new engine (docs/engine-runs.md): its shape, the finite sets it uses and the names
 * that keep it apart from the old instance's `agent-run-<id>` units and state.
 *
 * @module
 */
import { type FollowUpCause, type Provider, type RunMode, RunPlace, runUnit } from "@domain/engine"

/** Where a run stands. The numbers are stored in `runs.status`. */
export enum RunStatus {
  Running = 1,
  Done = 2,
  Parked = 3,
  Blocked = 4,
  Waiting = 5,
  Failed = 6,
  /** The run was stopped at its deadline: by its supervisor, or by systemd's backstop. */
  Timeout = 7,
  /** The CLI stopped at `--max-budget-usd`. */
  Budget = 8,
  /** The CLI stopped at `--max-turns`. */
  Turns = 9,
  /** Stopped by `stop --now`, or after a graceful stop's grace period. */
  Stopped = 10,
  /** Its provider refused it at its account's usage limit; its account waits for the reset. */
  Limited = 11,
}

/** One closing step, in the order `finish` does them; stored in `runs.closing_steps`. */
export enum ClosingStep {
  RunPushes = 1,
  SignInNotice,
  OverAlert,
  AlertPush,
  /** Retired: kept so `GoodPush`..`FailureHold` keep their stored numbers. */
  InjectionPush,
  GoodPush,
  /** Due only when the closing transaction could not store the asks. */
  Asks,
  Lessons,
  FailureHold,
}

/** What a `run_events` row records. The numbers are stored in `run_events.kind`. */
export enum RunEventKind {
  Start = 1,
  Error = 2,
  /** One tool call: the tool's name and its description, never its command. */
  Tool = 3,
  /** A graceful stop was asked: the flag file exists. */
  StopRequest = 4,
  /** The unit was stopped at once. */
  Stop = 5,
  End = 6,
  /** The run's cost passed `RUN_ALERT_USD`; its one urgent push was sent. */
  OverAlert = 7,
  /** A stop at once was asked from the API; the supervisor stops the unit when it sees it. */
  StopNowRequest = 8,
  /** A long lead run was advised to hand off: the flag file exists, and no stop was asked. */
  HandoffNudge = 9,
  /** The run's own progress note, from `engine:agent-run note`. */
  Note = 10,
  /** The run's deadline is near: it was asked to wrap up (the flag file exists); no stop. */
  DeadlineWrap = 11,
  /** The owner sent the run a message from the API; the detail is its text. */
  MessageRequest = 12,
  /** The hook showed a message to the agent; the detail is its request's event id. */
  MessageDelivered = 13,
  /** The run asked for a push with `engine:agent-run push`; the detail is the push as JSON. */
  PushRequest = 14,
  /** The supervisor handled a push request; the detail is its event id and what came of it. */
  PushSent = 15,
}

/** The lowercase name of each status, as the CLI prints it. */
export const STATUS_NAMES: Record<RunStatus, string> = {
  [RunStatus.Running]: `running`,
  [RunStatus.Done]: `done`,
  [RunStatus.Parked]: `parked`,
  [RunStatus.Blocked]: `blocked`,
  [RunStatus.Waiting]: `waiting`,
  [RunStatus.Failed]: `failed`,
  [RunStatus.Timeout]: `timeout`,
  [RunStatus.Budget]: `budget`,
  [RunStatus.Turns]: `turns`,
  [RunStatus.Stopped]: `stopped`,
  [RunStatus.Limited]: `limited`,
}

/** One run as the `runs` table stores it. */
export interface Run {
  id: string
  name: string
  mode: RunMode
  model: string
  effort: string
  cwd: string
  deadlineSec: number
  budgetMicros: number
  maxTurns: number
  /** Tools a read-only run may use besides the read tools (`--allowedTools`). */
  allow: string[]
  /** The issue or pull request it works on, `owner/repo#n`, or `null` for none. */
  issue: string | null
  startedAt: Date
  endedAt: Date | null
  status: RunStatus
  activity: string | null
  costMicros: number | null
  turns: number | null
  /** The run's structured answer plus the CLI result event's `subtype`; null until it ends. */
  result: Record<string, unknown> | null
  /**
   * The run whose Claude session this one continues (`runs.resume_id`), forked under this run's
   * id: a chat follow-up's. `null` for a fresh session.
   */
  resumeId: string | null
  /**
   * Why the starter started it, for a follow-up run (`runs.cause`). Written at the start and read
   * only by the report's SQL, so a run read back leaves it out.
   */
  cause?: FollowUpCause | null
  /**
   * The run gets no built-in tools at all, not even the read tools (`--tools ""`), except `Read`
   * when it has `imageDir`; only read runs use it. Nothing stores it: `start` adds `--no-tools` to the unit's `supervise` command when
   * its input asks for it, and `supervise` sets it from that flag, so a run read back leaves it out.
   */
  noTools?: boolean
  /**
   * The run's own folder, when it holds a chat question's image: a read run may then read that
   * folder (`--add-dir`), and with `noTools` it gets `Read` alone and no checkout. Nothing stores
   * it: `supervise` sets it when the image file exists.
   */
  imageDir?: string
  /**
   * The account it signs in as (`runs.account`): its project's, `personal` for a run of no
   * project. `start` sets it; a run read back always has it.
   */
  account?: string
  /**
   * The coding agent it starts (`runs.provider`): its account's, Claude Code's for a read or
   * planning run (`runPlacement`). `start` sets it; a run read back always has it, and a run
   * without it is Claude Code's.
   */
  provider?: Provider
  /**
   * The machine it runs on (`runs.worker_node`): `null` or unset is the engine's own host. Another
   * machine's run has no unit here, so this host never closes or stops it.
   */
  workerNode?: string | null
  /**
   * Where the run executes (`runs.place`): `RunPlace.Local` or unset is a systemd unit on this
   * host; `RunPlace.Cloud` is a cloud session with no unit here.
   */
  place?: RunPlace
  /** The branch a cloud run pushes to (`runs.cloud_branch`), or `null` for local runs. */
  cloudBranch?: string | null
  /** The cloud session identifier (`runs.cloud_session`), or `null` for local runs. */
  cloudSession?: string | null
}

/** Whether `run` executes off this host (on another machine or in the cloud). */
export function isNonLocalRun(run: Pick<Run, `workerNode` | `place`>): boolean {
  return Boolean(run.workerNode) || run.place === RunPlace.Cloud
}

/** How long a graceful stop waits for the run to wrap up before the supervisor stops it at once. */
export const GRACEFUL_STOP_SEC = 600

/** How long after its launch a lead run is advised to hand off. */
export const HANDOFF_AT_SEC = 90 * 60

/** A lead run gets the handoff nudge only with a deadline longer than this: 105 minutes. */
export const HANDOFF_MIN_DEADLINE_SEC = HANDOFF_AT_SEC + 900

/** How long before its deadline a run is asked to wrap up (`watchOnce`). */
export const DEADLINE_WRAP_SEC = 15 * 60

/** A run gets the wrap-up request only with a deadline longer than this: 30 minutes. */
export const DEADLINE_WRAP_MIN_DEADLINE_SEC = 2 * DEADLINE_WRAP_SEC

/**
 * How long all the pushes of one run's unpushed work may take together (`engine-queue/rescue.ts`):
 * a pre-push hook can run a full check. Here, so the unit's stop limit can outlast it without
 * engine-runs importing the queue.
 */
export const RESCUE_PUSH_MS = 10 * 60_000

/** How long each docker call of `finish`'s cleanup of what a run started may take. */
export const DOCKER_TIMEOUT_MS = 30_000

/** How long `finish` may go on starting docker calls that remove networks and volumes. */
export const LEFTOVERS_MS = 60_000

/** How often the supervisor reads new events into the database. */
export const INGEST_POLL_MS = 60_000

/** How often the supervisor looks for a stop asked from the API (docs/engine-runs.md). */
export const STOP_POLL_MS = 5_000

/**
 * A gap between two of the supervisor's looks at the clock longer than this was a freeze of the
 * machine's units, and no time of the run's (`freeze-meter.ts`).
 */
export const FREEZE_GAP_MS = 60_000

/**
 * The start of the Stop event's detail when the supervisor stops a run at its deadline: `finish` ends
 * such a run `timeout`, not `stopped`, and its page shows no stop, since nobody asked for one.
 */
export const DEADLINE_STOP = `deadline passed`

/** How old a stop must be before a supervisor still running asks systemd for it again. */
export const STOP_RESEND_SEC = 30

/** How often a supervisor logs a resent stop that systemd keeps refusing. */
export const STOP_LOG_SEC = 600

/**
 * Variables a run's process keeps; everything else the user manager holds is dropped. `HOME`
 * reaches Claude Code's sign-in, `PATH` the `claude` binary.
 */
export const KEPT_ENV = [
  `PATH`,
  `HOME`,
  `USER`,
  `XDG_RUNTIME_DIR`,
  `DBUS_SESSION_BUS_ADDRESS`,
] as const

/**
 * The locale every run gets in place of the host's, so a date or money test sees what CI sees: CI's
 * `denoland/deno` image sets no `LANG` and resolves `en-US`, which these give on this host too.
 */
export const RUN_LOCALE = { LANG: `en_US.UTF-8`, LC_ALL: `en_US.UTF-8` } as const

/** A run's systemd unit. Never `agent-run-<id>`: those are the old instance's. */
export function unitName(id: string): string {
  return runUnit(id)
}

/** The folder of a run's files (`prompt.md`, `events.jsonl`, `stderr.log`, the stop flag). */
export function runDir(runsDir: string, id: string): string {
  return `${runsDir}/${id}`
}

/**
 * The folder in a run's folder `dir` for what its agent writes for itself (the facts file, drafts,
 * logs). The agent reads the path from `AGENT_RUN_NOTES`, and `finish` deletes the folder.
 */
export function notesDir(dir: string): string {
  return `${dir}/notes`
}

/** The files of one run, inside {@link runDir}. */
export function runFiles(runsDir: string, id: string) {
  const dir = runDir(runsDir, id)
  return {
    dir,
    prompt: `${dir}/prompt.md`,
    /**
     * What an agent without a rules flag reads: the harness's rules, then `prompt.md`, in the
     * form the agent's CLI reads on standard input (`Agent.stdin`).
     */
    rulesPrompt: `${dir}/rules-prompt.md`,
    events: `${dir}/events.jsonl`,
    stderr: `${dir}/stderr.log`,
    /** The picture of a chat question; a run without one has no such file. */
    image: `${dir}/image.webp`,
    /** While it exists, a hook shows its text to the model after every tool call. */
    stopFlag: `${dir}/stop`,
    /**
     * The owner's messages, one file each: `<event id>.msg` until a hook has shown it to the
     * agent, then `<event id>.read`.
     */
    messages: `${dir}/messages`,
    notes: notesDir(dir),
  }
}
