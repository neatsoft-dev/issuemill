import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall, setPause } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  activeRuns,
  addEvent,
  agyStdin,
  agyTranscriptFile,
  askPush,
  BRIEF_MAX_BYTES,
  BUDGET_STOP,
  closeRun,
  ClosingStep,
  codexAgent,
  codexRunFiles,
  DEADLINE_STOP,
  DEADLINE_WRAP_MIN_DEADLINE_SEC,
  DEADLINE_WRAP_SEC,
  deadlineCheck,
  deadlineWrapText,
  deliverMessages,
  type EngineDeps,
  finish,
  freezeMeter,
  getRun,
  githubText,
  GRACEFUL_STOP_SEC,
  HANDOFF_AT_SEC,
  HANDOFF_MIN_DEADLINE_SEC,
  handoffText,
  type Harness,
  holdOnTwoFailures,
  ingest,
  INGEST_POLL_MS,
  ingestState,
  insertRun,
  messageFile,
  messageText,
  NO_RESUME,
  PROMPT_MAX_BYTES,
  QuotaSource,
  readRunStop,
  recordStop,
  rulesThenBrief,
  type Run,
  RUN_LOCALE,
  runCli as cliMain,
  RunEventKind,
  runEvents,
  runFiles,
  RunStatus,
  saveIngest,
  saveNote,
  saveUsage,
  sendRunPushes,
  start,
  type StartInput,
  stepFailure,
  stop,
  STOP_POLL_MS,
  STOP_TIMEOUT_SEC,
  stopCheck,
  type StreamState,
  supervise,
  type UsageReading,
  wait,
  watchOnce,
  wrapUpText,
} from "@server/engine-runs/+lib.ts"
import {
  expireClaims,
  ghCli,
  LEAD_DEADLINE_SEC,
  leadInput,
  NO_WHY,
  QueueStatus,
  readOwnPause,
  settleEndedRuns,
  settleRun,
} from "@server/engine-queue/+lib.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { NO_FACTS } from "@server/engine-queue/testing/inputs.ts"
import {
  accountOutsideGroup,
  failureHold,
  limitHold,
  noAccount,
  noSignIn,
  OLD_REPO,
  PAUSE_SET_EVENT,
  Provider,
  REPO,
  RunMode,
  RunPlace,
} from "@domain/engine"
import { doClosingStep } from "@server/engine-runs/closing.ts"
import { announceEngineChange, ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import { type FakeFiles, fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { type FakeRunner, fakeRunner } from "@server/engine-runs/testing/fake-runner.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { DENIED_COMMAND_MAX } from "@server/engine-lessons/+lib.ts"
import { accountHost } from "@server/engine-runs/testing/account-host.ts"
import {
  ANSWER,
  RATE_LIMIT_LINE,
  resultLine,
  RUN,
  SESSION_ONLY_LINE,
  SESSION_RESETS_AT,
  spendLine,
  WEEKLY_ONLY_LINE,
  WEEKLY_RESETS_AT,
} from "@server/engine-runs/testing/sample.ts"
import {
  LIMIT_REFUSAL_EVENTS,
  SIGN_IN_REFUSAL_EVENTS,
} from "@server/engine-runs/testing/limit-refusal.ts"
import {
  AGY_CHILD_ID,
  AGY_CHILD_TRANSCRIPT,
  AGY_QUOTA_ERROR,
  AGY_SUBAGENT_DONE,
  AGY_TOOL_STEP,
  AGY_TRANSCRIPT,
  agyResultLine,
} from "@server/engine-runs/testing/agy-stream.ts"
import { type Push, PushKind } from "@server/engine-pushes/+lib.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { accountInGroup, engineGroup, onAccount, OTHER_GROUP, otherGroup } from "./engine-groups.ts"

/**
 * The run lifecycle (docs/engine-runs.md) on a real Postgres with every migration applied, with
 * a fake runner, fake files and a fake `claude`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and
 * `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const RUNS_DIR = `/state/runs`
const BIN_DIR = `/repo/infra/bin`
/** Fake sign-in tokens, one per account; never a real one. */
const TOKENS = { personal: `fake-token-personal-7f3a`, neatsoft: `fake-token-neatsoft-91c2` }
const T0 = new Date(`2026-11-12T10:00:00.000Z`)

const INPUT: StartInput = {
  name: `sample`,
  mode: RunMode.Read,
  model: `haiku`,
  effort: `low`,
  cwd: `/home/u/sync/code/seed`,
  deadlineSec: 300,
  budgetMicros: 500_000,
  maxTurns: 3,
  allow: [],
  brief: `Reply with status done and summary 'hello'`,
}

/** What a run with tools is given for `brief`. */
const given = (brief: string) => brief + githubText()

// Match the supervisor: a pool query inside a transaction would wait for its only connection.
const { withSchema, withFreshSchema } = migratedSchema({
  max: 1,
  seed: async (sql) => {
    // A project runs only on an account of its group: these runs' projects are on `personal`.
    for (const project of [`seed`, `shop`]) await onAccount(sql, project, `personal`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal')`
  },
})

/** Puts `client-app` on `neatsoft`, which the host offers, in a group of their own. */
async function signedClientApp(sql: postgres.Sql): Promise<void> {
  await accountInGroup(sql, `neatsoft`, await otherGroup(sql))
  await onAccount(sql, `client-app`, `neatsoft`)
  await sql`INSERT INTO engine_accounts (account) VALUES ('neatsoft') ON CONFLICT DO NOTHING`
}

/** The engine's deps over fakes; the clock is `clock.at`, and `sleep` moves it. */
interface World {
  deps: EngineDeps
  runner: FakeRunner
  files: FakeFiles
  clock: { at: number }
  /** What the fake `claude` does when the supervisor runs it; answers its exit code. */
  claude: { run: (events: string) => number }
  execs: string[][]
  /** The environment of each `exec`, in order: exactly what the child gets. */
  childEnvs: Record<string, string>[]
  /** Each account's token file on the fake host; a missing entry is a missing file. */
  tokens: Map<string, string>
  /** Why an account without a token has no sign-in, as the host's reader would name it. */
  causes: Map<string, string>
  env: Map<string, string>
  /** The runs `settle` was called with, and what it does for each. */
  settled: Run[]
  settle: { run: (run: Run) => Promise<void> }
  logged: string[]
  /** What `shuttingDown` answers, or the error it throws. */
  shutdown: { down: boolean | Error }
  /** What `bootedAt` answers. */
  boot: { at: Date | null }
  /** Every docker call, and what the fake docker answers to one. */
  docker: { calls: string[][]; answer: (args: string[]) => RunCommandResult }
  /** Every push sent, with its run id. */
  pushed: [Push, string | null][]
}

function world(sql: postgres.Sql): World {
  const runner = fakeRunner()
  const files = fakeFiles()
  const clock = { at: T0.getTime() }
  const env = new Map([[`PATH`, `/usr/bin`], [`HOME`, `/home/owner`], [`DB_PASS`, `secret`]])
  const claude = { run: (_events: string) => 0 }
  const execs: string[][] = []
  const childEnvs: Record<string, string>[] = []
  const tokens = new Map(Object.entries(TOKENS))
  const causes = new Map<string, string>()
  const settled: Run[] = []
  const settle = { run: (_run: Run) => Promise.resolve() }
  const logged: string[] = []
  const shutdown: { down: boolean | Error } = { down: false }
  const boot: { at: Date | null } = { at: null }
  const pushed: [Push, string | null][] = []
  const docker = {
    calls: [] as string[][],
    answer: (_args: string[]): RunCommandResult => ({
      success: true,
      code: 0,
      stdout: ``,
      stderr: ``,
    }),
  }
  const deps = fakeEngineDeps(sql, {
    runner,
    files,
    exec(argv, childEnv) {
      execs.push(argv)
      childEnvs.push(childEnv)
      const events = argv.find((arg) => arg.endsWith(`/events.jsonl`))!
      const code = claude.run(events)
      return Promise.resolve(
        { success: code === 0, code, stdout: ``, stderr: `` } as RunCommandResult,
      )
    },
    signIn: (_provider, account) =>
      Promise.resolve(
        tokens.has(account)
          ? { signIn: tokens.get(account)! }
          : { signIn: null, cause: causes.get(account) },
      ),
    now: () => new Date(clock.at),
    sleep(ms, signal) {
      clock.at += ms
      // A supervisor's watch would spin forever on a clock that only moves when it sleeps.
      return signal
        ? new Promise((resolve) => signal.addEventListener(`abort`, () => resolve()))
        : Promise.resolve()
    },
    env: { get: (name) => env.get(name) },
    runsDir: RUNS_DIR,
    engineEnv: { DB_HOST: `127.0.0.1` },
    push(push, runId) {
      pushed.push([push, runId])
      return Promise.resolve({ sent: false, detail: `no pushes in these tests` })
    },
    log: (line) => logged.push(line),
    settle(run) {
      settled.push(run)
      return settle.run(run)
    },
    shuttingDown: () =>
      shutdown.down instanceof Error
        ? Promise.reject(shutdown.down)
        : Promise.resolve(shutdown.down),
    bootedAt: () => Promise.resolve(boot.at),
    binDir: BIN_DIR,
    docker(args) {
      docker.calls.push(args)
      return Promise.resolve(docker.answer(args))
    },
  })
  return {
    deps,
    runner,
    files,
    clock,
    claude,
    execs,
    childEnvs,
    tokens,
    causes,
    env,
    settled,
    settle,
    logged,
    shutdown,
    boot,
    pushed,
    docker,
  }
}

/** Starts a run that must start and answers its id. */
async function started(w: World, input = INPUT): Promise<string> {
  const outcome = await start(w.deps, input)
  if (!outcome.body.success) throw new Error(outcome.body.error)
  return (outcome.body.output as { id: string }).id
}

const kinds = async (sql: postgres.Sql, id: string) =>
  (await runEvents(sql, id)).map((event) => event.kind)

/** A started run in `mode`, as the supervisor reads it from the table. */
async function supervised(
  w: World,
  mode = RunMode.Lead,
  deadlineSec = LEAD_DEADLINE_SEC,
): Promise<Run> {
  const id = await started(w, { ...INPUT, mode, deadlineSec })
  return (await getRun(w.deps.sql, id))!
}

const HANDOFF_AT_MS = HANDOFF_AT_SEC * 1000

/** How many handoff nudges run `id` recorded. */
const nudges = async (sql: postgres.Sql, id: string) =>
  (await kinds(sql, id)).filter((kind) => kind === RunEventKind.HandoffNudge).length

Deno.test(`start, supervise and finish record the status, cost, turns and result`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.claude.run = (events) => {
      w.files.append(events, `${spendLine(`msg_1`, 100)}\n${resultLine()}\n`)
      return 0
    }
    const id = await started(w)
    const spec = w.runner.started[0]
    expect(spec.main).toEqual([`/usr/bin/deno`, `run`, `engine-run.ts`, `supervise`, id])
    expect(spec.stopPost).toEqual([`/usr/bin/deno`, `run`, `engine-run.ts`, `finish`, id])
    expect(spec.env.DB_PASS).toBeUndefined()
    expect(w.files.text(runFiles(RUNS_DIR, id).prompt)).toBe(given(INPUT.brief))
    expect(w.files.modes.get(runFiles(RUNS_DIR, id).dir)).toBe(0o700)

    expect((await supervise(w.deps, id)).code).toBe(0)
    expect(w.execs[0].join(` `)).not.toContain(`DB_PASS`)
    expect(w.childEnvs[0].DB_PASS).toBeUndefined()
    w.env.set(`SERVICE_RESULT`, `success`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `done` },
    })

    const run = (await getRun(sql, id))!
    expect(run.status).toBe(RunStatus.Done)
    expect(run.costMicros).toBe(12_300)
    expect(run.turns).toBe(2)
    expect(run.result).toEqual({ ...ANSWER, subtype: `success` })
    expect(run.endedAt).not.toBeNull()
    expect(await kinds(sql, id)).toEqual([RunEventKind.Start, RunEventKind.End])
  })
})

Deno.test(`a run started with a start note records that note as its start event, never the brief`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const brief = `# Private\n\nThe owner's private goals.`
    const plain = await started(w, { ...INPUT, brief })
    const noted = await started(w, {
      ...INPUT,
      brief,
      startNote: `direction review of a (product)`,
    })
    expect((await runEvents(sql, plain))[0].detail).toBe(
      `account personal: weighted rotation (0 starts, weight 1)\n${brief}`,
    )
    const [event] = await runEvents(sql, noted)
    expect(event).toMatchObject({
      kind: RunEventKind.Start,
      detail: `direction review of a (product)`,
    })
    expect(w.files.text(runFiles(RUNS_DIR, noted).prompt)).toBe(given(brief))
  })
})

Deno.test(`a run started to resume another stores it and forks that session under its own id`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const earlier = await started(w)
    const id = await started(w, { ...INPUT, resume: earlier })
    expect((await getRun(sql, id))!.resumeId).toBe(earlier)
    expect((await getRun(sql, earlier))!.resumeId).toBeNull()
    await supervise(w.deps, id)
    const argv = w.execs.at(-1)!
    expect(argv[argv.indexOf(`--resume`) + 1]).toBe(earlier)
    expect(argv).toContain(`--fork-session`)
    expect(argv[argv.indexOf(`--session-id`) + 1]).toBe(id)
  })
})

/** Runs the unit's main command through the CLI, as systemd would; answers claude's argv. */
async function unitClaudeArgs(w: World): Promise<string[]> {
  const unit = w.runner.started.at(-1)!.main.slice(w.deps.self.length)
  const readBrief = () => Promise.reject(new Error(`no brief`))
  expect((await cliMain(unit, { ...w.deps, readBrief })).code).toBe(0)
  return w.execs.at(-1)!
}

Deno.test(`a read run started with noTools carries --no-tools to its supervisor and claude gets --tools ""`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w, { ...INPUT, noTools: true })
    expect(w.runner.started[0].main.slice(-3)).toEqual([`supervise`, id, `--no-tools`])
    const argv = await unitClaudeArgs(w)
    expect(argv[argv.indexOf(`--tools`) + 1]).toBe(``)
  })
})

Deno.test(`a read run started without noTools has no --no-tools and claude gets no --tools`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    expect(w.runner.started[0].main.slice(-2)).toEqual([`supervise`, id])
    expect(await unitClaudeArgs(w)).not.toContain(`--tools`)
  })
})

Deno.test(`every run with tools reads only the owner's text on GitHub and names only the owner's repositories`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    setInstall({ ...TEST_INSTALL, owner: `octo` })
    try {
      const promptOf = async (over: Partial<StartInput>) =>
        w.files.text(runFiles(RUNS_DIR, await started(w, { ...INPUT, ...over })).prompt)
      for (const mode of [RunMode.Lead, RunMode.Read, RunMode.Write]) {
        const prompt = await promptOf({ mode })
        expect(prompt).toContain(`select(.author.login=="octo")`)
        expect(prompt).toContain(`write to a repository of \`octo\``)
        expect(prompt).toContain(`never name\nanother owner's repository, product or person`)
      }
      expect(await promptOf({ noTools: true })).toBe(INPUT.brief)
      expect(await promptOf({ mode: RunMode.Plan })).toBe(INPUT.brief)
    } finally {
      setInstall(TEST_INSTALL)
    }
  })
})

const IMAGE = new Uint8Array([82, 73, 70, 70, 0, 255])

Deno.test(`a run started with an image has it on disk, mode 600, before its unit and claude may read its folder`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    let atLaunch: Uint8Array | undefined
    const launch = w.runner.start
    w.runner.start = (spec) => {
      atLaunch = w.files.files.get(runFiles(RUNS_DIR, spec.id).image)
      return launch.call(w.runner, spec)
    }
    const id = await started(w, { ...INPUT, image: IMAGE })
    const { dir, image } = runFiles(RUNS_DIR, id)
    expect(atLaunch).toEqual(IMAGE)
    expect(w.files.modes.get(image)).toBe(0o600)
    expect(w.files.modes.get(dir)).toBe(0o700)
    const argv = await unitClaudeArgs(w)
    expect(argv[argv.indexOf(`--add-dir`) + 1]).toBe(dir)
  })
})

Deno.test(`a run started without an image has no image file and claude gets no --add-dir`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    expect(w.files.files.has(runFiles(RUNS_DIR, id).image)).toBe(false)
    expect(await unitClaudeArgs(w)).not.toContain(`--add-dir`)
  })
})

Deno.test(`a start with an image refused for want of a sign-in writes no file`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.tokens.clear()
    expect((await start(w.deps, { ...INPUT, image: IMAGE })).body.success).toBe(false)
    expect(w.files.files.size).toBe(0)
  })
})

Deno.test(`an image that cannot be written fails the start and launches no unit`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const write = w.files.writePrivate
    w.files.writePrivate = (path, text) =>
      path.endsWith(`/image.webp`) ? Promise.reject(new Error(`disk full`)) : write(path, text)
    const outcome = await start(w.deps, { ...INPUT, image: IMAGE })
    expect(outcome.body).toMatchObject({ error: expect.stringContaining(`disk full`) })
    expect(w.runner.started).toEqual([])
  })
})

Deno.test(`an image that cannot be looked up fails the supervisor before claude runs`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w, { ...INPUT, image: IMAGE })
    w.files.size = () => Promise.reject(new Error(`EACCES`))
    expect((await supervise(w.deps, id)).body).toMatchObject({
      error: expect.stringContaining(`EACCES`),
    })
    expect(w.execs).toEqual([])
    expect((await runEvents(sql, id)).at(-1)?.kind).toBe(RunEventKind.Error)
  })
})

Deno.test(`the unit and claude get the run id as both ENGINE_RUN_ID and AGENT_RUN_ID`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    expect(w.runner.started[0].env).toMatchObject({ ENGINE_RUN_ID: id, AGENT_RUN_ID: id })
    await supervise(w.deps, id)
    expect(w.childEnvs[0]).toMatchObject({ ENGINE_RUN_ID: id, AGENT_RUN_ID: id })
  })
})

Deno.test(`a run writes its notes in one folder of its own, and finish deletes it with all it holds`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const other = `${RUNS_DIR}/another-run/notes/facts`
    const notes = `${RUNS_DIR}/${id}/notes`
    expect(w.files.modes.get(notes)).toBe(0o700)
    await supervise(w.deps, id)
    expect(w.childEnvs[0].AGENT_RUN_NOTES).toBe(notes)
    w.files.append(`${notes}/facts`, `head: git log -1\n`)
    w.files.append(`${notes}/bodies/pr.md`, `In short\n`)
    w.files.append(other, `head: git log -1\n`)
    await finish(w.deps, id)
    expect([...w.files.files.keys()].filter((path) => path.startsWith(notes))).toEqual([])
    expect(w.files.text(other)).toBeDefined()
    expect(w.files.text(`${RUNS_DIR}/${id}/prompt.md`)).toBeDefined()
  })
})

Deno.test(`notes that cannot be deleted are logged and the run still closes`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const logged: string[] = []
    const deps = {
      ...w.deps,
      files: { ...w.files, removeDir: () => Promise.reject(new Error(`disk is read-only`)) },
      log: (line: string) => logged.push(line),
    }
    expect((await finish(deps, id)).body.success).toBe(true)
    expect(logged.join(`\n`)).toContain(`disk is read-only`)
  })
})

/** `claude`'s environment for a run of `input`, the supervisor holding `db` as its env. */
async function childEnvWithDb(
  sql: postgres.Sql,
  input: StartInput,
  db: Record<string, string>,
): Promise<Record<string, string>> {
  const w = world(sql)
  for (const [name, value] of Object.entries(db)) w.env.set(name, value)
  await supervise(w.deps, await started(w, input))
  return w.childEnvs[0]
}

const DB_ADDRESS = { DB_HOST: `127.0.0.1`, DB_PORT: `5442` }

Deno.test(`a read run's claude gets the supervisor's DB_HOST and DB_PORT`, async () => {
  await withSchema(async (sql) => {
    const env = await childEnvWithDb(sql, INPUT, DB_ADDRESS)
    expect(env.DB_HOST).toBe(`127.0.0.1`)
    expect(env.DB_PORT).toBe(`5442`)
    expect(env.ENGINE_DB_HOST).toBe(DB_ADDRESS.DB_HOST)
    expect(env.ENGINE_DB_PORT).toBe(DB_ADDRESS.DB_PORT)
  })
})

Deno.test(`a read run's claude gets no DB_HOST or DB_PORT when the supervisor has none`, async () => {
  await withSchema(async (sql) => {
    const env = await childEnvWithDb(sql, INPUT, {})
    expect(`ENGINE_DB_HOST` in env).toBe(false)
    expect(`ENGINE_DB_PORT` in env).toBe(false)
    expect(`DB_HOST` in env).toBe(false)
    expect(`DB_PORT` in env).toBe(false)
  })
})

Deno.test(`a write run's claude never gets DB_HOST or DB_PORT`, async () => {
  await withSchema(async (sql) => {
    const env = await childEnvWithDb(sql, { ...INPUT, mode: RunMode.Write }, DB_ADDRESS)
    expect(env.ENGINE_DB_HOST).toBe(DB_ADDRESS.DB_HOST)
    expect(env.ENGINE_DB_PORT).toBe(DB_ADDRESS.DB_PORT)
    expect(`DB_HOST` in env).toBe(false)
    expect(`DB_PORT` in env).toBe(false)
  })
})

const NEATSOFT_INPUT: StartInput = { ...INPUT, cwd: `/home/u/sync/code/client-app` }

Deno.test(`project and manual runs launch their own named accounts`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await signedClientApp(sql)
    const client = await started(w, NEATSOFT_INPUT)
    const other = await started(w, { ...INPUT, cwd: `/work`, account: `personal` })
    expect((await getRun(sql, client))!.account).toBe(`neatsoft`)
    expect((await getRun(sql, other))!.account).toBe(`personal`)
    await supervise(w.deps, client)
    await supervise(w.deps, other)
    expect(w.execs.map((argv) => argv.slice(7, 10))).toEqual([
      [`claude-as`, `neatsoft`, `-p`],
      [`claude-as`, `personal`, `-p`],
    ])
    for (const env of w.childEnvs) expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })
})

Deno.test(`a run's rate_limit_event becomes its account's usage, and a later one without a window keeps that window`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await signedClientApp(sql)
    w.env.set(`SERVICE_RESULT`, `success`)
    /** Runs one run of client-app whose stream holds `line`, from start to finish. */
    const runWith = async (line: string) => {
      w.claude.run = (events) => {
        w.files.append(events, `${line}\n${resultLine()}\n`)
        return 0
      }
      const id = await started(w, NEATSOFT_INPUT)
      await supervise(w.deps, id)
      await finish(w.deps, id)
    }
    const usage = () =>
      sql`SELECT account, session, weekly, session_resets_at, weekly_resets_at FROM engine_usage`
    const row = {
      account: `neatsoft`,
      session: 5,
      weekly: 27,
      session_resets_at: SESSION_RESETS_AT,
      weekly_resets_at: WEEKLY_RESETS_AT,
    }
    await runWith(RATE_LIMIT_LINE)
    expect(await usage()).toEqual([row])
    await runWith(WEEKLY_ONLY_LINE.replace(`0.27`, `0.31`))
    expect(await usage()).toEqual([{ ...row, weekly: 31 }])
    await runWith(SESSION_ONLY_LINE)
    expect(await usage()).toEqual([{ ...row, session: 12, weekly: 31 }])
  })
})

Deno.test(`a project whose account has no token file starts no run and leaves nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await signedClientApp(sql)
    w.tokens.delete(`neatsoft`)
    const outcome = await start(w.deps, NEATSOFT_INPUT)
    expect(outcome.body).toEqual({ success: false, error: `No sign-in for account neatsoft` })
    expect(await sql`SELECT id FROM runs`).toEqual([])
    expect(w.runner.started).toEqual([])
    expect(w.files.files.size).toBe(0)
    // Another project keeps starting on its own account.
    await started(w)
    expect(w.runner.started.length).toBe(1)
  })
})

Deno.test(`a project whose account is signed in under two agents starts no run and leaves nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await signedClientApp(sql)
    // The dispatcher has not read the host since, so the account's offered row is still there.
    w.deps.accountFiles = accountHost({
      [`/home/owner/.config/claude-neatsoft/token`]: `fake-token-neatsoft`,
      [`/home/owner/.config/codex-neatsoft/auth.json`]: `{}`,
    }).port
    const outcome = await start(w.deps, { ...NEATSOFT_INPUT, mode: RunMode.Write })
    expect(outcome.body).toEqual({
      success: false,
      error: `No sign-in for account neatsoft: it is signed in under two agents (claude, codex), ` +
        `so sign it out of one`,
    })
    expect(await sql`SELECT id FROM runs`).toEqual([])
    expect(w.runner.started).toEqual([])
    expect(w.files.files.size).toBe(0)
  })
})

Deno.test(`a group with no offered account starts no run, though the host has a sign-in`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await onAccount(sql, `client-app`, `neatsoft`)
    await sql`DELETE FROM engine_accounts`
    const outcome = await start(w.deps, { ...NEATSOFT_INPUT, mode: RunMode.Write })
    const error = `${noSignIn(`neatsoft`)}; ${noSignIn(`personal`)}`
    expect(outcome.body).toEqual({ success: false, error })
    expect(await sql`SELECT id FROM runs`).toEqual([])
  })
})

Deno.test(`a project with no account starts no run, never on personal, and another project still starts`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const outcome = await start(w.deps, NEATSOFT_INPUT)
    expect(outcome.body).toEqual({ success: false, error: noAccount(`client-app`) })
    expect(await sql`SELECT id FROM runs`).toEqual([])
    expect(w.runner.started).toEqual([])
    await started(w)
    expect(w.runner.started.length).toBe(1)
  })
})

Deno.test(`a project never runs on its stored account once that left its group, even with the database's tie gone`, async () => {
  await withFreshSchema(async (sql) => {
    const w = world(sql)
    await signedClientApp(sql)
    // Only a lost constraint lets the pair drift; the supervisor still refuses it.
    await sql`ALTER TABLE project_accounts DROP CONSTRAINT project_accounts_account_group_fkey`
    const other = await engineGroup(sql)
    await sql`UPDATE account_groups SET group_id = ${other} WHERE account = 'neatsoft'`
    const outcome = await start(w.deps, NEATSOFT_INPUT)
    expect(outcome.body).toEqual({ success: false, error: `Group ${OTHER_GROUP} has no account` })
    expect(await sql`SELECT id FROM runs`).toEqual([])
    expect(w.runner.started).toEqual([])
    await started(w)
    expect(w.runner.started.length).toBe(1)
  })
})

Deno.test(`a token removed after the start fails the run in the supervisor, with no fallback`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await signedClientApp(sql)
    const id = await started(w, NEATSOFT_INPUT)
    w.tokens.delete(`neatsoft`)
    const outcome = await supervise(w.deps, id)
    expect(outcome.code).toBe(1)
    expect(w.execs).toEqual([])
    expect((await runEvents(sql, id)).at(-1)).toMatchObject({
      kind: RunEventKind.Error,
      detail: `No sign-in for account neatsoft`,
    })
  })
})

const BOTH = `it has both token and api-key, so remove one`

Deno.test(`a refused sign-in's cause reaches start's answer, and no run row is left`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await signedClientApp(sql)
    w.tokens.delete(`neatsoft`)
    w.causes.set(`neatsoft`, BOTH)
    const outcome = await start(w.deps, NEATSOFT_INPUT)
    expect(outcome.body).toEqual({
      success: false,
      error: `No sign-in for account neatsoft: ${BOTH}`,
    })
    expect(await sql`SELECT id FROM runs`).toEqual([])
    expect(w.runner.started).toEqual([])
  })
})

Deno.test(`a sign-in that goes bad after the start fails the run with its cause`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await signedClientApp(sql)
    const id = await started(w, NEATSOFT_INPUT)
    w.tokens.delete(`neatsoft`)
    w.causes.set(`neatsoft`, BOTH)
    const outcome = await supervise(w.deps, id)
    expect(outcome.code).toBe(1)
    expect(w.execs).toEqual([])
    expect((await runEvents(sql, id)).at(-1)).toMatchObject({
      kind: RunEventKind.Error,
      detail: `No sign-in for account neatsoft: ${BOTH}`,
    })
  })
})

/** A harness as `readHarness` returns it, with rules a prompt can be searched for. */
const HARNESS: Harness = {
  agents: { reviewer: { description: `Reviews`, prompt: `Review it.` } },
  rulesFile: `/install/harness/rules.md`,
  rules: `# Rules\n\n## git-flow\n\nOpen a pull request.\n`,
}

/** The text the agent of `argv` (as `supervise` runs it) reads on standard input. */
const stdinOf = (w: World, argv: string[]) => w.files.text(argv[4])

Deno.test(`the supervisor hands the installation's harness to claude in flags and feeds it the brief alone`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.deps.harness = () => Promise.resolve(HARNESS)
    const id = await started(w, { ...INPUT, mode: RunMode.Lead })
    await supervise(w.deps, id)
    const argv = w.execs.at(-1)!
    expect(argv[argv.indexOf(`--append-system-prompt-file`) + 1]).toBe(HARNESS.rulesFile)
    expect(JSON.parse(argv[argv.indexOf(`--agents`) + 1])).toEqual(HARNESS.agents)
    expect(stdinOf(w, argv)).toBe(given(INPUT.brief))
  })
})

Deno.test(`a claude run on the machine's own harness gets no harness flags and the brief alone`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w, { ...INPUT, mode: RunMode.Lead })
    await supervise(w.deps, id)
    const argv = w.execs.at(-1)!
    expect(argv).not.toContain(`--agents`)
    expect(argv).not.toContain(`--append-system-prompt-file`)
    expect(stdinOf(w, argv)).toBe(given(INPUT.brief))
  })
})

Deno.test(`a harness that cannot be read fails the run in the supervisor before claude starts`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.deps.harness = () => Promise.reject(new Error(`the harness in /h has no rules.md`))
    const id = await started(w)
    const outcome = await supervise(w.deps, id)
    expect(outcome.code).toBe(1)
    expect(w.execs).toEqual([])
    expect((await runEvents(sql, id)).at(-1)).toMatchObject({
      kind: RunEventKind.Error,
      detail: `the harness could not be read: the harness in /h has no rules.md`,
    })
  })
})

Deno.test(`a planted token stays out of the launcher environment: no row, file, log, unit or argument holds it`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.claude.run = (events) => {
      w.files.append(events, `${spendLine(`msg_1`, 100)}\n${resultLine()}\n`)
      return 0
    }
    const id = await started(w)
    await supervise(w.deps, id)
    w.env.set(`SERVICE_RESULT`, `success`)
    await finish(w.deps, id)
    expect(w.execs[0].slice(7, 10)).toEqual([`claude-as`, `personal`, `-p`])
    expect(w.childEnvs[0].CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    const seen = await everythingKept(sql, w)
    expect(seen).toContain(id)
    expect(seen).not.toContain(TOKENS.personal)
  })
})

/** Every row of every table, every file, log line, unit and argv the run left, as one JSON text. */
async function everythingKept(sql: postgres.Sql, w: World): Promise<string> {
  const tables = await sql<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`
  expect(tables.length).toBeGreaterThan(10)
  const rows: unknown[] = []
  for (const { name } of tables) rows.push(await sql`SELECT * FROM ${sql(name)}`)
  const files = [...w.files.files.values()].map((bytes) => new TextDecoder().decode(bytes))
  return JSON.stringify({ rows, files, logged: w.logged, units: w.runner.started, argv: w.execs })
}

/** A fake Anthropic API key, never a real one. */
const API_KEY = `sk-ant-api03-fake-key-5d1e`

Deno.test(`an API-key account's key reaches claude only as ANTHROPIC_API_KEY: no row, file, log, unit or argument holds it`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.tokens.set(`personal`, API_KEY)
    w.claude.run = (events) => {
      w.files.append(events, `${spendLine(`msg_1`, 100)}\n${resultLine()}\n`)
      return 0
    }
    const id = await started(w)
    await supervise(w.deps, id)
    w.env.set(`SERVICE_RESULT`, `success`)
    await finish(w.deps, id)
    expect(w.execs[0].slice(7, 9)).toEqual([`claude`, `-p`])
    expect(w.childEnvs[0].ANTHROPIC_API_KEY).toBe(API_KEY)
    expect(w.childEnvs[0].CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    const seen = await everythingKept(sql, w)
    expect(seen).toContain(id)
    expect(seen).not.toContain(API_KEY)
  })
})

Deno.test(`an ANTHROPIC_API_KEY in the engine's environment never reaches a token account's claude`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.env.set(`ANTHROPIC_API_KEY`, API_KEY)
    const id = await started(w)
    await supervise(w.deps, id)
    expect(w.childEnvs[0].CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(w.childEnvs[0].ANTHROPIC_API_KEY).toBeUndefined()
  })
})

Deno.test(`a stricter Deno worker limit reaches Claude through the clean unit environment`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.env.set(`DENO_JOBS`, `2`)
    const id = await started(w)
    w.deps.env = new Map(Object.entries(w.runner.started[0].env))
    await supervise(w.deps, id)
    expect(w.childEnvs[0].DENO_JOBS).toBe(`2`)
  })
})

Deno.test(`the unit and claude get CI's locale, never the host's`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.env.set(`LANG`, `en_SG.UTF-8`)
    w.env.set(`LC_ALL`, `en_SG.UTF-8`)
    const id = await started(w)
    expect(w.runner.started[0].env).toMatchObject(RUN_LOCALE)
    await supervise(w.deps, id)
    expect(w.childEnvs[0]).toMatchObject(RUN_LOCALE)
    expect(Object.values(w.childEnvs[0]).filter((value) => value.includes(`en_SG`))).toEqual([])
  })
})

Deno.test(`the unit's PATH starts with the docker shim's folder, once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.env.set(`PATH`, `/usr/bin:${BIN_DIR}:/bin`)
    await started(w)
    expect(w.runner.started[0].env.PATH).toBe(`${BIN_DIR}:/usr/bin:/bin`)
  })
})

const FAILED_DOCKER: RunCommandResult = {
  success: false,
  code: -1,
  stdout: ``,
  stderr: `spawn docker ENOENT\nmore detail`,
  error: `spawn docker ENOENT`,
}

Deno.test(`finish removes every container the run labelled, whatever the run's status`, async () => {
  await withSchema(async (sql) => {
    for (const result of [`success`, `exit-code`, `timeout`]) {
      const w = world(sql)
      w.docker.answer = (args) => ({
        success: true,
        code: 0,
        stdout: args[0] === `ps` ? `c1\nc2\n` : ``,
        stderr: ``,
      })
      const id = await started(w)
      w.env.set(`SERVICE_RESULT`, result)
      expect((await finish(w.deps, id)).body.success).toBe(true)
      expect(w.docker.calls, result).toEqual([
        [`ps`, `-aq`, `--filter`, `label=agent-run=${id}`],
        [`rm`, `-f`, `-v`, `c1`, `c2`],
      ])
      expect(await kinds(sql, id)).toEqual([RunEventKind.Start, RunEventKind.End])
    }
  })
})

Deno.test(`finish removes nothing when the run labelled no container, also on a second finish`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.env.set(`SERVICE_RESULT`, `success`)
    await finish(w.deps, id)
    await finish(w.deps, id)
    const ps = [`ps`, `-aq`, `--filter`, `label=agent-run=${id}`]
    expect(w.docker.calls).toEqual([ps, ps])
    expect(await kinds(sql, id)).toEqual([RunEventKind.Start, RunEventKind.End])
  })
})

Deno.test(`a docker that is missing or fails in finish records one error and the run still closes`, async () => {
  await withSchema(async (sql) => {
    for (const failing of [`ps`, `rm`]) {
      const w = world(sql)
      w.docker.answer = (args) =>
        args[0] === failing ? FAILED_DOCKER : { success: true, code: 0, stdout: `c1\n`, stderr: `` }
      const id = await started(w)
      w.env.set(`SERVICE_RESULT`, `success`)
      expect((await finish(w.deps, id)).body.success).toBe(true)
      const errors = (await runEvents(sql, id)).filter((e) => e.kind === RunEventKind.Error)
      expect(errors.map((e) => e.detail), failing).toEqual([
        `removing containers failed: spawn docker ENOENT`,
      ])
      expect((await getRun(sql, id))!.endedAt).not.toBeNull()
    }
  })
})

/** A run whose shim labelled Compose project `p`, which had nothing before; docker lists one of each. */
async function composeRun(sql: Parameters<typeof world>[0], failing?: string) {
  const w = world(sql)
  w.docker.answer = (args) =>
    args.slice(0, 2).join(` `) === failing ? FAILED_DOCKER : {
      success: true,
      code: 0,
      stdout: args[1] === `ls` ? `p_${args[0]}\n` : ``,
      stderr: ``,
    }
  const id = await started(w)
  await w.files.writePrivate(
    `${runFiles(RUNS_DIR, id).dir}/compose/p.json`,
    JSON.stringify({ "x-kept": { volumes: [], networks: [] } }),
  )
  w.env.set(`SERVICE_RESULT`, `success`)
  return { w, id }
}

Deno.test(`finish removes the networks and volumes of the run's Compose project, only once`, async () => {
  await withSchema(async (sql) => {
    const { w, id } = await composeRun(sql)
    await finish(w.deps, id)
    expect(w.docker.calls).toContainEqual([`network`, `rm`, `p_network`])
    expect(w.docker.calls).toContainEqual([`volume`, `rm`, `p_volume`])
    // By now somebody else may have started the project: a second finish leaves it.
    w.docker.calls.length = 0
    await finish(w.deps, id)
    expect(w.docker.calls).toEqual([[`ps`, `-aq`, `--filter`, `label=agent-run=${id}`]])
    expect(await kinds(sql, id)).toEqual([RunEventKind.Start, RunEventKind.End])
  })
})

Deno.test(`a network that cannot be removed in finish records one error and the run still closes`, async () => {
  await withSchema(async (sql) => {
    const { w, id } = await composeRun(sql, `network rm`)
    expect((await finish(w.deps, id)).body.success).toBe(true)
    expect(w.docker.calls).toContainEqual([`volume`, `rm`, `p_volume`])
    const errors = (await runEvents(sql, id)).filter((e) => e.kind === RunEventKind.Error)
    expect(errors.map((e) => e.detail)).toEqual([
      `removing networks and volumes failed: spawn docker ENOENT`,
    ])
    expect((await getRun(sql, id))!.endedAt).not.toBeNull()
  })
})

Deno.test(`containers that cannot be removed in finish leave networks and volumes untried`, async () => {
  await withSchema(async (sql) => {
    const { w, id } = await composeRun(sql, `ps -aq`)
    await finish(w.deps, id)
    expect(w.docker.calls.length).toBe(1)
    const errors = (await runEvents(sql, id)).filter((e) => e.kind === RunEventKind.Error)
    expect(errors.length).toBe(1)
  })
})

Deno.test(`a unit that cannot start marks the run failed with the reason`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.runner.startResult = { success: false, error: `Failed to start transient service unit` }
    const outcome = await start(w.deps, INPUT)
    expect(outcome.code).toBe(1)
    const [row] = await sql`SELECT id FROM runs`
    const run = (await getRun(sql, row.id))!
    expect(run.status).toBe(RunStatus.Failed)
    expect(run.endedAt).not.toBeNull()
    const events = await runEvents(sql, row.id)
    expect(events.at(-1)).toMatchObject({
      kind: RunEventKind.Error,
      detail: `Failed to start transient service unit`,
    })
  })
})

Deno.test(`stop --now records the stop, stops the unit and closes the run as stopped`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const outcome = await stop(w.deps, id, true)
    expect(outcome.body).toEqual({ success: true, output: { id, status: `running` } })
    expect(w.runner.stopped).toEqual([{ id, wait: true }])
    // The unit's finish runs on its stop and closes the run.
    w.env.set(`SERVICE_RESULT`, `success`)
    await finish(w.deps, id)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Stopped)
    expect(await kinds(sql, id)).toEqual([RunEventKind.Start, RunEventKind.Stop, RunEventKind.End])
  })
})

Deno.test(`stop --now closes the run itself once the unit is gone without a finish`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.clock.at += 61_000
    await stop(w.deps, id, true)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Stopped)
  })
})

Deno.test(`stop --now is ok when the stop outlasts its wait after the run's row closed`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const stopUnit = w.runner.stop
    w.runner.stop = async (unit, options) => {
      await stopUnit(unit, options)
      // The unit's finish closes the row, then keeps pushing past systemctl's wait.
      w.env.set(`SERVICE_RESULT`, `success`)
      await finish(w.deps, id)
      return { success: false, error: `the command timed out` }
    }
    const outcome = await stop(w.deps, id, true)
    expect(outcome.body).toEqual({ success: true, output: { id, status: `stopped` } })
  })
})

Deno.test(`stop --now fails when the stop fails and the run is still running`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.runner.stopResult = { success: false, error: `Failed to stop unit` }
    const outcome = await stop(w.deps, id, true)
    expect(outcome.body).toEqual({
      success: false,
      error: `the stop failed: Failed to stop unit`,
    })
  })
})

Deno.test(`a graceful stop writes the wrap-up flag and its event once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const first = await stop(w.deps, id, false)
    expect(first.body).toEqual({
      success: true,
      output: { id, status: `stopping`, graceSec: GRACEFUL_STOP_SEC },
    })
    const flag = runFiles(RUNS_DIR, id).stopFlag
    expect(w.files.text(flag)).toContain(`graceful stop`)
    await w.files.remove(flag)
    await stop(w.deps, id, false)
    expect(w.files.text(flag)).toBeUndefined()
    // A graceful stop after a stop now asked from the API is covered by it and writes nothing.
    const other = await started(w)
    await recordStop(sql, other, true, `api stop now by user 7`, w.deps.now())
    await stop(w.deps, other, false)
    expect(w.files.text(runFiles(RUNS_DIR, other).stopFlag)).toBeUndefined()
    expect(await kinds(sql, other)).toEqual([RunEventKind.Start, RunEventKind.StopNowRequest])
    expect(await kinds(sql, id)).toEqual([RunEventKind.Start, RunEventKind.StopRequest])
    expect(w.runner.stopped).toEqual([])
  })
})

Deno.test(`the supervisor stops a run at once when its graceful stop is overdue`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    await stop(w.deps, id, false)
    const run = (await getRun(sql, id))!
    w.clock.at += (GRACEFUL_STOP_SEC - 1) * 1000
    await watchOnce(w.deps, run)
    expect(w.runner.stopped).toEqual([])
    w.clock.at += 1000
    await watchOnce(w.deps, run)
    await watchOnce(w.deps, run)
    expect(w.runner.stopped).toEqual([{ id, wait: false }])
    expect(await kinds(sql, id)).toEqual([
      RunEventKind.Start,
      RunEventKind.StopRequest,
      RunEventKind.Stop,
    ])
  })
})

Deno.test(`the stop check stops the unit at once for a stop now asked from the API, once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const flag = { written: false }
    await stopCheck(w.deps, id, flag)
    expect(w.runner.stopped).toEqual([])
    await recordStop(sql, id, true, `api stop now by user 7`, w.deps.now())
    await stopCheck(w.deps, id, flag)
    await stopCheck(w.deps, id, flag)
    expect(w.runner.stopped).toEqual([{ id, wait: false }])
    const events = await runEvents(sql, id)
    expect(events.map((event) => event.kind)).toEqual([
      RunEventKind.Start,
      RunEventKind.StopNowRequest,
      RunEventKind.Stop,
    ])
    expect(events.at(-1)?.detail).toBe(`stop now asked (api stop now by user 7)`)
    expect(w.files.text(runFiles(RUNS_DIR, id).stopFlag)).toBeUndefined()
  })
})

/** The `step` log line of a runner stop that failed with {@link STOP_ERROR}. */
const stopFailed = (runId: string, step: string) => ({
  level: `error`,
  event: `supervise.step_failed`,
  runId,
  step,
  message: STOP_ERROR,
})
const STOP_ERROR = `Failed to stop unit`

/** How many Stop events run `id` recorded. */
const stopEvents = async (sql: postgres.Sql, id: string) =>
  (await kinds(sql, id)).filter((kind) => kind === RunEventKind.Stop).length

Deno.test(`a stop now that systemd refused is logged and sent again after 30 s, not before`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.runner.stopResult = { success: false, error: STOP_ERROR }
    await recordStop(sql, id, true, `api stop now by user 7`, w.deps.now())
    const flag = { written: false }
    await stopCheck(w.deps, id, flag)
    w.clock.at += 29_999
    await stopCheck(w.deps, id, flag)
    expect(w.runner.stopped).toEqual([{ id, wait: false }])
    w.clock.at += 1
    await stopCheck(w.deps, id, flag)
    expect(w.runner.stopped).toEqual([{ id, wait: false }, { id, wait: false }])
    expect(await stopEvents(sql, id)).toBe(1)
    expect(w.logged.map((line) => JSON.parse(line))).toEqual([
      stopFailed(id, `stop-check`),
      stopFailed(id, `stop-check`),
    ])
  })
})

Deno.test(`an overdue graceful stop that systemd refused is logged and sent again after 30 s`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w, RunMode.Read, INPUT.deadlineSec)
    w.runner.stopResult = { success: false, error: STOP_ERROR }
    await stop(w.deps, run.id, false)
    w.clock.at += GRACEFUL_STOP_SEC * 1000
    await watchOnce(w.deps, run)
    w.clock.at += 30_000
    await stopCheck(w.deps, run.id, { written: false })
    expect(w.runner.stopped).toEqual([{ id: run.id, wait: false }, { id: run.id, wait: false }])
    expect(await stopEvents(sql, run.id)).toBe(1)
    expect(w.logged.map((line) => JSON.parse(line))).toEqual([
      stopFailed(run.id, `ingest`),
      stopFailed(run.id, `stop-check`),
    ])
  })
})

Deno.test(`a stop refused for an hour is asked every time and logged 7 times, the first one at once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.runner.stopResult = { success: false, error: STOP_ERROR }
    await recordStop(sql, id, true, `api stop now by user 7`, w.deps.now())
    const flag = { written: false }
    await stopCheck(w.deps, id, flag)
    expect(w.logged).toHaveLength(1)
    for (let poll = 1; poll < 720; poll++) {
      w.clock.at += STOP_POLL_MS
      await stopCheck(w.deps, id, flag)
    }
    // The first ask, then every poll from 30 s on.
    expect(w.runner.stopped).toHaveLength(1 + 714)
    // The first ask, then the resends at 30 s and every 10 min after it.
    expect(w.logged.map((line) => JSON.parse(line))).toEqual(
      Array(7).fill(stopFailed(id, `stop-check`)),
    )
  })
})

Deno.test(`a first refused resend is logged after an accepted stop, and an accepted one logs nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    await recordStop(sql, id, true, `api stop now by user 7`, w.deps.now())
    const flag = { written: false }
    await stopCheck(w.deps, id, flag)
    w.clock.at += 30_000
    await stopCheck(w.deps, id, flag)
    expect(w.runner.stopped).toHaveLength(2)
    expect(w.logged).toEqual([])
    w.runner.stopResult = { success: false, error: STOP_ERROR }
    w.clock.at += STOP_POLL_MS
    await stopCheck(w.deps, id, flag)
    expect(w.logged.map((line) => JSON.parse(line))).toEqual([stopFailed(id, `stop-check`)])
  })
})

Deno.test(`the stop check writes the wrap-up flag of a graceful stop asked from the API, once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const asked = new Date(w.clock.at)
    await recordStop(sql, id, false, `api graceful stop by user 7`, asked)
    w.clock.at += 5000
    const flag = { written: false }
    await stopCheck(w.deps, id, flag)
    const path = runFiles(RUNS_DIR, id).stopFlag
    expect(w.files.text(path)).toBe(wrapUpText(asked))
    expect(w.files.modes.get(path)).toBe(0o600)
    await w.files.remove(path)
    await stopCheck(w.deps, id, flag)
    expect(w.files.text(path)).toBeUndefined()
    expect(w.runner.stopped).toEqual([])
    expect(await kinds(sql, id)).toEqual([RunEventKind.Start, RunEventKind.StopRequest])
  })
})

Deno.test(`the supervisor runs the stop check every few seconds while claude runs`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    await recordStop(sql, id, true, `api stop now by user 7`, w.deps.now())
    // The fake claude runs until the runner stops its unit, or 10 s pass and the test fails.
    let release = () => {}
    const stopped = new Promise<void>((resolve) => release = resolve)
    const guard = setTimeout(release, 10_000)
    const stop = w.runner.stop
    w.runner.stop = (unit, options) => {
      release()
      return stop(unit, options)
    }
    w.deps.exec = async () => {
      await stopped
      return { success: false, code: 143, stdout: ``, stderr: `` } as RunCommandResult
    }
    const waits: number[] = []
    const sleep = w.deps.sleep
    w.deps.sleep = (ms, signal) => {
      waits.push(ms)
      // Each loop's first wait passes; later ones wait for the end, as the world's sleep does.
      return waits.filter((wait) => wait === ms).length === 1
        ? Promise.resolve()
        : sleep(ms, signal)
    }
    try {
      await supervise(w.deps, id)
    } finally {
      clearTimeout(guard)
    }
    expect(waits).toContain(STOP_POLL_MS)
    expect(w.runner.stopped).toEqual([{ id, wait: false }])
  })
})

Deno.test(`a failing ingest writes a log line naming the run and the step, and runs again`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const logs: string[] = []
    // The fake claude runs until two log lines are written, or 10 s pass and the test fails.
    let release = () => {}
    const logged = new Promise<void>((resolve) => release = resolve)
    const guard = setTimeout(release, 10_000)
    w.deps.log = (line) => {
      logs.push(line)
      if (logs.length === 2) release()
    }
    w.files.readFrom = () => Promise.reject(new Error(`disk gone`))
    w.deps.exec = async () => {
      await logged
      return { success: true, code: 0, stdout: ``, stderr: `` } as RunCommandResult
    }
    const waits: number[] = []
    const sleep = w.deps.sleep
    w.deps.sleep = (ms, signal) => {
      waits.push(ms)
      // The ingest loop's first two waits pass; later ones wait for the end, as the world's does.
      return ms === INGEST_POLL_MS && waits.filter((wait) => wait === ms).length <= 2
        ? Promise.resolve()
        : sleep(ms, signal)
    }
    try {
      expect((await supervise(w.deps, id)).code).toBe(0)
    } finally {
      clearTimeout(guard)
    }
    const line = stepFailure(id, `ingest`, new Error(`disk gone`))
    expect(logs).toEqual([line, line])
    expect(JSON.parse(line)).toEqual({
      level: `error`,
      event: `supervise.step_failed`,
      runId: id,
      step: `ingest`,
      message: `disk gone`,
    })
  })
})

Deno.test(`a second finish changes nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.files.append(runFiles(RUNS_DIR, id).events, `${resultLine()}\n`)
    w.env.set(`SERVICE_RESULT`, `success`)
    await finish(w.deps, id)
    const first = await getRun(sql, id)
    w.clock.at += 5000
    w.env.set(`SERVICE_RESULT`, `timeout`)
    w.files.append(runFiles(RUNS_DIR, id).events, `${resultLine({ total_cost_usd: 9 })}\n`)
    const again = await finish(w.deps, id)
    expect(again.body).toEqual({ success: true, output: { id, status: `done` } })
    expect(await getRun(sql, id)).toEqual(first)
    expect(await kinds(sql, id)).toEqual([RunEventKind.Start, RunEventKind.End])
  })
})

Deno.test(`a run killed at its deadline is recorded as timeout with the estimated cost`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    // 5,000 input tokens (output * 5) at $4 a million is $0.02. The same call twice counts once.
    w.files.append(runFiles(RUNS_DIR, id).events, `${spendLine(`msg_1`, 1000)}\n`.repeat(2))
    w.env.set(`SERVICE_RESULT`, `timeout`)
    await finish(w.deps, id)
    const run = (await getRun(sql, id))!
    expect(run.status).toBe(RunStatus.Timeout)
    expect(run.costMicros).toBe(20_000)
    expect(run.result).toBeNull()
  })
})

/** The stream's first line, naming a model priced unlike the one `spendLine` uses. */
const INIT = JSON.stringify({ type: `system`, subtype: `init`, model: `claude-sonnet-5-6` })
const THOUGHT = JSON.stringify({
  type: `system`,
  subtype: `thinking_tokens`,
  estimated_tokens_delta: 500,
})

Deno.test(`finish adds thinking still pending to the estimate, at the init line's model, once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const events = runFiles(RUNS_DIR, id).events
    w.files.append(events, `${INIT}\n${spendLine(`msg_1`, 1000)}\n`)
    await ingest(sql, w.files, id, events, w.deps.now, false)
    w.files.append(events, `${THOUGHT}\n`)
    w.env.set(`SERVICE_RESULT`, `timeout`)
    await finish(w.deps, id)
    // The call's $0.02, and 500 thinking tokens at Sonnet 5.6's $10 a million.
    expect((await getRun(sql, id))!.costMicros).toBe(25_000)
    await finish(w.deps, id)
    expect((await getRun(sql, id))!.costMicros).toBe(25_000)
  })
})

Deno.test(`pending thinking adds nothing without a named model or over the CLI's own cost`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    for (
      const [lines, cost] of [
        [[spendLine(`msg_1`, 1000), THOUGHT], 20_000],
        [[INIT, spendLine(`msg_1`, 1000), THOUGHT, resultLine()], 12_300],
      ] as const
    ) {
      const id = await started(w)
      w.files.append(runFiles(RUNS_DIR, id).events, `${lines.join(`\n`)}\n`)
      await finish(w.deps, id)
      expect((await getRun(sql, id))!.costMicros).toBe(cost)
    }
  })
})

Deno.test(`finish ignores a SERVICE_RESULT that is not systemd's word`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.env.set(`SERVICE_RESULT`, `timeout; reboot`)
    await finish(w.deps, id)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Failed)
    expect((await runEvents(sql, id)).at(-1)?.detail).toBe(`failed (?)`)
  })
})

Deno.test(`a run whose unit is gone without finish is closed as failed, a young one is kept`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.runner.states.set(id, { alive: false, result: `signal` })
    expect((await activeRuns(w.deps)).map((run) => run.id)).toEqual([id])
    w.clock.at += 61_000
    expect(await activeRuns(w.deps)).toEqual([])
    const run = (await getRun(sql, id))!
    expect(run.status).toBe(RunStatus.Failed)
    expect((await runEvents(sql, id)).at(-1)?.detail).toContain(`signal`)
  })
})

Deno.test(`finish settles the closed run once, and a second finish settles nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    await finish(w.deps, id)
    await finish(w.deps, id)
    expect(w.settled.map((run) => [run.id, run.status])).toEqual([[id, RunStatus.Failed]])
  })
})

Deno.test(`a settle that throws in finish leaves the run closed and records what failed`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.settle.run = () => Promise.reject(new Error(`no database`))
    const { body } = await finish(w.deps, id)
    const detail = `the run's queue item was not settled: no database`
    expect(body).toMatchObject({ success: true, output: { id, settleError: detail } })
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Failed)
    const events = await runEvents(sql, id)
    expect(events.filter((e) => e.kind === RunEventKind.Error).map((e) => e.detail)).toEqual([
      detail,
    ])
  })
})

Deno.test(`a dead run is settled once when it is closed`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.runner.states.set(id, { alive: false, result: `signal` })
    await activeRuns(w.deps)
    expect(w.settled).toEqual([])
    w.clock.at += 61_000
    await activeRuns(w.deps)
    await activeRuns(w.deps)
    expect(w.settled.map((run) => [run.id, run.status])).toEqual([[id, RunStatus.Failed]])
  })
})

Deno.test(`a settle that throws for a dead run is recorded on it and the next dead run still closes`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const first = await started(w)
    const second = await started(w, { ...INPUT, id: uuidV7() })
    for (const id of [first, second]) {
      w.runner.states.set(id, { alive: false, result: `signal` })
    }
    w.clock.at += 61_000
    w.settle.run = () => Promise.reject(new Error(`no database`))
    expect(await activeRuns(w.deps)).toEqual([])
    expect(w.settled.map((run) => run.id).sort()).toEqual([first, second].sort())
    // The dead runs are finished, and `finish` records a failed settle as an error event.
    for (const id of [first, second]) {
      const errors = (await runEvents(sql, id)).filter((e) => e.kind === RunEventKind.Error)
      expect(errors.map((e) => e.detail)).toEqual([
        `the run's queue item was not settled: no database`,
      ])
      expect((await getRun(sql, id))!.status).toBe(RunStatus.Failed)
    }
  })
})

Deno.test(`a run whose unit state is unknown stays running`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.runner.states.set(id, null)
    w.clock.at += 3_600_000
    expect((await activeRuns(w.deps)).map((run) => run.id)).toEqual([id])
  })
})

Deno.test(`wait answers 0 when done, 3 when blocked and 124 while it still runs`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const running = await started(w)
    const timedOut = await wait(w.deps, running, 30)
    expect(timedOut.code).toBe(124)
    expect(w.clock.at - T0.getTime()).toBe(30_000)

    for (const [answer, code] of [[`done`, 0], [`blocked`, 3]] as const) {
      const id = await started(w)
      const line = resultLine({ structured_output: { ...ANSWER, status: answer } })
      w.files.append(runFiles(RUNS_DIR, id).events, `${line}\n`)
      w.env.set(`SERVICE_RESULT`, `success`)
      await finish(w.deps, id)
      expect((await wait(w.deps, id, 30)).code).toBe(code)
    }
  })
})

Deno.test(`a NUL in a run's text, tool line and answer is stored as U+FFFD and the run ends done`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.claude.run = (events) => {
      const said = spendLine(`msg_1`, 100, [
        { type: `text`, text: `Reading\0 it 🙂` },
        { type: `tool_use`, name: `Bash`, input: { description: `List\0 files` } },
      ])
      const answer = { ...ANSWER, summary: `hel\0lo`, noticed: [`a\0b`] }
      w.files.append(events, `${said}\n${resultLine({ structured_output: answer })}\n`)
      return 0
    }
    const id = await started(w)
    await supervise(w.deps, id)
    w.env.set(`SERVICE_RESULT`, `success`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `done` },
    })

    const run = (await getRun(sql, id))!
    expect(run.activity).toBe(`Reading\uFFFD it 🙂`)
    expect(run.result).toEqual({
      ...ANSWER,
      summary: `hel\uFFFDlo`,
      noticed: [`a\uFFFDb`],
      subtype: `success`,
    })
    expect([run.costMicros, run.turns]).toEqual([12_300, 2])
    const tools = (await runEvents(sql, id)).filter((event) => event.kind === RunEventKind.Tool)
    expect(tools.map((event) => event.detail)).toEqual([`Bash: List\uFFFD files`])
  })
})

Deno.test(`a NUL in a call's id or the reader's saved state is stored as U+FFFD`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const init = { type: `system`, subtype: `init`, model: `claude-haiku\0` }
    const lines = `${JSON.stringify(init)}\n${spendLine(`msg\0`, 100)}\n`
    w.files.append(runFiles(RUNS_DIR, id).events, lines)
    await watchOnce(w.deps, (await getRun(sql, id))!)
    const state = (await ingestState(sql, id))!
    expect(state.stream).toEqual({ model: `claude-haiku\uFFFD` })
    expect(state.estimate.recent.map((call) => call.id)).toEqual([`msg\uFFFD`])
  })
})

Deno.test(`a refused command cut through an emoji is stored well formed and the run ends done`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    // The emoji's first half is the last character the cut keeps.
    const command = `${`ab `.repeat(666)}c🙂 tail`
    expect(command.slice(0, DENIED_COMMAND_MAX).isWellFormed()).toBe(false)
    const denials = [{ tool_name: `Bash`, tool_input: { command } }]
    w.claude.run = (events) => {
      w.files.append(events, `${resultLine({ permission_denials: denials })}\n`)
      return 0
    }
    const id = await started(w)
    await supervise(w.deps, id)
    w.env.set(`SERVICE_RESULT`, `success`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `done` },
    })
    expect((await getRun(sql, id))!.result?.denied).toEqual([
      { id: null, detail: `Bash: ${command.slice(0, DENIED_COMMAND_MAX - 1)}\uFFFD` },
    ])
  })
})

Deno.test(`ingest reads only new bytes and drops a read whose offset moved`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const events = runFiles(RUNS_DIR, id).events
    const tool = { type: `tool_use`, name: `Bash`, input: { description: `list`, command: `ls` } }
    w.files.append(events, `${spendLine(`msg_1`, 10, [tool])}\n`)
    await ingest(sql, w.files, id, events, w.deps.now, false)
    const firstOffset = (await ingestState(sql, id))!.offset
    expect(firstOffset).toBe(w.files.files.get(events)!.length)
    w.files.append(events, `${spendLine(`msg_2`, 10)}\n`)
    await ingest(sql, w.files, id, events, w.deps.now, false)
    expect(w.files.reads.at(-1)?.offset).toBe(firstOffset)
    const tools = (await runEvents(sql, id)).filter((event) => event.kind === RunEventKind.Tool)
    expect(tools.map((event) => event.detail)).toEqual([`Bash: list`])

    const state = (await ingestState(sql, id))!
    const stale = await saveIngest(sql, id, {
      from: firstOffset,
      to: firstOffset + 1,
      estimate: state.estimate,
      tools: [`Bash: again`],
      activity: null,
      outcome: null,
      limits: null,
      stream: { lastMessage: `prose` },
      at: w.deps.now(),
    })
    expect(stale).toBe(false)
    expect(await ingestState(sql, id)).toEqual(state)
  })
})

Deno.test(`ingest carries the reader's state to a later call, and reads a malformed one as none`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, CODEX_INPUT)
    const run = (await getRun(sql, id))!
    const events = runFiles(RUNS_DIR, id).events
    const read = (lines: readonly string[], state: StreamState | null) =>
      codexAgent.readEvents(lines, run, state)
    const message = { type: `item.completed`, item: { type: `agent_message`, text: `Done.` } }
    w.files.append(events, `${JSON.stringify(message)}\n`)
    await ingest(sql, w.files, id, events, w.deps.now, false, read)
    expect((await ingestState(sql, id))!.stream).toEqual({ lastMessage: `prose` })
    const usage = { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 }
    w.files.append(events, `${JSON.stringify({ type: `turn.completed`, usage })}\n`)
    await ingest(sql, w.files, id, events, w.deps.now, false, read)
    expect((await getRun(sql, id))!.result).toEqual({
      subtype: `success`,
      answer_error: `the last message is no JSON answer`,
    })

    await sql`UPDATE runs SET stream_state = '"prose"' WHERE id = ${id}`
    expect((await ingestState(sql, id))!.stream).toBeNull()
  })
})

Deno.test(`a lead run is nudged at exactly 90 minutes and not a second earlier`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    const flag = runFiles(RUNS_DIR, run.id).stopFlag
    w.clock.at = T0.getTime() + HANDOFF_AT_MS - 1000
    await watchOnce(w.deps, run)
    expect(await nudges(sql, run.id)).toBe(0)
    expect(w.files.files.has(flag)).toBe(false)

    w.clock.at = T0.getTime() + HANDOFF_AT_MS
    await watchOnce(w.deps, run)
    expect((await runEvents(sql, run.id)).at(-1)).toMatchObject({
      kind: RunEventKind.HandoffNudge,
      detail: `90 min of work`,
    })
    expect(w.files.text(flag)).toBe(handoffText(new Date(w.clock.at)))
  })
})

Deno.test(`a lead run is nudged once however often the supervisor looks`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + HANDOFF_AT_MS
    await watchOnce(w.deps, run)
    const text = w.files.text(runFiles(RUNS_DIR, run.id).stopFlag)
    for (let minute = 0; minute < 3; minute++) {
      w.clock.at += INGEST_POLL_MS
      await watchOnce(w.deps, run)
    }
    expect(await nudges(sql, run.id)).toBe(1)
    expect(w.files.text(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(text)
  })
})

Deno.test(`a read run and a write run are never nudged`, async () => {
  await withSchema(async (sql) => {
    for (const mode of [RunMode.Read, RunMode.Write]) {
      const w = world(sql)
      const run = await supervised(w, mode)
      w.clock.at = T0.getTime() + HANDOFF_AT_MS
      await watchOnce(w.deps, run)
      expect(await nudges(sql, run.id)).toBe(0)
      expect(w.files.files.has(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(false)
    }
  })
})

Deno.test(`a start given an id records and launches the run under that id`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = uuidV7()
    expect(await started(w, { ...INPUT, id })).toBe(id)
    expect((await getRun(sql, id))?.id).toBe(id)
  })
})

Deno.test(`the dispatcher's lead run is stored as a lead and nudged once at 90 minutes`, async () => {
  await withSchema(async (sql) => {
    expect(HANDOFF_AT_SEC).toBe(5400)
    const w = world(sql)
    const item = {
      issue: `acme/shop#7`,
      title: `Fix the thing`,
      source: `p1`,
      reason: null,
      handoff: null,
    }
    const id = await started(w, leadInput(item, `The brief.`, NO_WHY, NO_FACTS))
    const run = (await getRun(sql, id))!
    expect(run.mode).toBe(RunMode.Lead)

    w.clock.at = T0.getTime() + HANDOFF_AT_MS - 1000
    await watchOnce(w.deps, run)
    expect(await nudges(sql, id)).toBe(0)

    w.clock.at += 1000
    await watchOnce(w.deps, run)
    expect(await nudges(sql, id)).toBe(1)

    w.clock.at += INGEST_POLL_MS
    await watchOnce(w.deps, run)
    expect(await nudges(sql, id)).toBe(1)
  })
})

Deno.test(`a deadline of exactly 105 minutes gets no nudge, one second more does`, async () => {
  await withSchema(async (sql) => {
    expect(HANDOFF_MIN_DEADLINE_SEC).toBe(6300)
    for (const [deadlineSec, expected] of [[6300, 0], [6301, 1]]) {
      const w = world(sql)
      const run = await supervised(w, RunMode.Lead, deadlineSec)
      w.clock.at = T0.getTime() + HANDOFF_AT_MS
      await watchOnce(w.deps, run)
      expect(await nudges(sql, run.id)).toBe(expected)
    }
  })
})

for (
  const [name, ask] of [
    [`a graceful stop`, (sql, id, at) => recordStop(sql, id, false, `owner`, at)],
    [`a stop now`, (sql, id, at) => recordStop(sql, id, true, `owner`, at)],
    [`a stop`, (sql, id, at) => addEvent(sql, id, RunEventKind.Stop, `by hand`, at)],
  ] as [string, (sql: postgres.Sql, id: string, at: Date) => Promise<unknown>][]
) {
  Deno.test(`a run is not nudged after ${name}`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      const run = await supervised(w)
      w.clock.at = T0.getTime() + HANDOFF_AT_MS
      await ask(sql, run.id, w.deps.now())
      await watchOnce(w.deps, run)
      expect(await nudges(sql, run.id)).toBe(0)
      expect(w.files.files.has(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(false)
    })
  })
}

Deno.test(`a nudge whose flag write fails records nothing and is sent on the next look`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + HANDOFF_AT_MS
    const failing = { ...w.files, writePrivate: () => Promise.reject(new Error(`disk full`)) }
    await expect(watchOnce({ ...w.deps, files: failing }, run)).rejects.toThrow(`disk full`)
    expect(await nudges(sql, run.id)).toBe(0)

    w.clock.at += INGEST_POLL_MS
    await watchOnce(w.deps, run)
    expect(await nudges(sql, run.id)).toBe(1)
    expect(w.files.text(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(
      handoffText(new Date(w.clock.at)),
    )
  })
})

Deno.test(`a nudged run has no stop pending and the supervisor never stops it`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + HANDOFF_AT_MS
    await watchOnce(w.deps, run)
    expect(await readRunStop(sql, run.id)).toBeNull()

    w.clock.at += 24 * 3_600_000
    await watchOnce(w.deps, run)
    await stopCheck(w.deps, run.id, { written: false })
    expect(w.runner.stopped).toEqual([])
    expect(await readRunStop(sql, run.id)).toBeNull()
  })
})

Deno.test(`a nudged run ends with the status its answer gives`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + HANDOFF_AT_MS
    await watchOnce(w.deps, run)
    w.files.append(runFiles(RUNS_DIR, run.id).events, `${resultLine()}\n`)
    w.env.set(`SERVICE_RESULT`, `success`)
    await finish(w.deps, run.id)
    expect((await getRun(sql, run.id))!.status).toBe(RunStatus.Done)
  })
})

Deno.test(`a graceful stop from the command line replaces the nudge's text`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + HANDOFF_AT_MS
    await watchOnce(w.deps, run)
    w.clock.at += INGEST_POLL_MS
    await stop(w.deps, run.id, false)
    expect(await kinds(sql, run.id)).toContain(RunEventKind.StopRequest)
    expect(w.files.text(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(
      wrapUpText(new Date(w.clock.at)),
    )
  })
})

const LEAD_ISSUE = `acme/shop#7`
const LEAD: StartInput = { ...INPUT, mode: RunMode.Lead, issue: LEAD_ISSUE }

const rowsOn = async (sql: postgres.Sql, issue: string) =>
  (await sql<{ id: string }[]>`SELECT id FROM runs WHERE issue = ${issue}`).map((row) => row.id)

const noLeadRoom = { code: 1, body: { success: false, error: `no longer room for a lead` } }

async function freeSlot(sql: postgres.Sql | postgres.TransactionSql, project = ``) {
  const [row] = await sql<{ free: boolean }[]>`SELECT NOT EXISTS (
    SELECT FROM runs WHERE status = ${RunStatus.Running} AND mode = ${RunMode.Lead}
      AND issue LIKE ${project + `%`}
  ) AS free`
  return row.free
}

/** Hold this launch at sign-in until a competing lead has started. */
async function delayedLead(w: World, competing: () => Promise<void>, project = ``) {
  const input = { ...LEAD, hasRoom: (tx: postgres.TransactionSql) => freeSlot(tx, project) }
  return await start({
    ...w.deps,
    async signIn(provider, account) {
      await competing()
      return await w.deps.signIn(provider, account)
    },
  }, input)
}

// https://github.com/spy4x/issuemill/issues/2471
Deno.test(`a delayed lead loses the last global slot to another issue without a trace`, async () => {
  await withSchema((sql) =>
    withHints(sql, async (hints) => {
      const w = world(sql)
      expect(await freeSlot(sql)).toBe(true)
      let first: string | undefined
      let files: number | undefined
      const before = await hints.fence()
      const result = await delayedLead(w, async () => {
        first = await started(w, { ...LEAD, issue: `acme/seed#8` })
        files = w.files.files.size
      })
      expect(result).toEqual(noLeadRoom)
      expect(await rowsOn(sql, LEAD_ISSUE)).toEqual([])
      expect(w.runner.started.map((unit) => unit.id)).toEqual([first])
      expect(w.files.files.size).toBe(files)
      expect(await hints.fence()).toBe(before + 1)
    })
  )
})

Deno.test(`a guarded lead inserts in the transaction that found room`, async () => {
  await withSchema(async (sql) => {
    let checked: string | undefined
    const id = await started(world(sql), {
      ...LEAD,
      async hasRoom(tx) {
        const [row] = await tx`SELECT pg_current_xact_id()::text AS id`
        checked = row.id
        return true
      },
    })
    const [row] = await sql`SELECT xmin::text AS id FROM runs WHERE id = ${id}`
    expect(checked).toBe(row.id)
  })
})

Deno.test(`a full project refuses a guarded lead while another project proceeds`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const result = await delayedLead(w, async () => {
      await started(w, { ...LEAD, issue: `acme/shop#8` })
    }, `acme/shop#`)
    expect(result).toEqual(noLeadRoom)
    await started(w, {
      ...LEAD,
      issue: `acme/seed#9`,
      hasRoom: (tx) => freeSlot(tx, `acme/seed#`),
    })
  })
})

Deno.test(`a failed lead room check releases the lock without starting`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await expect(start(w.deps, {
      ...LEAD,
      hasRoom: () => Promise.reject(new Error(`room unavailable`)),
    })).rejects.toThrow(`room unavailable`)
    expect(await rowsOn(sql, LEAD_ISSUE)).toEqual([])
    expect(w.runner.started).toEqual([])
    const locks = await sql`SELECT FROM pg_locks
      WHERE pid = pg_backend_pid() AND locktype = 'advisory'`
    expect(locks).toHaveLength(0)
  })
})

Deno.test(`concurrent guarded leads serialize their room checks until commit`, async () => {
  await migratedSchema({ max: 2 }).withFreshSchema(async (sql) => {
    await onAccount(sql, `shop`, `personal`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
    const w = world(sql)
    const checks: boolean[] = []
    const launches = [7, 8].map((n) =>
      start(w.deps, {
        ...LEAD,
        issue: `acme/shop#${n}`,
        async hasRoom(tx) {
          const free = await freeSlot(tx)
          checks.push(free)
          // Hold the first insert until its rival waits for it or reads the same free slot.
          const deadline = Date.now() + 5000
          while (checks.length === 1) {
            await tx`SELECT pg_stat_clear_snapshot()`
            const waiting = await tx`SELECT FROM pg_stat_activity
              WHERE application_name = current_setting('application_name')
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`
            if (waiting.length) break
            if (Date.now() > deadline) throw new Error(`the lead launches never overlapped`)
            await new Promise((resolve) => setTimeout(resolve, 20))
          }
          return free
        },
      })
    )
    await Promise.allSettled(launches)
    const outcomes = await Promise.all(launches)
    expect(checks).toEqual([true, false])
    expect(outcomes.map((result) => result.code).sort()).toEqual([0, 1])
    expect(w.runner.started.length).toBe(1)
  })
})

Deno.test(`a second lead on a running issue is refused and leaves no trace`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const first = await started(w, LEAD)
    const filesBefore = w.files.files.size
    const outcome = await start(w.deps, LEAD)
    expect(outcome).toEqual({
      code: 1,
      body: { success: false, error: `a lead already runs on ${LEAD_ISSUE}` },
    })
    expect(w.runner.started.map((unit) => unit.id)).toEqual([first])
    expect(w.files.files.size).toBe(filesBefore)
    expect(await rowsOn(sql, LEAD_ISSUE)).toEqual([first])
    expect((await getRun(sql, first))?.status).toBe(RunStatus.Running)
  })
})

Deno.test(`a lead may start on an issue whose earlier lead ended`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const first = await started(w, LEAD)
    await closeRun(sql, first, RunStatus.Done, w.deps.now())
    const second = await started(w, LEAD)
    expect((await rowsOn(sql, LEAD_ISSUE)).sort()).toEqual([first, second].sort())
  })
})

Deno.test(`two leads with no issue both start`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const lead = { ...INPUT, mode: RunMode.Lead }
    await started(w, lead)
    await started(w, lead)
    expect(w.runner.started.length).toBe(2)
  })
})

for (const mode of [RunMode.Read, RunMode.Write]) {
  Deno.test(`a run of mode ${mode} may start on an issue a lead runs on`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      await started(w, LEAD)
      await started(w, { ...LEAD, mode })
      expect((await rowsOn(sql, LEAD_ISSUE)).length).toBe(2)
    })
  })
}

Deno.test(`of two leads started at once on one issue exactly one wins`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const outcomes = await Promise.all([start(w.deps, LEAD), start(w.deps, LEAD)])
    expect(outcomes.filter((outcome) => outcome.body.success).length).toBe(1)
    expect(w.runner.started.length).toBe(1)
    expect((await rowsOn(sql, LEAD_ISSUE)).length).toBe(1)
  })
})

Deno.test(`an insert that fails for another reason still throws`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w, LEAD)
    await expect(start(w.deps, { ...INPUT, id })).rejects.toThrow(`runs_pkey`)
  })
})

Deno.test(`a graceful stop from the API replaces the nudge's text`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + HANDOFF_AT_MS
    await watchOnce(w.deps, run)
    w.clock.at += INGEST_POLL_MS
    await recordStop(sql, run.id, false, `owner`, w.deps.now())
    await stopCheck(w.deps, run.id, { written: false })
    expect(w.files.text(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(
      wrapUpText(new Date(w.clock.at)),
    )
  })
})

// The wrap-up request before the deadline.

/** A two-hour deadline, and when its wrap-up window opens. */
const LONG_SEC = 7200
const WINDOW_MS = (LONG_SEC - DEADLINE_WRAP_SEC) * 1000

/** How many wrap-up requests run `id` recorded. */
const wraps = async (sql: postgres.Sql, id: string) =>
  (await kinds(sql, id)).filter((kind) => kind === RunEventKind.DeadlineWrap).length

/** The wrap-up text a run started at {@link T0} with `deadlineSec` gets at `at`. */
const wrapText = (at: number, deadlineSec = LONG_SEC) =>
  deadlineWrapText(new Date(at), new Date(T0.getTime() + deadlineSec * 1000))

Deno.test(`a run with a deadline of 30 minutes or less is never asked to wrap up`, async () => {
  await withSchema(async (sql) => {
    expect(DEADLINE_WRAP_MIN_DEADLINE_SEC).toBe(1800)
    const w = world(sql)
    const run = await supervised(w, RunMode.Lead, 1800)
    for (const sec of [900, 1500, 1799, 1800, 3600]) {
      w.clock.at = T0.getTime() + sec * 1000
      await watchOnce(w.deps, run)
    }
    expect(await wraps(sql, run.id)).toBe(0)
    expect(w.files.files.has(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(false)
  })
})

Deno.test(`a run is not asked to wrap up a second before the last 15 minutes`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w, RunMode.Write, LONG_SEC)
    w.clock.at = T0.getTime() + WINDOW_MS - 1000
    await watchOnce(w.deps, run)
    expect(await wraps(sql, run.id)).toBe(0)
    expect(w.files.files.has(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(false)
  })
})

Deno.test(`a run 15 minutes before its deadline gets the wrap-up text and its event`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w, RunMode.Write, LONG_SEC)
    w.clock.at = T0.getTime() + WINDOW_MS
    await watchOnce(w.deps, run)
    expect((await runEvents(sql, run.id)).at(-1)).toMatchObject({
      kind: RunEventKind.DeadlineWrap,
      detail: `cut at 2026-11-12T12:00:00.000Z`,
    })
    expect(w.files.text(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(wrapText(w.clock.at))
    // No stop: systemd's deadline still ends it.
    expect(await readRunStop(sql, run.id)).toBeNull()
    expect(w.runner.stopped).toEqual([])
  })
})

Deno.test(`a run is asked to wrap up once however often the supervisor looks`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w, RunMode.Write, LONG_SEC)
    w.clock.at = T0.getTime() + WINDOW_MS
    await watchOnce(w.deps, run)
    const text = wrapText(w.clock.at)
    for (let minute = 0; minute < 3; minute++) {
      w.clock.at += INGEST_POLL_MS
      await watchOnce(w.deps, run)
    }
    expect(await wraps(sql, run.id)).toBe(1)
    expect(w.files.text(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(text)
  })
})

for (
  const [name, ask] of [
    [`a graceful stop`, (sql, id, at) => recordStop(sql, id, false, `owner`, at)],
    [`a stop now`, (sql, id, at) => recordStop(sql, id, true, `owner`, at)],
    [`a stop`, (sql, id, at) => addEvent(sql, id, RunEventKind.Stop, `by hand`, at)],
  ] as [string, (sql: postgres.Sql, id: string, at: Date) => Promise<unknown>][]
) {
  Deno.test(`a run is not asked to wrap up after ${name}`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      const run = await supervised(w, RunMode.Write, LONG_SEC)
      w.clock.at = T0.getTime() + WINDOW_MS
      await ask(sql, run.id, w.deps.now())
      await watchOnce(w.deps, run)
      expect(await wraps(sql, run.id)).toBe(0)
      expect(w.files.files.has(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(false)
    })
  })
}

Deno.test(`the wrap-up request replaces the handoff nudge's text`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w, RunMode.Lead, LONG_SEC)
    w.clock.at = T0.getTime() + HANDOFF_AT_MS
    await watchOnce(w.deps, run)
    expect(await nudges(sql, run.id)).toBe(1)
    w.clock.at = T0.getTime() + WINDOW_MS
    await watchOnce(w.deps, run)
    expect(await wraps(sql, run.id)).toBe(1)
    expect(w.files.text(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(wrapText(w.clock.at))
  })
})

Deno.test(`a run of every mode is asked to wrap up`, async () => {
  await withSchema(async (sql) => {
    for (const mode of [RunMode.Read, RunMode.Write, RunMode.Lead]) {
      const w = world(sql)
      const run = await supervised(w, mode, LONG_SEC)
      w.clock.at = T0.getTime() + WINDOW_MS
      await watchOnce(w.deps, run)
      expect([mode, await wraps(sql, run.id)]).toEqual([mode, 1])
      expect(w.files.text(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(wrapText(w.clock.at))
    }
  })
})

Deno.test(`a lead asked to wrap up gets no handoff nudge after it`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w, RunMode.Lead, LONG_SEC)
    await addEvent(sql, run.id, RunEventKind.DeadlineWrap, `cut at by hand`, w.deps.now())
    w.clock.at = T0.getTime() + HANDOFF_AT_MS
    await watchOnce(w.deps, run)
    expect(await nudges(sql, run.id)).toBe(0)
    expect(w.files.files.has(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(false)
  })
})

// A shutdown is no failure.

/** Finishes run `id` as systemd's `ExecStopPost` would after `result`, and answers the run. */
async function finished(w: World, id: string, result = `signal`): Promise<Run> {
  w.env.set(`SERVICE_RESULT`, result)
  await finish(w.deps, id)
  return (await getRun(w.deps.sql, id))!
}

Deno.test(`a run with no result cut off by a shutdown ends stopped and is settled so`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.shutdown.down = true
    expect((await finished(w, id)).status).toBe(RunStatus.Stopped)
    expect((await runEvents(sql, id)).at(-1)?.detail).toBe(
      `stopped (the machine is shutting down, signal)`,
    )
    expect(w.settled.map((run) => [run.id, run.status])).toEqual([[id, RunStatus.Stopped]])
  })
})

Deno.test(`a run with no result and no shutdown still ends failed`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    expect((await finished(w, id)).status).toBe(RunStatus.Failed)
    expect((await runEvents(sql, id)).at(-1)?.detail).toBe(`failed (signal)`)
  })
})

Deno.test(`a run that answered ends with its answer during a shutdown`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.files.append(runFiles(RUNS_DIR, id).events, `${resultLine()}\n`)
    w.shutdown.down = true
    expect((await finished(w, id, `success`)).status).toBe(RunStatus.Done)
  })
})

Deno.test(`a run killed at its deadline during a shutdown is still a timeout`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.shutdown.down = true
    expect((await finished(w, id, `timeout`)).status).toBe(RunStatus.Timeout)
  })
})

Deno.test(`a shutdown check that throws counts as no shutdown`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.shutdown.down = new Error(`no systemctl`)
    expect((await finished(w, id)).status).toBe(RunStatus.Failed)
  })
})

/** Run `id`'s unit gone a minute after {@link T0}, and the runs `activeRuns` keeps. */
async function goneAfterMinute(w: World, id: string): Promise<Run[]> {
  w.runner.states.set(id, { alive: false, result: `success` })
  w.clock.at = T0.getTime() + 61_000
  return await activeRuns(w.deps)
}

Deno.test(`a run whose unit is gone and that started before the boot is closed as stopped`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.boot.at = new Date(T0.getTime() + 30_000)
    expect(await goneAfterMinute(w, id)).toEqual([])
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Stopped)
    expect((await runEvents(sql, id)).at(-1)?.detail).toBe(
      `stopped (the machine restarted, unit gone without finish, success)`,
    )
    expect(w.settled.map((run) => run.status)).toEqual([RunStatus.Stopped])
  })
})

Deno.test(`a run whose unit is gone and that started after the boot is closed as failed`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.boot.at = new Date(T0.getTime() - 1000)
    await goneAfterMinute(w, id)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Failed)
  })
})

Deno.test(`a run whose unit is gone is closed as failed when the boot time is unknown`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.boot.at = null
    await goneAfterMinute(w, id)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Failed)
  })
})

/** A started run that belongs to another machine: this host has no unit for it. */
async function startedElsewhere(w: World): Promise<string> {
  const id = await started(w)
  await w.deps.sql`UPDATE runs SET worker_node = ${uuidV7()} WHERE id = ${id}`
  w.runner.states.set(id, { alive: false, result: `success` })
  return id
}

/** Every run id `activeRuns` asks this host's systemd about. */
function askedUnits(w: World): string[] {
  const asked: string[] = []
  const status = w.runner.status
  w.runner.status = (id) => {
    asked.push(id)
    return status(id)
  }
  return asked
}

Deno.test(`a run keeps the worker node it was inserted with, and none when started here`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const local = (await getRun(sql, await started(w)))!
    const workerNode = uuidV7()
    const id = uuidV7()
    await insertRun(sql, { ...local, id, workerNode })
    expect((await getRun(sql, id))!.workerNode).toBe(workerNode)
    const rows = await sql`SELECT worker_node FROM runs WHERE id = ${local.id}`
    expect(rows).toEqual([{ worker_node: null }])
  })
})

Deno.test(`another machine's run stays running while a local run with a gone unit is closed`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const remote = await startedElsewhere(w)
    const local = await started(w, { ...INPUT, id: uuidV7() })
    w.runner.states.set(local, { alive: false, result: `success` })
    w.clock.at += 61_000
    const asked = askedUnits(w)
    expect((await activeRuns(w.deps)).map((run) => run.id)).toEqual([remote])
    expect((await getRun(sql, remote))!.status).toBe(RunStatus.Running)
    expect((await getRun(sql, local))!.status).toBe(RunStatus.Failed)
    expect(asked).toEqual([local])
    expect(w.docker.calls.flat().filter((arg) => arg.includes(remote))).toEqual([])
  })
})

Deno.test(`another machine's run started before this host booted stays running`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await startedElsewhere(w)
    w.boot.at = new Date(T0.getTime() + 30_000)
    w.clock.at += 61_000
    expect((await activeRuns(w.deps)).map((run) => run.id)).toEqual([id])
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Running)
    expect(w.docker.calls).toEqual([])
  })
})

for (const now of [false, true]) {
  const form = now ? `stop --now` : `stop`
  Deno.test(`${form} refuses another machine's running run and changes nothing`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      const id = await startedElsewhere(w)
      const before = await kinds(sql, id)
      const written: string[] = []
      const write = w.files.writePrivate
      w.files.writePrivate = (path, text) => {
        written.push(path)
        return write(path, text)
      }
      const outcome = await stop(w.deps, id, now)
      expect(outcome.body).toEqual({
        success: false,
        error: `run ${id} is on another machine and cannot be stopped from here`,
      })
      expect(await kinds(sql, id)).toEqual(before)
      expect(await readRunStop(sql, id)).toBeNull()
      expect(written).toEqual([])
      expect(w.runner.stopped).toEqual([])
    })
  })
}

Deno.test(`stop answers the status of another machine's run that has ended`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await startedElsewhere(w)
    await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = now() WHERE id = ${id}`
    expect((await stop(w.deps, id, false)).body).toEqual({
      success: true,
      output: { id, status: `done` },
    })
  })
})

/** A started cloud run: this host has no unit for it. */
async function startedInCloud(w: World): Promise<string> {
  const id = await started(w)
  await w.deps.sql`UPDATE runs SET place = ${RunPlace.Cloud},
    cloud_branch = ${`cloud/run-${id}`}, cloud_session = ${`sess-${id}`} WHERE id = ${id}`
  w.runner.states.set(id, { alive: false, result: `success` })
  return id
}

Deno.test(`a run round-trips cloud place, branch, and session and defaults to local`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const local = (await getRun(sql, await started(w)))!
    expect(local.place).toBe(RunPlace.Local)
    expect(local.cloudBranch).toBeNull()
    expect(local.cloudSession).toBeNull()

    const id = uuidV7()
    await insertRun(sql, {
      ...local,
      id,
      place: RunPlace.Cloud,
      cloudBranch: `cloud/branch-1`,
      cloudSession: `session-1`,
    })
    const saved = (await getRun(sql, id))!
    expect(saved.place).toBe(RunPlace.Cloud)
    expect(saved.cloudBranch).toBe(`cloud/branch-1`)
    expect(saved.cloudSession).toBe(`session-1`)
  })
})

Deno.test(`a cloud run stays running while a local run with a gone unit is closed`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const cloud = await startedInCloud(w)
    const local = await started(w, { ...INPUT, id: uuidV7() })
    w.runner.states.set(local, { alive: false, result: `success` })
    w.clock.at += 61_000
    const asked = askedUnits(w)
    expect((await activeRuns(w.deps)).map((run) => run.id)).toEqual([cloud])
    expect((await getRun(sql, cloud))!.status).toBe(RunStatus.Running)
    expect((await getRun(sql, local))!.status).toBe(RunStatus.Failed)
    expect(asked).toEqual([local])
    expect(w.docker.calls.flat().filter((arg) => arg.includes(cloud))).toEqual([])
  })
})

for (const now of [false, true]) {
  const form = now ? `stop --now` : `stop`
  Deno.test(`${form} refuses a running cloud run and changes nothing`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      const id = await startedInCloud(w)
      const before = await kinds(sql, id)
      const outcome = await stop(w.deps, id, now)
      expect(outcome.body).toEqual({
        success: false,
        error: `run ${id} is a cloud run and cannot be stopped from here`,
      })
      expect(await kinds(sql, id)).toEqual(before)
      expect(await readRunStop(sql, id)).toBeNull()
      expect(w.runner.stopped).toEqual([])
    })
  })
}

Deno.test(`cloud OverAlert closing step skips warnOver when costMicros is null`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await startedInCloud(w)
    await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = now(), cost_micros = NULL,
      closing_steps = ${[ClosingStep.OverAlert]}::int2[] WHERE id = ${id}`
    const run = (await getRun(sql, id))!
    expect(run.costMicros).toBeNull()
    const outcome = await doClosingStep(w.deps, run, ClosingStep.OverAlert)
    expect(outcome).toBeNull()
    expect(w.pushed).toEqual([])
  })
})

Deno.test(`cloud lead failures never hold the account and are excluded from local streak`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const base = (await getRun(sql, await started(w)))!
    const t1 = new Date(T0.getTime() + 1_000)
    const t2 = new Date(T0.getTime() + 2_000)
    const t3 = new Date(T0.getTime() + 3_000)
    const t4 = new Date(T0.getTime() + 4_000)
    const t5 = new Date(T0.getTime() + 5_000)

    const insertEnded = async (
      place: RunPlace,
      endedAt: Date,
      issue: string,
    ): Promise<Run> => {
      const id = uuidV7()
      await insertRun(sql, {
        ...base,
        id,
        mode: RunMode.Lead,
        account: `personal`,
        issue,
        place,
      })
      await closeRun(sql, id, RunStatus.Failed, endedAt, null)
      return (await getRun(sql, id))!
    }

    // Two failed cloud runs never hold.
    const c1 = await insertEnded(RunPlace.Cloud, t1, `spy4x/seed#901`)
    const c2 = await insertEnded(RunPlace.Cloud, t2, `spy4x/seed#902`)
    expect(await holdOnTwoFailures(sql, w.deps.push, c1, t1)).toBeNull()
    expect(await holdOnTwoFailures(sql, w.deps.push, c2, t2)).toBeNull()
    expect(await sql`SELECT account FROM engine_account_holds WHERE account = 'personal'`)
      .toEqual([])

    // One local failure after cloud failures does not hold.
    const l1 = await insertEnded(RunPlace.Local, t3, `spy4x/seed#903`)
    expect(await holdOnTwoFailures(sql, w.deps.push, l1, t3)).toBeNull()
    expect(await sql`SELECT account FROM engine_account_holds WHERE account = 'personal'`)
      .toEqual([])

    // A cloud failure between two local failures is excluded from the streak, so the second local holds.
    const c3 = await insertEnded(RunPlace.Cloud, t4, `spy4x/seed#904`)
    expect(await holdOnTwoFailures(sql, w.deps.push, c3, t4)).toBeNull()
    const l2 = await insertEnded(RunPlace.Local, t5, `spy4x/seed#905`)
    await holdOnTwoFailures(sql, w.deps.push, l2, t5)
    expect(await sql`SELECT account FROM engine_account_holds WHERE account = 'personal'`)
      .toEqual([{ account: `personal` }])
  })
})

Deno.test(`a settle that throws for a gone unit closed as stopped is recorded on the run`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.boot.at = new Date(T0.getTime() + 30_000)
    w.settle.run = () => Promise.reject(new Error(`no database`))
    await goneAfterMinute(w, id)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Stopped)
    expect((await runEvents(sql, id)).at(-1)).toMatchObject({
      kind: RunEventKind.Error,
      detail: `the run's queue item was not settled: no database`,
    })
  })
})

/** Run `id`'s estimate as its stored events give it. */
const estimateOf = async (sql: postgres.Sql, id: string) =>
  (await ingestState(sql, id))?.estimate.micros ?? 0

Deno.test(`a stopped run whose unit is gone keeps its estimate as cost and loses its containers`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.files.append(runFiles(RUNS_DIR, id).events, `${spendLine(`msg_1`, 100)}\n`)
    await recordStop(sql, id, true, `api stop now by user 7`, w.deps.now())
    await stopCheck(w.deps, id, { written: false })
    await goneAfterMinute(w, id)
    const run = (await getRun(sql, id))!
    expect(run.status).toBe(RunStatus.Stopped)
    expect(run.costMicros).toBeGreaterThan(0)
    expect(run.costMicros).toBe(await estimateOf(sql, id))
    expect(w.docker.calls[0]).toContain(`label=agent-run=${id}`)
    expect((await runEvents(sql, id)).at(-1)?.detail).toBe(
      `stopped (unit gone without finish, success)`,
    )
  })
})

Deno.test(`a run with no answer from before the boot ends stopped with its cost`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.files.append(runFiles(RUNS_DIR, id).events, `${spendLine(`msg_1`, 100)}\n`)
    w.boot.at = new Date(T0.getTime() + 30_000)
    await goneAfterMinute(w, id)
    const run = (await getRun(sql, id))!
    expect(run.status).toBe(RunStatus.Stopped)
    expect(run.costMicros).toBeGreaterThan(0)
    expect(run.costMicros).toBe(await estimateOf(sql, id))
  })
})

Deno.test(`a run that answered before the boot ends with its answer`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.files.append(runFiles(RUNS_DIR, id).events, `${resultLine()}\n`)
    w.boot.at = new Date(T0.getTime() + 30_000)
    await goneAfterMinute(w, id)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Done)
    expect((await runEvents(sql, id)).at(-1)?.detail).toBe(
      `done (unit gone without finish, success)`,
    )
  })
})

Deno.test(`a run from before the boot whose finish throws is still closed as stopped`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.boot.at = new Date(T0.getTime() + 30_000)
    w.docker.answer = () => {
      throw new Error(`docker hung up`)
    }
    await goneAfterMinute(w, id)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Stopped)
    expect((await runEvents(sql, id)).at(-1)?.detail).toBe(
      `stopped (the machine restarted, unit gone without finish, success)`,
    )
    expect(w.settled.map((run) => run.status)).toEqual([RunStatus.Stopped])
    expect(w.logged.map((line) => JSON.parse(line))).toEqual([
      { level: `error`, event: `run.finish_failed`, runId: id, message: `docker hung up` },
    ])
  })
})

Deno.test(`a stopped run whose finish throws keeps its stored cost, else its estimate`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const estimated = await started(w)
    const silent = await started(w)
    const reported = await started(w)
    const spend = `${spendLine(`msg_1`, 100)}\n`
    w.files.append(runFiles(RUNS_DIR, estimated).events, spend)
    w.files.append(runFiles(RUNS_DIR, reported).events, `${spend}${resultLine()}\n`)
    for (const id of [estimated, silent, reported]) {
      await watchOnce(w.deps, (await getRun(sql, id))!)
      await recordStop(sql, id, true, `api stop now by user 7`, w.deps.now())
      await stopCheck(w.deps, id, { written: false })
      w.runner.states.set(id, { alive: false, result: `success` })
    }
    w.docker.answer = () => {
      throw new Error(`docker hung up`)
    }
    w.clock.at = T0.getTime() + 61_000
    expect(await activeRuns(w.deps)).toEqual([])
    const estimate = await estimateOf(sql, estimated)
    expect(estimate).toBeGreaterThan(0)
    expect(await estimateOf(sql, reported)).not.toBe(12_300)
    const costs = []
    for (const id of [estimated, silent, reported]) {
      const run = (await getRun(sql, id))!
      costs.push([run.status, run.costMicros])
    }
    expect(costs).toEqual([
      [RunStatus.Stopped, estimate],
      [RunStatus.Stopped, null],
      [RunStatus.Stopped, 12_300],
    ])
  })
})

// A unit that ended without its finish (a deploy rewrote its code) is finished by activeRuns.

Deno.test(`a gone unit's run that answered done ends done, and its End event names the gone unit`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.files.append(runFiles(RUNS_DIR, id).events, `${resultLine()}\n`)
    expect(await goneAfterMinute(w, id)).toEqual([])
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Done)
    expect((await runEvents(sql, id)).at(-1)?.detail).toBe(
      `done (unit gone without finish, success)`,
    )
    expect(w.settled.map((run) => run.status)).toEqual([RunStatus.Done])
    expect(w.docker.calls.length).toBeGreaterThan(0)
  })
})

Deno.test(`a gone unit's parked run records its ask and sends its push once, however often activeRuns runs`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const answer = {
      ...ANSWER,
      status: `parked`,
      needs_owner: `Rotate the key`,
      good_news: `Shipped`,
    }
    w.files.append(runFiles(RUNS_DIR, id).events, `${resultLine({ structured_output: answer })}\n`)
    await goneAfterMinute(w, id)
    await activeRuns(w.deps)
    await activeRuns(w.deps)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Parked)
    const asks = await sql`SELECT kind, question, run_id FROM asks ORDER BY id`
    expect(asks.map((ask) => [ask.kind, ask.question, ask.run_id])).toEqual([
      [`action`, `Rotate the key`, id],
    ])
    expect(w.pushed.map(([push, runId]) => [push.kind, runId])).toEqual([[PushKind.Good, id]])
    expect(w.settled.map((run) => run.id)).toEqual([id])
  })
})

Deno.test(`a gone unit's run with systemd result timeout ends timed out`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    w.runner.states.set(id, { alive: false, result: `timeout` })
    w.clock.at = T0.getTime() + 61_000
    await activeRuns(w.deps)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Timeout)
    expect((await runEvents(sql, id)).at(-1)?.detail).toBe(
      `timeout (unit gone without finish, timeout)`,
    )
  })
})

Deno.test(`a gone unit whose finish throws is closed as failed and logged, and the next row still goes on`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const broken = await started(w)
    // A later start, so `activeRuns` reaches the broken row first.
    w.clock.at += 1000
    const next = await started(w)
    w.files.append(runFiles(RUNS_DIR, next).events, `${resultLine()}\n`)
    w.docker.answer = (args) => {
      if (args.includes(`label=agent-run=${broken}`)) throw new Error(`docker hung up`)
      return { success: true, code: 0, stdout: ``, stderr: `` }
    }
    w.runner.states.set(next, { alive: false, result: `success` })
    expect(await goneAfterMinute(w, broken)).toEqual([])
    expect((await getRun(sql, broken))!.status).toBe(RunStatus.Failed)
    expect((await runEvents(sql, broken)).at(-1)?.detail).toBe(
      `failed (unit gone without finish, success)`,
    )
    expect(w.logged.map((line) => JSON.parse(line))).toEqual([
      { level: `error`, event: `run.finish_failed`, runId: broken, message: `docker hung up` },
    ])
    expect(w.settled.map((run) => [run.id, run.status])).toEqual([
      [broken, RunStatus.Failed],
      [next, RunStatus.Done],
    ])
  })
})

// The hold on an account after two of its lead runs failed (spy4x/issuemill#937).

/** A lead run on `issue` that ends through `finish`: no answer unless `line`, after `result`. */
async function endedLead(
  w: World,
  issue: string | null,
  result = `exit-code`,
  line?: string,
  mode = RunMode.Lead,
  input = INPUT,
): Promise<string> {
  // A group starts nothing on a held account, so the run starts as one already going when the
  // hold was set.
  const held = await w.deps.sql`DELETE FROM engine_account_holds RETURNING *`
  const id = await started(w, { ...input, id: uuidV7(), mode, issue: issue ?? undefined })
  for (const row of held) {
    await w.deps.sql`INSERT INTO engine_account_holds ${w.deps.sql(row)}`
  }
  if (line) w.files.append(runFiles(RUNS_DIR, id).events, `${line}\n`)
  w.clock.at += 1000
  await finished(w, id, result)
  return id
}

const holdPushes = (w: World) =>
  w.pushed.filter(([push]) => push.title.startsWith(`Issuemill held`))

/**
 * Each account's hold row: its wait in whole minutes from when it was set to its end, and the wait
 * it records, in minutes, `null` for a limit refusal's hold.
 */
const accountHolds = async (sql: postgres.Sql) =>
  (await sql<{ account: string; until: Date; createdAt: Date; waitMs: number | null }[]>`
    SELECT account, until, created_at AS "createdAt", failures_wait_ms AS "waitMs"
    FROM engine_account_holds ORDER BY account`).map((row) => ({
    account: row.account,
    minutes: Math.round((row.until.getTime() - row.createdAt.getTime()) / 60_000),
    failures: row.waitMs === null ? null : row.waitMs / 60_000,
  }))

/**
 * Leaves `account` a hold that ends `endsIn` ms from the world's now (negative: ran out), as
 * earlier failed leads did (a wait of `minutes`) or a limit refusal did (`minutes` `null`).
 */
async function heldBefore(
  w: World,
  minutes: number | null,
  endsIn = -1000,
  account = `personal`,
): Promise<Date> {
  const until = new Date(w.clock.at + endsIn)
  const wait = minutes === null ? null : minutes * 60_000
  await w.deps
    .sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms, created_at)
    VALUES (${account}, ${until}, ${uuidV7()}, ${wait}, ${new Date(until.getTime() - 60_000)})`
  return until
}

Deno.test(`a read run on a held account is refused with the hold's message and leaves nothing, a lapsed hold does not refuse, and neither does its group start a write`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const limit = await heldBefore(w, null, 60_000)
    expect((await start(w.deps, INPUT)).body).toEqual({
      success: false,
      error: limitHold(`personal`, limit.toISOString()),
    })
    expect(await sql`SELECT id FROM runs`).toEqual([])
    expect(w.runner.started).toEqual([])
    expect((await start(w.deps, { ...INPUT, mode: RunMode.Write })).accountUnavailable).toBe(true)
    // A hold the failed leads set refuses in its own words.
    await sql`DELETE FROM engine_account_holds`
    const failed = await heldBefore(w, 15, 60_000)
    expect((await start(w.deps, { ...INPUT, mode: RunMode.Plan })).body).toEqual({
      success: false,
      error: failureHold(`personal`, failed.toISOString()),
    })
    await sql`UPDATE engine_account_holds SET until = ${new Date(w.clock.at - 1000)}`
    await started(w)
  })
})

Deno.test(`#1782 no implicit account, project override or borrowing a tooling account on hold`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await accountInGroup(sql, `neatsoft`, await otherGroup(sql))
    await onAccount(sql, `ringmaster`, `neatsoft`)
    await sql`INSERT INTO engine_accounts (account,provider) VALUES ('neatsoft',${Provider.Claude})`
    const manual = { ...INPUT, cwd: `/work` }
    expect((await start(w.deps, manual)).body).toMatchObject({ success: false })
    expect((await start(w.deps, { ...INPUT, account: `neatsoft` })).body).toEqual({
      success: false,
      error: accountOutsideGroup(`neatsoft`),
    })
    const limit = await heldBefore(w, null, 60_000)
    for (const mode of [RunMode.Read, RunMode.Plan]) {
      expect((await start(w.deps, { ...manual, mode, account: `personal` })).body).toEqual({
        success: false,
        error: limitHold(`personal`, limit.toISOString()),
      })
    }
    expect(w.runner.started).toEqual([])
    const startedByHand = await cliMain([
      `start`,
      `--account`,
      `neatsoft`,
      `--mode`,
      `read`,
      `--model`,
      `haiku`,
      `--cwd`,
      manual.cwd,
      `--brief`,
      `-`,
    ], { ...w.deps, readBrief: () => Promise.resolve(new TextEncoder().encode(INPUT.brief)) })
    if (!startedByHand.body.success) throw new Error(startedByHand.body.error)
    const { id } = startedByHand.body.output as { id: string }
    expect((await getRun(sql, id))!.account).toBe(`neatsoft`)
    expect((await unitClaudeArgs(w)).slice(7, 10)).toEqual([`claude-as`, `neatsoft`, `-p`])
  })
})

const pauseAudits = (sql: postgres.Sql) =>
  sql<{ actorUserId: number | null; details: Record<string, string | null> }[]>`
    SELECT actor_user_id AS "actorUserId", details FROM audit_events
    WHERE event_kind = ${PAUSE_SET_EVENT} ORDER BY id`

Deno.test(`two failed lead runs of an account hold it for 15 minutes, with no push, and pause no engine`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await endedLead(w, `spy4x/seed#1`)
    expect(await accountHolds(sql)).toEqual([])
    const second = await endedLead(w, `spy4x/seed#2`)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 15, failures: 15 }])
    const [{ runId }] = await sql<{ runId: string }[]>`
      SELECT run_id AS "runId" FROM engine_account_holds`
    expect(runId).toBe(second)
    expect(await readOwnPause(sql)).toBeNull()
    expect(await pauseAudits(sql)).toEqual([])
    expect(holdPushes(w)).toEqual([])
  })
})

Deno.test(`a failed lead of one account and then one of another hold neither, and the first's next failure holds only it`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await signedClientApp(sql)
    await endedLead(w, `spy4x/seed#1`)
    await endedLead(w, `acme/client-app#1`, `exit-code`, undefined, RunMode.Lead, NEATSOFT_INPUT)
    expect(await accountHolds(sql)).toEqual([])
    await endedLead(w, `spy4x/seed#2`)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 15, failures: 15 }])
  })
})

// spy4x/issuemill#932: a short network fault stopped leads for a day, and its push was lost.
Deno.test(`an account's leads that fail again after a wait double it, and from an hour on each wait sends an urgent push naming it`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await heldBefore(w, 15)
    const first = await endedLead(w, `spy4x/seed#1`)
    const second = await endedLead(w, `spy4x/seed#2`)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 30, failures: 30 }])
    expect(holdPushes(w)).toEqual([])
    // That wait runs out, and the next lead fails too.
    await sql`UPDATE engine_account_holds SET until = ${new Date(w.clock.at - 1000)}`
    const third = await endedLead(w, `spy4x/seed#3`)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 60, failures: 60 }])
    const pushes = holdPushes(w)
    expect(pushes.length).toBe(1)
    const [[push, runId]] = pushes
    expect(push.kind).toBe(PushKind.Urgent)
    expect(push.title).toBe(`Issuemill held personal`)
    expect(runId).toBe(third)
    const [{ until }] = await sql<{ until: Date }[]>`SELECT until FROM engine_account_holds`
    expect(push.body).toContain(failureHold(`personal`, until.toISOString()))
    expect(push.body).toContain(`Run ${third} on spy4x/seed#3: failed`)
    expect(push.body).toContain(`Run ${second} on spy4x/seed#2: failed`)
    expect(push.body).not.toContain(first)
    expect(push.body).toContain(`It starts leads of personal again at ${until.toISOString()}.`)
    expect(await readOwnPause(sql)).toBeNull()
  })
})

Deno.test(`the wait after an account's failed leads never passes 4 hours, and still pushes`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await heldBefore(w, 240)
    await endedLead(w, `spy4x/seed#1`)
    await endedLead(w, `spy4x/seed#2`)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 240, failures: 240 }])
    expect(holdPushes(w).length).toBe(1)
  })
})

Deno.test(`a failure hold or a limit hold in force is neither changed nor pushed by two failed leads`, async () => {
  for (const minutes of [60, null]) {
    await withSchema(async (sql) => {
      const w = world(sql)
      const until = await heldBefore(w, minutes, 3_600_000)
      await endedLead(w, `spy4x/seed#1`)
      await endedLead(w, `spy4x/seed#2`)
      expect(await sql`SELECT until, failures_wait_ms AS "waitMs" FROM engine_account_holds`)
        .toEqual([{ until, waitMs: minutes && minutes * 60_000 }])
      expect(holdPushes(w)).toEqual([])
    })
  }
})

Deno.test(`a limit hold that ran out is followed by a failure hold of 15 minutes`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await heldBefore(w, null)
    await endedLead(w, `spy4x/seed#1`)
    await endedLead(w, `spy4x/seed#2`)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 15, failures: 15 }])
  })
})

Deno.test(`a lead that ends well after a failure hold ran out puts the next wait back to 15 minutes`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await heldBefore(w, 120)
    await endedLead(w, `spy4x/seed#1`, `success`, resultLine())
    expect(await accountHolds(sql)).toEqual([])
    await endedLead(w, `spy4x/seed#2`)
    await endedLead(w, `spy4x/seed#3`)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 15, failures: 15 }])
    expect(holdPushes(w)).toEqual([])
  })
})

Deno.test(`a lead that ends well keeps a failure hold in force, a limit hold, and another account's hold`, async () => {
  for (
    const [minutes, endsIn, account] of [
      [60, 3_600_000, `personal`],
      [null, -1000, `personal`],
      [60, -1000, `neatsoft`],
    ] as const
  ) {
    await withSchema(async (sql) => {
      const w = world(sql)
      const until = await heldBefore(w, minutes, endsIn, account)
      await endedLead(w, `spy4x/seed#1`, `success`, resultLine())
      expect(await sql`SELECT account, until FROM engine_account_holds`).toEqual([
        { account, until },
      ])
    })
  }
})

Deno.test(`a lead that ends well while a failure hold is in force leaves its wait to double`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await heldBefore(w, 15, 3_600_000)
    await endedLead(w, `spy4x/seed#1`, `success`, resultLine())
    // That hold runs out, and the next two leads fail.
    await sql`UPDATE engine_account_holds SET until = ${new Date(w.clock.at - 1000)}`
    await endedLead(w, `spy4x/seed#2`)
    await endedLead(w, `spy4x/seed#3`)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 30, failures: 30 }])
  })
})

Deno.test(`one failed lead run with no lead before it holds nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await endedLead(w, `spy4x/seed#1`)
    expect(await accountHolds(sql)).toEqual([])
    expect(holdPushes(w)).toEqual([])
  })
})

Deno.test(`a failed lead run after a done one holds nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await endedLead(w, `spy4x/seed#1`, `success`, resultLine())
    await endedLead(w, `spy4x/seed#2`)
    expect(await accountHolds(sql)).toEqual([])
    expect(holdPushes(w)).toEqual([])
  })
})

Deno.test(`a stopped lead between two failed ones does not break the streak`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await endedLead(w, `spy4x/seed#1`)
    const stopped = await started(w, { ...LEAD, id: uuidV7(), issue: `spy4x/seed#2` })
    await addEvent(sql, stopped, RunEventKind.Stop, `owner`, w.deps.now())
    w.clock.at += 1000
    expect((await finished(w, stopped)).status).toBe(RunStatus.Stopped)
    expect(await accountHolds(sql)).toEqual([])
    await endedLead(w, `spy4x/seed#3`)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 15, failures: 15 }])
  })
})

/** The reconstructed refusal (its module says from what), one event per line. */
const REFUSAL = LIMIT_REFUSAL_EVENTS.join(`\n`)

const holds = (sql: postgres.Sql) =>
  sql<{ account: string; until: Date; runId: string }[]>`
    SELECT account, until, run_id AS "runId"
    FROM engine_account_holds ORDER BY account`

Deno.test(`two leads refused at the usage limit end limited, and a reset already past holds nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const first = await endedLead(w, `spy4x/seed#1`, `exit-code`, REFUSAL)
    expect((await getRun(sql, first))!.status).toBe(RunStatus.Limited)
    const second = await endedLead(w, `spy4x/seed#2`, `exit-code`, REFUSAL)
    expect((await getRun(sql, second))!.status).toBe(RunStatus.Limited)
    expect(holdPushes(w)).toEqual([])
    // The reset the fixture's refusal names is before T0: that window has reset, so no hold.
    expect(await holds(sql)).toEqual([])
    // A refused lead then a failed one is no streak of two failures either.
    await endedLead(w, `spy4x/seed#3`)
    expect(await holds(sql)).toEqual([])
  })
})

Deno.test(`a lead refused at the usage limit between two failed ones does not break the streak`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await endedLead(w, `spy4x/seed#1`)
    await endedLead(w, `spy4x/seed#2`, `exit-code`, REFUSAL)
    expect(await accountHolds(sql)).toEqual([])
    await endedLead(w, `spy4x/seed#3`)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 15, failures: 15 }])
  })
})

Deno.test(`a stopped lead and a lead refused at the usage limit keep a failure hold that ran out`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await heldBefore(w, 120)
    const before = await sql`SELECT * FROM engine_account_holds`
    const stopped = await started(w, { ...LEAD, id: uuidV7(), issue: `spy4x/seed#1` })
    await addEvent(sql, stopped, RunEventKind.Stop, `owner`, w.deps.now())
    w.clock.at += 1000
    expect((await finished(w, stopped)).status).toBe(RunStatus.Stopped)
    // The fixture's reset is before T0, so the refusal writes no hold of its own.
    const refused = await endedLead(w, `spy4x/seed#2`, `exit-code`, REFUSAL)
    expect((await getRun(sql, refused))!.status).toBe(RunStatus.Limited)
    expect(await sql`SELECT * FROM engine_account_holds`).toEqual(before)
  })
})

Deno.test(`a refusal that names a reset ahead holds its account until that reset`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const reset = Math.floor(T0.getTime() / 1000) + 7200
    const rejected = JSON.stringify({
      type: `rate_limit_event`,
      rate_limit_info: { status: `rejected`, resetsAt: reset, rateLimitType: `five_hour` },
    })
    const id = await endedLead(w, `spy4x/seed#1`, `exit-code`, rejected)
    expect(await holds(sql)).toEqual([{
      account: `personal`,
      until: new Date(reset * 1000),
      runId: id,
    }])
  })
})

Deno.test(`a refusal that names no reset holds its account until the weekly reset of its last reading`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const weekly = new Date(T0.getTime() + 2 * 86_400_000)
    await sql`INSERT INTO engine_usage (account, session, weekly, read_at, weekly_resets_at)
      VALUES ('personal', 100, 60, ${T0}, ${weekly})`
    const words = JSON.stringify({
      type: `result`,
      subtype: `success`,
      is_error: true,
      result: `You've hit your limit`,
    })
    const id = await endedLead(w, `spy4x/seed#1`, `exit-code`, words)
    expect(await holds(sql)).toEqual([{ account: `personal`, until: weekly, runId: id }])
  })
})

// spy4x/issuemill#1717: a refused sign-in is no usage limit and no failure.
Deno.test(`a lead refused at its sign-in ends limited, holds its account an hour marked as a sign-in, and pushes a notice`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const weekly = new Date(T0.getTime() + 2 * 86_400_000)
    await sql`INSERT INTO engine_usage (account, session, weekly, read_at, weekly_resets_at)
      VALUES ('personal', 100, 60, ${T0}, ${weekly})`
    const refusal = SIGN_IN_REFUSAL_EVENTS.join(`\n`)
    const first = await endedLead(w, `spy4x/seed#1`, `exit-code`, refusal)
    expect((await getRun(sql, first))!.status).toBe(RunStatus.Limited)
    expect(await sql`SELECT account, until, sign_in AS "signIn" FROM engine_account_holds`)
      .toEqual([{ account: `personal`, until: new Date(w.clock.at + 3_600_000), signIn: true }])
    const notices = () =>
      w.pushed.filter(([push]) => push.title === `personal needs a sign-in`)
        .map(([push, id]) => [push.kind, id])
    expect(notices()).toEqual([[PushKind.Notice, first]])
    // Two more refused leads leave no failure hold: a refusal costs no attempt.
    await endedLead(w, `spy4x/seed#2`, `exit-code`, refusal)
    await endedLead(w, `spy4x/seed#3`, `exit-code`, refusal)
    expect(holdPushes(w)).toEqual([])
    expect(await sql`SELECT failures_wait_ms AS "waitMs" FROM engine_account_holds`).toEqual([
      { waitMs: null },
    ])
    // Each asks the pusher; `sendPush` holds the notice back after the first of an engine day.
    expect(notices().length).toBe(3)
  })
})

/** An error result in the limit's words alone: a refusal that names no reset. */
const LIMIT_WORDS = JSON.stringify({
  type: `result`,
  subtype: `success`,
  is_error: true,
  result: `You've hit your session limit · resets 3am (Europe/Berlin)`,
})

Deno.test(`a refusal that names no reset holds its account until the session reset when the weekly window has room`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const session = new Date(T0.getTime() + 3 * 3_600_000)
    const weekly = new Date(T0.getTime() + 2 * 86_400_000)
    await sql`INSERT INTO engine_usage
        (account, session, weekly, read_at, session_resets_at, weekly_resets_at)
      VALUES ('personal', 97, 60, ${T0}, ${session}, ${weekly})`
    const id = await endedLead(w, `spy4x/seed#1`, `exit-code`, LIMIT_WORDS)
    expect(await holds(sql)).toEqual([{ account: `personal`, until: session, runId: id }])
  })
})

Deno.test(`a refusal that names no reset holds its account an hour when no usage was read`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await endedLead(w, `spy4x/seed#1`, `exit-code`, LIMIT_WORDS)
    const until = new Date(w.clock.at + 3_600_000)
    expect(await holds(sql)).toEqual([{ account: `personal`, until, runId: id }])
  })
})

Deno.test(`a later refusal with a nearer reset leaves a longer hold as it is`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const rejected = (hours: number) =>
      JSON.stringify({
        type: `rate_limit_event`,
        rate_limit_info: {
          status: `rejected`,
          resetsAt: Math.floor(T0.getTime() / 1000) + hours * 3600,
        },
      })
    await endedLead(w, `spy4x/seed#1`, `exit-code`, rejected(5))
    const later = await endedLead(w, `spy4x/seed#2`, `exit-code`, rejected(1))
    expect(await holds(sql)).toEqual([{
      account: `personal`,
      until: new Date(T0.getTime() + 5 * 3_600_000),
      runId: later,
    }])
  })
})

/** A refusal that names a reset `hours` after T0. */
const rejectedIn = (hours: number) =>
  JSON.stringify({
    type: `rate_limit_event`,
    rate_limit_info: {
      status: `rejected`,
      resetsAt: Math.floor(T0.getTime() / 1000) + hours * 3600,
    },
  })

Deno.test(`a refusal that ends before a failure hold keeps that hold as it is`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const until = new Date(T0.getTime() + 5 * 3_600_000)
    await sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms)
      VALUES ('personal', ${until}, ${uuidV7()}, ${3_600_000})`
    await endedLead(w, `spy4x/seed#1`, `exit-code`, rejectedIn(1))
    expect(await sql`SELECT until, failures_wait_ms AS "waitMs" FROM engine_account_holds`)
      .toEqual([{ until, waitMs: 3_600_000 }])
  })
})

Deno.test(`a refusal that ends after a failure hold turns it into a limit hold`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms)
      VALUES ('personal', ${new Date(T0.getTime() + 1_800_000)}, ${uuidV7()}, ${3_600_000})`
    await endedLead(w, `spy4x/seed#1`, `exit-code`, rejectedIn(2))
    expect(await sql`SELECT until, failures_wait_ms AS "waitMs" FROM engine_account_holds`)
      .toEqual([{ until: new Date(T0.getTime() + 2 * 3_600_000), waitMs: null }])
  })
})

/** One way a lead ends: `endedLead`'s systemd result and event line, and the status it stores. */
type LeadEnd = [name: string, service: string, line: string | undefined, status: RunStatus]

/** A result event of `subtype` that holds no answer, plus `fields`. */
const unanswered = (subtype: string, fields: Record<string, unknown> = {}) =>
  resultLine({ subtype, structured_output: undefined, ...fields })

/** Ends that are no fault of the account: its agent worked. */
const NO_FAULTS: LeadEnd[] = [
  [`timeout`, `timeout`, undefined, RunStatus.Timeout],
  [`budget`, `success`, unanswered(`error_max_budget_usd`), RunStatus.Budget],
  [`turns`, `success`, unanswered(`error_max_turns`), RunStatus.Turns],
  [
    `an answer that says failed`,
    `success`,
    resultLine({ structured_output: { ...ANSWER, status: `failed` } }),
    RunStatus.Failed,
  ],
]

/** Ends by a fault of the account or its agent: `failed` with no valid answer. */
const FAULTS: LeadEnd[] = [
  [`no result`, `exit-code`, undefined, RunStatus.Failed],
  [`an error result`, `exit-code`, unanswered(`error_during_execution`), RunStatus.Failed],
  [
    `a success with no answer`,
    `exit-code`,
    unanswered(`success`, {
      is_error: true,
      result: `API Error: Unable to connect to API: SSL certificate has expired`,
    }),
    RunStatus.Failed,
  ],
  [
    `an invalid answer`,
    `success`,
    resultLine({ structured_output: { status: `failed` } }),
    RunStatus.Failed,
  ],
]

/** Ends a lead on issue `n` the way `end` says, and checks the status it stored. */
async function leadEnds(w: World, n: number, [, service, line, status]: LeadEnd) {
  const id = await endedLead(w, `spy4x/seed#${n}`, service, line)
  expect((await getRun(w.deps.sql, id))!.status).toBe(status)
}

Deno.test(`two leads in a row that end by timeout, budget, turns or a failed answer hold nothing`, async () => {
  for (const end of NO_FAULTS) {
    await withSchema(async (sql) => {
      const w = world(sql)
      await leadEnds(w, 1, end)
      await leadEnds(w, 2, end)
      expect([end[0], await accountHolds(sql)]).toEqual([end[0], []])
    })
  }
})

Deno.test(`a timeout, budget, turns or failed answer between two faults breaks the streak`, async () => {
  for (const end of NO_FAULTS) {
    await withSchema(async (sql) => {
      const w = world(sql)
      await leadEnds(w, 1, FAULTS[0])
      await leadEnds(w, 2, end)
      await leadEnds(w, 3, FAULTS[0])
      expect([end[0], await accountHolds(sql)]).toEqual([end[0], []])
    })
  }
})

Deno.test(`a timeout, budget, turns or failed answer clears a failure hold that ran out`, async () => {
  for (const end of NO_FAULTS) {
    await withSchema(async (sql) => {
      const w = world(sql)
      await heldBefore(w, 120)
      await leadEnds(w, 1, end)
      expect([end[0], await accountHolds(sql)]).toEqual([end[0], []])
      await leadEnds(w, 2, FAULTS[0])
      await leadEnds(w, 3, FAULTS[0])
      expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 15, failures: 15 }])
    })
  }
})

Deno.test(`two leads in a row that fail with no valid answer hold their account`, async () => {
  for (const end of FAULTS) {
    await withSchema(async (sql) => {
      const w = world(sql)
      await leadEnds(w, 1, end)
      await leadEnds(w, 2, end)
      expect([end[0], await accountHolds(sql)])
        .toEqual([end[0], [{ account: `personal`, minutes: 15, failures: 15 }]])
    })
  }
})

Deno.test(`two failed runs that are not leads hold nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await endedLead(w, null, `exit-code`, undefined, RunMode.Write)
    await endedLead(w, null, `exit-code`, undefined, RunMode.Write)
    expect(await accountHolds(sql)).toEqual([])
    expect(holdPushes(w)).toEqual([])
  })
})

Deno.test(`the owner's pause neither stops a failure hold nor is touched by one`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const until = new Date(Date.now() + 86_400_000)
    await setPause(sql, `owner away`, null, { userId: null, requestId: null }, until)
    await endedLead(w, `spy4x/seed#1`)
    await endedLead(w, `spy4x/seed#2`)
    expect(await sql`SELECT reason, until FROM engine_pause`).toEqual([
      { reason: `owner away`, until },
    ])
    expect((await pauseAudits(sql)).length).toBe(1)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 15, failures: 15 }])
  })
})

Deno.test(`a second finish of the run that held its account sends no second push`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await heldBefore(w, 30)
    await endedLead(w, `spy4x/seed#1`)
    const last = await endedLead(w, `spy4x/seed#2`)
    const before = await sql`SELECT * FROM engine_account_holds`
    await finished(w, last)
    expect(holdPushes(w).length).toBe(1)
    expect(await sql`SELECT * FROM engine_account_holds`).toEqual(before)
  })
})

Deno.test(`checks of one failed lead that race write its account's hold once and push once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await endedLead(w, `spy4x/seed#1`)
    const last = await endedLead(w, `spy4x/seed#2`)
    // The 15-minute hold those two wrote ran out as a 30-minute one, so the next one pushes.
    await sql`DELETE FROM engine_account_holds`
    await heldBefore(w, 30)
    const run = (await getRun(sql, last))!
    const checks = Array.from(
      { length: 8 },
      () => holdOnTwoFailures(sql, w.deps.push, run, w.deps.now()),
    )
    await Promise.all(checks)
    expect(holdPushes(w).map(([, runId]) => runId)).toEqual([last])
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 60, failures: 60 }])
  })
})

Deno.test(`a failure hold that throws in finish leaves the run closed and records what failed`, async () => {
  await withFreshSchema(async (sql) => {
    const w = world(sql)
    await endedLead(w, `spy4x/seed#1`)
    const id = await started(w, { ...LEAD, id: uuidV7(), issue: `spy4x/seed#2` })
    await sql`DROP TABLE engine_account_holds`
    w.env.set(`SERVICE_RESULT`, `exit-code`)
    const { body } = await finish(w.deps, id)
    expect(body).toMatchObject({ success: true, output: { id, status: `failed` } })
    const error = (body as { output: { pauseError: string } }).output.pauseError
    expect(error).toMatch(/^the failure hold was not checked: /)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Failed)
    const events = await runEvents(sql, id)
    expect(events.filter((e) => e.kind === RunEventKind.Error).map((e) => e.detail)).toEqual([
      error,
    ])
    expect(holdPushes(w)).toEqual([])
  })
})

Deno.test(`a lead whose unit died after a failed lead holds its account`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await heldBefore(w, 30)
    await endedLead(w, `spy4x/seed#1`)
    const dead = await started(w, { ...LEAD, id: uuidV7(), issue: `spy4x/seed#2` })
    w.runner.states.set(dead, { alive: false, result: `signal` })
    w.clock.at += 61_000
    await activeRuns(w.deps)
    expect((await getRun(sql, dead))!.status).toBe(RunStatus.Failed)
    expect(await accountHolds(sql)).toEqual([{ account: `personal`, minutes: 60, failures: 60 }])
    expect(holdPushes(w).length).toBe(1)
  })
})

Deno.test(`a failure hold that throws for a dead lead is recorded on it and the run stays closed`, async () => {
  await withFreshSchema(async (sql) => {
    const w = world(sql)
    await endedLead(w, `spy4x/seed#1`)
    const dead = await started(w, { ...LEAD, id: uuidV7(), issue: `spy4x/seed#2` })
    await sql`DROP TABLE engine_account_holds`
    w.runner.states.set(dead, { alive: false, result: `signal` })
    w.clock.at += 61_000
    expect(await activeRuns(w.deps)).toEqual([])
    expect((await getRun(sql, dead))!.status).toBe(RunStatus.Failed)
    const errors = (await runEvents(sql, dead)).filter((e) => e.kind === RunEventKind.Error)
    expect(errors.map((e) => e.detail)).toEqual([
      expect.stringMatching(/^the failure hold was not checked: /),
    ])
  })
})

/** Records the owner's message to run `id` as the API does, without its audit row; answers its id. */
async function messageRequest(sql: postgres.Sql, id: string, text: string, at: Date) {
  const messageId = uuidV7()
  await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
    VALUES (${messageId}, ${id}, ${at}, ${RunEventKind.MessageRequest}, ${text})`
  return messageId
}

/** The request ids run `id`'s `MessageDelivered` events name, oldest first. */
const delivered = async (sql: postgres.Sql, id: string) =>
  (await runEvents(sql, id))
    .filter((event) => event.kind === RunEventKind.MessageDelivered)
    .map((event) => event.detail)

/** The files in run `id`'s messages folder of `files`, by name: each path with its text. */
const messageFiles = (files: FakeFiles, id: string) => {
  const dir = `${runFiles(RUNS_DIR, id).messages}/`
  return [...files.files.keys()].filter((path) => path.startsWith(dir)).sort()
    .map((path) => [path, files.text(path)])
}

/** What the hook does once it has shown a message: renames its file to `.read`. */
function shown(files: FakeFiles, id: string, messageId: string) {
  const file = messageFile(runFiles(RUNS_DIR, id).messages, messageId)
  files.files.set(file.replace(/msg$/, `read`), files.files.get(file)!)
  files.files.delete(file)
}

Deno.test(`run messages: one message is written framed to its own file, and not recorded until read`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const at = new Date(w.clock.at)
    const text = `Skip the docs part.\nIt's "$(fine)" and \`ok\`.`
    const messageId = await messageRequest(sql, id, text, at)
    await deliverMessages(w.deps, id)
    const dir = runFiles(RUNS_DIR, id).messages
    const path = messageFile(dir, messageId)
    expect(path).toBe(`${dir}/${messageId}.msg`)
    expect(messageFiles(w.files, id)).toEqual([[path, messageText(at, text)]])
    expect(w.files.text(path)).toContain(
      `A message from the owner, sent ${at.toISOString()}:\n${text}`,
    )
    expect(w.files.modes.get(dir)).toBe(0o700)
    expect(w.files.modes.get(path)).toBe(0o600)
    expect(await delivered(sql, id)).toEqual([])
  })
})

Deno.test(`run messages: two go out one file each in id order, then a third later, each recorded once read`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const at = new Date(w.clock.at)
    const first = await messageRequest(sql, id, `first`, at)
    const second = await messageRequest(sql, id, `second`, at)
    await deliverMessages(w.deps, id)
    const dir = runFiles(RUNS_DIR, id).messages
    expect(messageFiles(w.files, id)).toEqual([
      [messageFile(dir, first), messageText(at, `first`)],
      [messageFile(dir, second), messageText(at, `second`)],
    ])
    shown(w.files, id, first)
    shown(w.files, id, second)
    const later = new Date(at.getTime() + 60_000)
    const third = await messageRequest(sql, id, `third`, later)
    await deliverMessages(w.deps, id)
    expect(messageFiles(w.files, id)).toEqual([
      [messageFile(dir, first).replace(/msg$/, `read`), messageText(at, `first`)],
      [messageFile(dir, second).replace(/msg$/, `read`), messageText(at, `second`)],
      [messageFile(dir, third), messageText(later, `third`)],
    ])
    expect(await delivered(sql, id)).toEqual([first, second])
    shown(w.files, id, third)
    await deliverMessages(w.deps, id)
    expect(await delivered(sql, id)).toEqual([first, second, third])
  })
})

Deno.test(`run messages: a waiting file is never written again, and a read one is recorded once, across a restart`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const messageId = await messageRequest(sql, id, `once`, new Date(w.clock.at))
    await deliverMessages(w.deps, id)
    // A new supervisor finds the same files: it neither rewrites nor records the waiting one.
    const restarted = world(sql)
    restarted.deps.files = w.files
    let writes = 0
    const write = w.files.writePrivateAtomic
    w.files.writePrivateAtomic = (path, text) => (writes++, write(path, text))
    await deliverMessages(restarted.deps, id)
    expect([writes, await delivered(sql, id)]).toEqual([0, []])
    shown(w.files, id, messageId)
    await deliverMessages(restarted.deps, id)
    await deliverMessages(w.deps, id)
    expect([writes, await delivered(sql, id)]).toEqual([0, [messageId]])
  })
})

Deno.test(`run messages: a file the hook renames during the look is not written again`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const messageId = await messageRequest(sql, id, `once`, new Date(w.clock.at))
    await deliverMessages(w.deps, id)
    const size = w.files.size
    let looks = 0
    w.files.size = async (path) => {
      const found = await size(path)
      if (++looks === 1) shown(w.files, id, messageId)
      return found
    }
    await deliverMessages(w.deps, id)
    await deliverMessages(w.deps, id)
    expect(messageFiles(w.files, id).map(([path]) => path))
      .toEqual([messageFile(runFiles(RUNS_DIR, id).messages, messageId).replace(/msg$/, `read`)])
    expect(await delivered(sql, id)).toEqual([messageId])
  })
})

Deno.test(`run messages: after a Stop event a read message is recorded and an unread one is not written`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const read = await messageRequest(sql, id, `in time`, new Date(w.clock.at))
    await deliverMessages(w.deps, id)
    shown(w.files, id, read)
    await messageRequest(sql, id, `too late`, new Date(w.clock.at))
    await addEvent(sql, id, RunEventKind.Stop, `stop now`, w.deps.now())
    await deliverMessages(w.deps, id)
    expect(messageFiles(w.files, id).map(([path]) => path))
      .toEqual([messageFile(runFiles(RUNS_DIR, id).messages, read).replace(/msg$/, `read`)])
    expect(await delivered(sql, id)).toEqual([read])
  })
})

Deno.test(`run messages: the supervisor delivers a message while claude runs`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const messageId = await messageRequest(sql, id, `steer`, new Date(w.clock.at))
    const path = messageFile(runFiles(RUNS_DIR, id).messages, messageId)
    // Every loop turns every few milliseconds; the fake claude ends once the message file exists.
    w.deps.sleep = (_ms, signal) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, 5)
        signal?.addEventListener(`abort`, () => {
          clearTimeout(timer)
          resolve()
        })
      })
    w.deps.exec = async () => {
      const until = Date.now() + 10_000
      while (w.files.text(path) === undefined && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      return { success: true, code: 0, stdout: ``, stderr: `` } as RunCommandResult
    }
    await supervise(w.deps, id)
    expect(w.files.text(path)).toContain(`steer`)
    expect(await delivered(sql, id)).toEqual([])
    shown(w.files, id, messageId)
    await finish(w.deps, id)
    expect(await delivered(sql, id)).toEqual([messageId])
  })
})

Deno.test(`run pushes: a push asked just before claude exits is still sent, about the run`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const push = { kind: PushKind.Good, title: `Deploy done`, body: `seed is on v2` }
    expect(await askPush(sql, id, push, new Date(w.clock.at))).toBe(true)
    // The fake claude exits at once, so no supervisor loop turns before it ends.
    await supervise(w.deps, id)
    expect(w.pushed).toEqual([[push, id]])
  })
})

Deno.test(`run end: a message read just before the end is recorded, an unread one is neither recorded nor written`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const read = await messageRequest(sql, id, `read`, new Date(w.clock.at))
    await deliverMessages(w.deps, id)
    shown(w.files, id, read)
    await messageRequest(sql, id, `never written`, new Date(w.clock.at))
    await finish(w.deps, id)
    expect(await delivered(sql, id)).toEqual([read])
    expect(messageFiles(w.files, id).map(([path]) => path))
      .toEqual([messageFile(runFiles(RUNS_DIR, id).messages, read).replace(/msg$/, `read`)])
  })
})

Deno.test(`run end: messages that cannot be looked up are logged and the run still closes`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    await messageRequest(sql, id, `steer`, new Date(w.clock.at))
    const size = w.files.size
    w.files.size = (path) =>
      path.endsWith(`.msg`) ? Promise.reject(new Error(`disk gone`)) : size(path)
    await finish(w.deps, id)
    expect((await getRun(sql, id))!.status).not.toBe(RunStatus.Running)
    expect(w.logged).toContain(`finish: the read messages of ${id} were not recorded: disk gone`)
  })
})

for (const [name, why] of [[`a stop`, `stop now`], [`the deadline`, `deadline: 90 minutes`]]) {
  Deno.test(`run end: a push asked just before ${name} is sent once, however often finish runs`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      const id = await started(w)
      const push = { kind: PushKind.Urgent, title: `Cut off`, body: `say this` }
      expect(await askPush(sql, id, push, new Date(w.clock.at))).toBe(true)
      await addEvent(sql, id, RunEventKind.Stop, why, w.deps.now())
      await finish(w.deps, id)
      await finish(w.deps, id)
      expect(w.pushed.filter(([sent]) => sent.title === push.title)).toEqual([[push, id]])
    })
  })
}

Deno.test(`run end: a push the supervisor already sent is not sent again`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const push = { kind: PushKind.Good, title: `Sent already`, body: `once` }
    await askPush(sql, id, push, new Date(w.clock.at))
    await sendRunPushes(w.deps, id)
    await finish(w.deps, id)
    expect(w.pushed.filter(([sent]) => sent.title === push.title)).toEqual([[push, id]])
  })
})

Deno.test(`run end: a push that throws leaves the run closed with an Error event`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const push = { kind: PushKind.Good, title: `Boom`, body: `throws` }
    await askPush(sql, id, push, new Date(w.clock.at))
    const send = w.deps.push
    w.deps.push = (sent, runId) =>
      sent.title === push.title ? Promise.reject(new Error(`no network`)) : send(sent, runId)
    const outcome = await finish(w.deps, id)
    expect(outcome.body.success).toBe(true)
    expect((await getRun(sql, id))!.status).not.toBe(RunStatus.Running)
    const errors = (await runEvents(sql, id)).filter((e) => e.kind === RunEventKind.Error)
    expect(errors.map((e) => e.detail)).toContain(`the run's pushes were not sent: no network`)
  })
})

/** The Codex account the Codex tests' project runs on, and its fake `CODEX_HOME`. */
const CODEX_ACCOUNT = `work`
const CODEX_HOME = `/home/owner/.config/codex-work`
const CODEX_INPUT: StartInput = {
  ...INPUT,
  mode: RunMode.Write,
  cwd: `/home/u/sync/code/codex-app`,
}

/** A world whose `codex-app` project runs on a Codex account signed in on the fake host. */
async function codexWorld(sql: postgres.Sql): Promise<World> {
  const w = world(sql)
  await onAccount(sql, `codex-app`, CODEX_ACCOUNT)
  // The host offers no other account of the group until a test offers one.
  await sql`DELETE FROM engine_accounts`
  await sql`
    INSERT INTO engine_accounts (account, provider) VALUES (${CODEX_ACCOUNT}, ${Provider.Codex})`
  w.tokens.set(CODEX_ACCOUNT, CODEX_HOME)
  return w
}

/** Codex's stream of a turn that costs `input` uncached tokens on gpt-6.3-astra, then `last`. */
const codexLines = (input: number, last: string) =>
  [
    JSON.stringify({ type: `thread.started`, thread_id: `0199a213-81c0-7800-8aa1-bbab2a035a53` }),
    JSON.stringify({
      type: `item.completed`,
      item: { id: `item_1`, type: `command_execution`, command: `echo fake-secret` },
    }),
    last,
    JSON.stringify({ type: `turn.completed`, usage: { input_tokens: input, output_tokens: 0 } }),
  ].join(`\n`) + `\n`

const answerLine = JSON.stringify({
  type: `item.completed`,
  item: { id: `item_2`, type: `agent_message`, text: JSON.stringify(ANSWER) },
})

Deno.test(`a write run on a Codex account runs codex exec signed in by its CODEX_HOME and ends on its answer`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    w.env.set(`OPENAI_API_KEY`, `fake-openai-key`)
    w.env.set(`SOME_NEW_SECRET`, `fake-new-secret`)
    // 100,000 uncached input tokens at $8 per million: $0.80.
    w.claude.run = (events) => {
      w.files.append(events, codexLines(100_000, answerLine))
      return 0
    }
    const id = await started(w, { ...CODEX_INPUT, model: `opus` })
    expect((await getRun(sql, id))!.provider).toBe(Provider.Codex)
    expect((await supervise(w.deps, id)).code).toBe(0)
    const argv = w.execs[0]
    expect(argv.slice(7, 12)).toEqual([`codex`, `exec`, `--json`, `-m`, `gpt-6.3-astra`])
    const [schema] = codexRunFiles(runFiles(RUNS_DIR, id).dir)
    expect(w.files.text(schema.path)).toBe(schema.text)
    expect(w.childEnvs[0].CODEX_HOME).toBe(CODEX_HOME)
    // Only the kept set reaches codex: no host variable, whatever its name.
    expect(Object.keys(w.childEnvs[0]).sort()).toEqual([
      `AGENT_RUN_ID`,
      `AGENT_RUN_NOTES`,
      `CODEX_HOME`,
      `DENO_JOBS`,
      `ENGINE_RUN_ID`,
      `HOME`,
      `LANG`,
      `LC_ALL`,
      `PATH`,
    ])
    expect(JSON.stringify(w.childEnvs[0])).not.toContain(`fake-`)
    w.env.set(`SERVICE_RESULT`, `success`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `done` },
    })
    const run = (await getRun(sql, id))!
    expect(run.costMicros).toBe(800_000)
    expect(run.result).toEqual({ ...ANSWER, subtype: `success` })
    const tools = (await runEvents(sql, id)).filter((event) => event.kind === RunEventKind.Tool)
    expect(tools.map((event) => event.detail)).toEqual([`Shell`])
  })
})

/**
 * A rollout of a subagent the run's thread spawned, with one call of `input` uncached tokens: Codex
 * writes it under the account's `sessions` day folder, and the run's stream never counts it.
 */
const codexChildRollout = (input: number) => {
  const usage = { input_tokens: input, cached_input_tokens: 0, output_tokens: 0 }
  return [
    JSON.stringify({
      type: `session_meta`,
      payload: {
        id: `0199a214-0000-7000-8000-00000000c001`,
        source: {
          subagent: {
            thread_spawn: { parent_thread_id: `0199a213-81c0-7800-8aa1-bbab2a035a53`, depth: 1 },
          },
        },
      },
    }),
    JSON.stringify({
      type: `event_msg`,
      payload: { type: `token_count`, info: { total_token_usage: usage, last_token_usage: usage } },
    }),
  ].join(`\n`) + `\n`
}

Deno.test(`a Codex run's cost adds the calls of the subagents it spawned to its own`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    w.claude.run = (events) => {
      w.files.append(events, codexLines(100_000, answerLine))
      return 0
    }
    const id = await started(w, { ...CODEX_INPUT, model: `opus` })
    await supervise(w.deps, id)
    // 50,000 uncached input tokens of the child at $8 per million: $0.40.
    w.deps.accountFiles = accountHost({
      [`${CODEX_HOME}/sessions/2026/11/12/rollout-2026-11-12T10-00-00-child.jsonl`]:
        codexChildRollout(50_000),
    }).port
    w.env.set(`SERVICE_RESULT`, `success`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `done` },
    })
    expect((await getRun(sql, id))!.costMicros).toBe(800_000 + 400_000)
  })
})

Deno.test(`a Codex run whose subagents' files cannot be read records its own estimate and logs why`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    w.claude.run = (events) => {
      w.files.append(events, codexLines(100_000, answerLine))
      return 0
    }
    const id = await started(w, { ...CODEX_INPUT, model: `opus` })
    await supervise(w.deps, id)
    w.deps.accountFiles = {
      ...accountHost({}).port,
      list: () => Promise.reject(new Error(`the host's files are away`)),
    }
    w.env.set(`SERVICE_RESULT`, `success`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `done` },
    })
    expect((await getRun(sql, id))!.costMicros).toBe(800_000)
    expect(w.logged).toContain(
      `finish: the subagents' cost of ${id} was not read: the host's files are away`,
    )
  })
})

Deno.test(`a read run of a Codex project runs Claude Code on personal`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
    const id = await started(w, { ...CODEX_INPUT, mode: RunMode.Read })
    const run = (await getRun(sql, id))!
    expect([run.account, run.provider]).toEqual([`personal`, Provider.Claude])
    await supervise(w.deps, id)
    expect(w.execs[0].slice(7, 10)).toEqual([`claude-as`, `personal`, `-p`])
    expect(w.childEnvs[0].CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })
})

Deno.test(`a Codex run asked to resume another run's session is refused and leaves no row`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const outcome = await start(w.deps, { ...CODEX_INPUT, resume: uuidV7() })
    expect(outcome.body).toEqual({ success: false, error: NO_RESUME })
    expect(await sql`SELECT 1 FROM runs`).toHaveLength(0)
  })
})

Deno.test(`the supervisor stops a Codex run whose estimate passes its budget, and it ends budget`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, { ...CODEX_INPUT, model: `opus`, budgetMicros: 100_000 })
    const run = (await getRun(sql, id))!
    // The thread's 10,000 tokens so far: $0.08, under the $0.10 budget; then 15,000: $0.12.
    w.files.append(runFiles(RUNS_DIR, id).events, codexLines(10_000, ``))
    await watchOnce(w.deps, run)
    expect(w.runner.stopped).toEqual([])
    w.files.append(runFiles(RUNS_DIR, id).events, codexLines(15_000, ``))
    await watchOnce(w.deps, run)
    await watchOnce(w.deps, run)
    expect(w.runner.stopped.map((stop) => stop.id)).toEqual([id])
    w.env.set(`SERVICE_RESULT`, `success`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `budget` },
    })
    expect((await getRun(sql, id))!.costMicros).toBe(120_000)
  })
})

Deno.test(`a Codex run with a NUL in its text is still alerted on its cost and stopped at its budget`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, { ...CODEX_INPUT, model: `opus`, budgetMicros: 100_000 })
    const message = { type: `item.completed`, item: { type: `agent_message`, text: `On\0 it` } }
    // 20,000,000 tokens: over the $100 alert and the $0.10 budget.
    w.files.append(
      runFiles(RUNS_DIR, id).events,
      codexLines(20_000_000, JSON.stringify(message)),
    )
    await watchOnce(w.deps, (await getRun(sql, id))!)
    expect(w.runner.stopped.map((stop) => stop.id)).toEqual([id])
    expect(w.pushed.map(([push]) => push.title)).toContain(`sample: over $100`)
    expect((await getRun(sql, id))!.activity).toBe(`On\uFFFD it`)
  })
})

Deno.test(`a budget stop that systemd refused is logged`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, { ...CODEX_INPUT, model: `opus`, budgetMicros: 100_000 })
    w.runner.stopResult = { success: false, error: STOP_ERROR }
    // 15,000 tokens: $0.12, over the $0.10 budget.
    w.files.append(runFiles(RUNS_DIR, id).events, codexLines(15_000, ``))
    await watchOnce(w.deps, (await getRun(sql, id))!)
    expect(w.logged.map((line) => JSON.parse(line))).toEqual([stopFailed(id, `ingest`)])
  })
})

/** A sign-in read that throws, as a host whose sign-in files cannot be read. */
const unreadable = () => Promise.reject(new Error(`the host's files are away`))

Deno.test(`the limits Codex keeps in its session file enter the quota history as host files`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, CODEX_INPUT)
    const run = (await getRun(sql, id))!
    w.files.append(runFiles(RUNS_DIR, id).events, codexLines(10, answerLine))
    const observedAt = new Date(`2026-11-12T10:00:00.000Z`)
    const session = `${CODEX_HOME}/sessions/2026/11/12/` +
      `rollout-2026-11-12T10-00-00-0199a213-81c0-7800-8aa1-bbab2a035a53.jsonl`
    w.deps.accountFiles = accountHost({
      [`${CODEX_HOME}/auth.json`]: `{}`,
      [session]: `${
        JSON.stringify({
          timestamp: observedAt.toISOString(),
          type: `event_msg`,
          payload: {
            type: `token_count`,
            rate_limits: { primary: { used_percent: 36, window_minutes: 10080 } },
          },
        })
      }\n`,
    }).port
    await watchOnce(w.deps, run)
    expect([
      ...await sql`SELECT subscription, percent, source, first_at, last_at FROM engine_quota_history`,
    ]).toEqual([{
      subscription: CODEX_ACCOUNT,
      percent: 36,
      source: QuotaSource.HostFiles,
      first_at: observedAt,
      last_at: observedAt,
    }])
    // Repeating the same file does not advance read_at or last_at.
    await watchOnce(w.deps, run)
    expect([
      ...await sql`SELECT read_at, weekly_read_at FROM engine_usage WHERE account = ${CODEX_ACCOUNT}`,
    ]).toEqual([{ read_at: observedAt, weekly_read_at: observedAt }])
    expect([
      ...await sql`SELECT last_at FROM engine_quota_history WHERE subscription = ${CODEX_ACCOUNT}`,
    ]).toEqual([{ last_at: observedAt }])
  })
})

Deno.test(`an undated Codex session file is skipped without writing usage or history`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, CODEX_INPUT)
    const run = (await getRun(sql, id))!
    w.files.append(runFiles(RUNS_DIR, id).events, codexLines(10, answerLine))
    const session = `${CODEX_HOME}/sessions/2026/11/12/` +
      `rollout-2026-11-12T10-00-00-0199a213-81c0-7800-8aa1-bbab2a035a53.jsonl`
    w.deps.accountFiles = accountHost({
      [`${CODEX_HOME}/auth.json`]: `{}`,
      [session]: `${
        JSON.stringify({
          type: `event_msg`,
          payload: {
            type: `token_count`,
            rate_limits: { primary: { used_percent: 36, window_minutes: 10080 } },
          },
        })
      }\n`,
    }).port
    await watchOnce(w.deps, run)
    expect([...await sql`SELECT account FROM engine_usage`]).toEqual([])
    expect([...await sql`SELECT subscription FROM engine_quota_history`]).toEqual([])
  })
})

Deno.test(`a future Codex session file is skipped without freezing usage or refills`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, CODEX_INPUT)
    const run = (await getRun(sql, id))!
    w.files.append(runFiles(RUNS_DIR, id).events, codexLines(10, answerLine))
    const session = `${CODEX_HOME}/sessions/2026/11/12/` +
      `rollout-2026-11-12T10-00-00-0199a213-81c0-7800-8aa1-bbab2a035a53.jsonl`
    w.deps.accountFiles = accountHost({
      [`${CODEX_HOME}/auth.json`]: `{}`,
      [session]: `${
        JSON.stringify({
          timestamp: `2099-01-01T00:00:00.000Z`,
          type: `event_msg`,
          payload: {
            type: `token_count`,
            rate_limits: { primary: { used_percent: 36, window_minutes: 10080 } },
          },
        })
      }\n`,
    }).port
    await watchOnce(w.deps, run)
    expect([...await sql`SELECT account FROM engine_usage`]).toEqual([])
    expect([...await sql`SELECT subscription FROM engine_quota_history`]).toEqual([])
    const base = w.deps.now().getTime()
    const reset = new Date(base + 7 * 86_400_000)
    const pingAt = new Date(base + 60_000)
    const refillStartedAt = new Date(base + 120_000)
    const refillAt = new Date(base + 180_000)
    expect(
      await saveUsage(
        sql,
        CODEX_ACCOUNT,
        { session: null, weekly: { percent: 40, resetsAt: reset } },
        pingAt,
        QuotaSource.Ping,
      ),
    ).toBe(true)
    expect(
      await saveUsage(
        sql,
        CODEX_ACCOUNT,
        { session: null, weekly: { percent: 0, resetsAt: reset } },
        refillAt,
        QuotaSource.Ping,
        refillStartedAt,
      ),
    ).toBe(true)
    expect([
      ...await sql`SELECT weekly, read_at FROM engine_usage WHERE account = ${CODEX_ACCOUNT}`,
    ]).toEqual([{ weekly: 0, read_at: refillAt }])
  })
})

Deno.test(`a future RunStream timestamp is treated as undated and does not freeze usage or refills`, async () => {
  await withSchema(async (sql) => {
    const w = await world(sql)
    const id = await started(w, INPUT)
    const events = runFiles(RUNS_DIR, id).events
    const ingestedAt = new Date(`2026-12-01T10:10:00.000Z`)
    const reset = new Date(`2026-12-08T00:00:00.000Z`)
    const limitLine = JSON.stringify({
      type: `rate_limit_event`,
      timestamp: `2099-01-01T00:00:00.000Z`,
      rate_limit_info: {
        unifiedWindows: {
          seven_day: { utilization: 0.42, resetsAt: reset.getTime() / 1000 },
        },
      },
    })
    w.files.append(events, `${limitLine}\n`)
    const consumed = await ingest(sql, w.files, id, events, () => ingestedAt, true)
    expect(consumed).toBeGreaterThan(0)
    expect([
      ...await sql`SELECT weekly, read_at, weekly_read_at FROM engine_usage WHERE account = 'personal'`,
    ]).toEqual([{ weekly: 42, read_at: ingestedAt, weekly_read_at: ingestedAt }])
    expect([
      ...await sql`SELECT last_at FROM engine_quota_history WHERE subscription = 'personal'`,
    ]).toEqual([{ last_at: ingestedAt }])
    const pingAt = new Date(`2026-12-01T10:11:00.000Z`)
    const refillStartedAt = new Date(`2026-12-01T10:12:00.000Z`)
    const refillAt = new Date(`2026-12-01T10:13:00.000Z`)
    expect(
      await saveUsage(
        sql,
        `personal`,
        { session: null, weekly: { percent: 45, resetsAt: reset } },
        pingAt,
        QuotaSource.Ping,
      ),
    ).toBe(true)
    expect(
      await saveUsage(
        sql,
        `personal`,
        { session: null, weekly: { percent: 0, resetsAt: reset } },
        refillAt,
        QuotaSource.Ping,
        refillStartedAt,
      ),
    ).toBe(true)
    expect([
      ...await sql`SELECT weekly, read_at FROM engine_usage WHERE account = 'personal'`,
    ]).toEqual([{ weekly: 0, read_at: refillAt }])
  })
})

Deno.test(`an undated RunStream event after a refill does not regress usage while advancing offset and tools`, async () => {
  await withSchema(async (sql) => {
    const w = await world(sql)
    const id = await started(w, INPUT)
    const events = runFiles(RUNS_DIR, id).events
    const reset = new Date(`2026-12-08T00:00:00.000Z`)
    const initialAt = new Date(`2026-12-01T10:00:00.000Z`)
    const refillStartedAt = new Date(`2026-12-01T10:01:00.000Z`)
    const refillAt = new Date(`2026-12-01T10:02:00.000Z`)
    const ingestedAt = new Date(`2026-12-01T10:03:00.000Z`)
    expect(
      await saveUsage(
        sql,
        `personal`,
        { session: null, weekly: { percent: 31, resetsAt: reset } },
        initialAt,
        QuotaSource.RunStream,
      ),
    ).toBe(true)
    expect(
      await saveUsage(
        sql,
        `personal`,
        { session: null, weekly: { percent: 0, resetsAt: reset } },
        refillAt,
        QuotaSource.Ping,
        refillStartedAt,
      ),
    ).toBe(true)
    const toolLine = JSON.stringify({
      type: `assistant`,
      message: { content: [{ type: `tool_use`, name: `Read`, input: { file_path: `/a.ts` } }] },
    })
    const limitLine = JSON.stringify({
      type: `rate_limit_event`,
      rate_limit_info: {
        unifiedWindows: {
          seven_day: { utilization: 0.31, resetsAt: reset.getTime() / 1000 },
        },
      },
    })
    w.files.append(events, `${toolLine}\n${limitLine}\n`)
    const consumed = await ingest(sql, w.files, id, events, () => ingestedAt, true)
    expect(consumed).toBeGreaterThan(0)
    expect((await ingestState(sql, id))?.offset).toBe(consumed)
    const tools = (await runEvents(sql, id)).filter((event) => event.kind === RunEventKind.Tool)
    expect(tools.map((event) => event.at)).toEqual([ingestedAt])
    expect([
      ...await sql`SELECT weekly, read_at, weekly_read_at FROM engine_usage WHERE account = 'personal'`,
    ]).toEqual([{ weekly: 0, read_at: refillAt, weekly_read_at: refillAt }])
    expect([
      ...await sql`SELECT percent, last_at FROM engine_quota_history WHERE subscription = 'personal' ORDER BY last_at`,
    ]).toEqual([
      { percent: 31, last_at: initialAt },
      { percent: 0, last_at: refillAt },
    ])
  })
})

Deno.test(`saveIngest dates usage from the event while keeping tool events at ingestion time`, async () => {
  await withSchema(async (sql) => {
    const w = await world(sql)
    const id = await started(w, INPUT)
    const events = runFiles(RUNS_DIR, id).events
    const observedAt = new Date(`2026-12-01T10:00:00.000Z`)
    const ingestedAt = new Date(`2026-12-01T10:10:00.000Z`)
    const toolLine = JSON.stringify({
      type: `assistant`,
      message: { content: [{ type: `tool_use`, name: `Read`, input: { file_path: `/a.ts` } }] },
    })
    const limitLine = JSON.stringify({
      type: `rate_limit_event`,
      timestamp: observedAt.toISOString(),
      rate_limit_info: {
        unifiedWindows: {
          seven_day: {
            utilization: 0.42,
            resetsAt: new Date(`2026-12-08T00:00:00Z`).getTime() / 1000,
          },
        },
      },
    })
    w.files.append(events, `${toolLine}\n${limitLine}\n`)
    const consumed = await ingest(sql, w.files, id, events, () => ingestedAt, true)
    expect(consumed).toBeGreaterThan(0)
    const [usage] = await sql`
      SELECT weekly, read_at, weekly_read_at FROM engine_usage WHERE account = 'personal'`
    expect(usage).toEqual({ weekly: 42, read_at: observedAt, weekly_read_at: observedAt })
    const tools = (await runEvents(sql, id)).filter((event) => event.kind === RunEventKind.Tool)
    expect(tools.map((event) => event.at)).toEqual([ingestedAt])
  })
})

Deno.test(`the supervisor still stops a Codex run over its budget when its usage cannot be read`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, { ...CODEX_INPUT, model: `opus`, budgetMicros: 100_000 })
    const run = (await getRun(sql, id))!
    w.deps.signIn = unreadable
    // 15,000 tokens: $0.12, over the $0.10 budget.
    w.files.append(runFiles(RUNS_DIR, id).events, codexLines(15_000, ``))
    await watchOnce(w.deps, run)
    expect(w.runner.stopped.map((stop) => stop.id)).toEqual([id])
    const stopped = (await runEvents(sql, id)).find((event) => event.kind === RunEventKind.Stop)
    expect(stopped?.detail).toBe(`${BUDGET_STOP} (estimate over $0.10)`)
    expect(w.logged).toEqual([`watch: the usage of work was not read: the host's files are away`])
  })
})

Deno.test(`the supervisor still stops a Codex run past its graceful stop when its usage cannot be read`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, CODEX_INPUT)
    await stop(w.deps, id, false)
    const run = (await getRun(sql, id))!
    w.deps.signIn = unreadable
    w.clock.at += GRACEFUL_STOP_SEC * 1000
    await watchOnce(w.deps, run)
    expect(w.runner.stopped).toEqual([{ id, wait: false }])
  })
})

Deno.test(`a Codex run that wrote its answer before the supervisor's budget stop keeps it and its status`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, { ...CODEX_INPUT, model: `opus`, budgetMicros: 100_000 })
    const run = (await getRun(sql, id))!
    // The answer, then the turn's 15,000 tokens: $0.12, over the $0.10 budget.
    w.files.append(runFiles(RUNS_DIR, id).events, codexLines(15_000, answerLine))
    await watchOnce(w.deps, run)
    expect(w.runner.stopped.map((stop) => stop.id)).toEqual([id])
    w.env.set(`SERVICE_RESULT`, `success`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `done` },
    })
    expect((await getRun(sql, id))!.result).toEqual({ ...ANSWER, subtype: `success` })
  })
})

Deno.test(`a project whose account is signed in to Codex only runs Codex`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    w.deps.accountFiles = accountHost({ [`${CODEX_HOME}/auth.json`]: `{}` }).port
    const id = await started(w, CODEX_INPUT)
    const run = (await getRun(sql, id))!
    expect([run.account, run.provider]).toEqual([CODEX_ACCOUNT, Provider.Codex])
  })
})

Deno.test(`an agent that exits with an error ends the supervisor with its name, code and reason`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.claude.run = () => 2
    const id = await started(w)
    expect(await supervise(w.deps, id)).toEqual({
      code: 2,
      body: { success: false, error: `claude exited with 2` },
    })
    const other = await started(w)
    w.deps.exec = () =>
      Promise.resolve(
        {
          success: false,
          code: -1,
          stdout: ``,
          stderr: ``,
          error: `spawn failed`,
        } as RunCommandResult,
      )
    expect(await supervise(w.deps, other)).toEqual({
      code: 1,
      body: { success: false, error: `claude exited with -1: spawn failed` },
    })
  })
})

Deno.test(`a Codex run refused at the plan's limit ends limited and holds its account`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, CODEX_INPUT)
    const refused = JSON.stringify({
      type: `turn.failed`,
      error: { message: `You've hit your usage limit. Upgrade or try again later.` },
    })
    w.files.append(runFiles(RUNS_DIR, id).events, `${refused}\n`)
    await sql`
      INSERT INTO engine_usage (account, session, weekly, session_resets_at, read_at)
      VALUES (${CODEX_ACCOUNT}, 100, 40, ${new Date(T0.getTime() + 3_600_000)}, ${T0})`
    w.env.set(`SERVICE_RESULT`, `exit-code`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `limited` },
    })
    const [hold] =
      await sql`SELECT until FROM engine_account_holds WHERE account = ${CODEX_ACCOUNT}`
    expect(hold.until).toEqual(new Date(T0.getTime() + 3_600_000))
  })
})

/** The Antigravity account the Antigravity tests' project runs on, and its folder. */
const AGY_ACCOUNT = `google`
const AGY_INPUT: StartInput = { ...CODEX_INPUT, cwd: `/home/u/sync/code/agy-app` }

/** A world whose `agy-app` project runs on the Antigravity account signed in on the fake host. */
async function agyWorld(sql: postgres.Sql): Promise<World> {
  const w = world(sql)
  await onAccount(sql, `agy-app`, AGY_ACCOUNT)
  // The host offers no other account of the group until a test offers one.
  await sql`DELETE FROM engine_accounts`
  await sql`
    INSERT INTO engine_accounts (account, provider) VALUES (${AGY_ACCOUNT}, ${Provider.Antigravity})`
  w.tokens.set(AGY_ACCOUNT, `/home/owner/.config/agy-google`)
  return w
}

/**
 * The agents that take no rules flag, each with its world, its write input and how its CLI reads
 * a prompt on standard input.
 */
const RULES_IN_PROMPT = [
  [`a Codex`, codexWorld, CODEX_INPUT, (text: string) => text],
  [`an Antigravity`, agyWorld, AGY_INPUT, agyStdin],
] as const

for (
  const [repo, project] of [
    [REPO, OLD_REPO.split(`/`)[1]],
    [`acme/other`, `other`],
    [`acme/workspace`, `workspace`],
  ]
) {
  Deno.test(`${repo} reads its assigned project policy on resume`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      const id = await started(w, LEAD)
      await sql`UPDATE runs SET issue = ${repo + `#7`} WHERE id = ${id}`
      await sql`INSERT INTO queue_projects (project, manual_only, updated_at)
        VALUES (${project}, true, NOW())`
      w.deps.projectDirections = (slug) => Promise.resolve(`direction for ${slug}`)
      await supervise(w.deps, id)
      const text = stdinOf(w, w.execs[0])
      expect(text).toContain(`direction for ${repo}`)
      expect(text).toContain(`Manual merge only`)
    })
  })
}

for (
  const [name, makeWorld, input, project] of [
    [`Claude`, world, INPUT, `seed`],
    [`Codex`, codexWorld, CODEX_INPUT, `codex-app`],
    [`Antigravity`, agyWorld, AGY_INPUT, `agy-app`],
  ] as const
) {
  Deno.test(`${name} gets private project directions and current merge policy on each launch`, async () => {
    await withSchema(async (sql) => {
      const w = await makeWorld(sql)
      const id = await started(w, { ...input, mode: RunMode.Lead, issue: `acme/${project}#8` })
      let revision = 1
      w.deps.projectDirections = (repo) => Promise.resolve(`private ${repo} ${revision}`)
      await supervise(w.deps, id)
      const first = stdinOf(w, w.execs[0])
      expect(first).toContain(`private acme/${project} 1`)
      expect(first).not.toContain(`Manual merge only`)
      await sql`INSERT INTO queue_projects (project, manual_only, updated_at)
        VALUES (${project}, true, NOW()) ON CONFLICT (project) DO UPDATE SET manual_only = true`
      revision++
      await supervise(w.deps, id)
      const current = stdinOf(w, w.execs[1])
      expect(current).toContain(`Manual merge only`)
      expect(current).toContain(`private acme/${project} 2`)
      expect(current).not.toContain(`private acme/${project} 1`)
      expect(w.files.text(runFiles(RUNS_DIR, id).prompt)).toBe(given(input.brief))
      expect(JSON.stringify(await runEvents(sql, id))).not.toContain(`private acme/`)
    })
  })
}

for (const [name, makeWorld, input, onStdin] of RULES_IN_PROMPT) {
  Deno.test(`${name} lead reads the harness rules, then its brief, and gets no harness flags`, async () => {
    await withSchema(async (sql) => {
      const w = await makeWorld(sql)
      w.deps.harness = () => Promise.resolve(HARNESS)
      const id = await started(w, { ...input, mode: RunMode.Lead })
      await supervise(w.deps, id)
      const argv = w.execs.at(-1)!
      expect(stdinOf(w, argv)).toBe(onStdin(rulesThenBrief(HARNESS.rules, given(input.brief))))
      expect(argv).not.toContain(`--agents`)
      expect(argv).not.toContain(`--append-system-prompt-file`)
      expect(argv).not.toContain(HARNESS.rulesFile)
      expect(w.files.text(runFiles(RUNS_DIR, id).prompt)).toBe(given(input.brief))
    })
  })
}

Deno.test(`a Codex write run on the machine's own harness reads its brief alone`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const id = await started(w, CODEX_INPUT)
    await supervise(w.deps, id)
    expect(stdinOf(w, w.execs.at(-1)!)).toBe(given(CODEX_INPUT.brief))
  })
})

Deno.test(`a Codex run supervised twice reads the harness rules once and keeps its brief file as it was`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    w.deps.harness = () => Promise.resolve(HARNESS)
    const id = await started(w, CODEX_INPUT)
    await supervise(w.deps, id)
    await supervise(w.deps, id)
    expect(w.execs).toHaveLength(2)
    expect(stdinOf(w, w.execs[1])).toBe(rulesThenBrief(HARNESS.rules, given(CODEX_INPUT.brief)))
    expect(w.files.text(runFiles(RUNS_DIR, id).prompt)).toBe(given(CODEX_INPUT.brief))
  })
})

Deno.test(`an Antigravity write run on the machine's own harness reads its brief alone as one stream-json message`, async () => {
  await withSchema(async (sql) => {
    const w = await agyWorld(sql)
    const id = await started(w, AGY_INPUT)
    await supervise(w.deps, id)
    expect(stdinOf(w, w.execs.at(-1)!)).toBe(agyStdin(given(AGY_INPUT.brief)))
    expect(w.files.text(runFiles(RUNS_DIR, id).prompt)).toBe(given(AGY_INPUT.brief))
  })
})

Deno.test(`a group with only an Antigravity account plans on it, sandboxed, on the brief alone without the harness rules`, async () => {
  await withSchema(async (sql) => {
    const w = await agyWorld(sql)
    w.deps.harness = () => Promise.resolve(HARNESS)
    const id = await started(w, { ...AGY_INPUT, mode: RunMode.Plan })
    expect(await accountOf(w, id)).toBe(AGY_ACCOUNT)
    await supervise(w.deps, id)
    const argv = w.execs.at(-1)!
    expect(argv).toContain(`agy`)
    expect(argv.slice(argv.indexOf(`--mode`), -1))
      .toEqual([`--mode`, `plan`, `--sandbox`, `--settings`])
    expect(argv).not.toContain(`--dangerously-skip-permissions`)
    expect(stdinOf(w, argv)).toBe(agyStdin(AGY_INPUT.brief))
  })
})

Deno.test(`a group with only an Antigravity account refuses a read and starts nothing`, async () => {
  await withSchema(async (sql) => {
    const w = await agyWorld(sql)
    expect((await start(w.deps, { ...AGY_INPUT, mode: RunMode.Read })).body).toEqual({
      success: false,
      error: `no eligible account in the group pool for read`,
    })
    expect(await sql`SELECT id FROM runs`).toEqual([])
    expect(w.runner.started).toEqual([])
  })
})

Deno.test(`an Antigravity run supervised twice reads its wrapped brief once and keeps its brief file as it was`, async () => {
  await withSchema(async (sql) => {
    const w = await agyWorld(sql)
    w.deps.harness = () => Promise.resolve(HARNESS)
    const id = await started(w, AGY_INPUT)
    await supervise(w.deps, id)
    await supervise(w.deps, id)
    expect(w.execs).toHaveLength(2)
    expect(stdinOf(w, w.execs[1])).toBe(
      agyStdin(rulesThenBrief(HARNESS.rules, given(AGY_INPUT.brief))),
    )
    expect(w.files.text(runFiles(RUNS_DIR, id).prompt)).toBe(given(AGY_INPUT.brief))
  })
})

Deno.test(`a Codex run whose brief is over the brief bound fails before codex starts`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    w.deps.harness = () => Promise.resolve(HARNESS)
    const id = await started(w, { ...CODEX_INPUT, brief: `x`.repeat(PROMPT_MAX_BYTES + 1) })
    const outcome = await supervise(w.deps, id)
    expect(outcome.code).toBe(1)
    expect(w.execs).toEqual([])
    expect((await runEvents(sql, id)).at(-1)).toMatchObject({
      kind: RunEventKind.Error,
      detail: `the prompt could not be written: the brief is over ${PROMPT_MAX_BYTES} bytes`,
    })
  })
})

Deno.test(`a Codex run starts on the longest brief, with the sections start adds`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    w.deps.harness = () => Promise.resolve(HARNESS)
    const brief = `x`.repeat(BRIEF_MAX_BYTES)
    const id = await started(w, { ...CODEX_INPUT, brief })
    await supervise(w.deps, id)
    expect(w.execs).toHaveLength(1)
    expect(w.files.text(runFiles(RUNS_DIR, id).prompt)).toBe(given(brief))
  })
})

Deno.test(`a Codex run whose brief file is gone fails before codex starts`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    w.deps.harness = () => Promise.resolve(HARNESS)
    const id = await started(w, CODEX_INPUT)
    w.files.files.delete(runFiles(RUNS_DIR, id).prompt)
    expect((await supervise(w.deps, id)).code).toBe(1)
    expect(w.execs).toEqual([])
    expect((await runEvents(sql, id)).at(-1)).toMatchObject({
      kind: RunEventKind.Error,
      detail: `the prompt could not be written: the brief is missing`,
    })
  })
})

Deno.test(`a write run on the Antigravity account runs agy with its hook and ends on its answer`, async () => {
  await withSchema(async (sql) => {
    const w = await agyWorld(sql)
    w.env.set(`GEMINI_API_KEY`, `fake-gemini-key`)
    w.claude.run = (events) => {
      // One step of 10,302 uncached, 8,113 cached and 582 output tokens on gemini-4-neon, $3, $0.15
      // and $15 per million: $0.030906 + $0.00121695 + $0.00873 = $0.04085295.
      const lines = [
        AGY_TRANSCRIPT[0],
        AGY_TRANSCRIPT[2],
        AGY_TOOL_STEP,
        agyResultLine(`SUCCESS`, ANSWER),
      ]
      w.files.append(events, `${lines.join(`\n`)}\n`)
      return 0
    }
    const id = await started(w, { ...AGY_INPUT, model: `opus` })
    expect((await getRun(sql, id))!.provider).toBe(Provider.Antigravity)
    expect((await supervise(w.deps, id)).code).toBe(0)
    const argv = w.execs[0]
    expect(argv.slice(7, 12)).toEqual([
      `agy`,
      `--input-format`,
      `stream-json`,
      `--output-format`,
      `stream-json`,
    ])
    expect(argv).not.toContain(`-p`)
    expect(argv).toContain(`--dangerously-skip-permissions`)
    expect(argv).toContain(`gemini-4-neon-medium`)
    const hook = `${runFiles(RUNS_DIR, id).dir}/agy-hook.sh`
    expect(w.files.text(hook)).toContain(runFiles(RUNS_DIR, id).stopFlag)
    expect(w.childEnvs[0].ENGINE_AGY_HOOK).toBe(hook)
    expect(w.childEnvs[0].GEMINI_API_KEY).toBeUndefined()
    expect(w.childEnvs[0].CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    w.env.set(`SERVICE_RESULT`, `success`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `done` },
    })
    const run = (await getRun(sql, id))!
    expect(run.costMicros).toBe(40_853)
    expect(run.result).toEqual({ ...ANSWER, subtype: `success` })
    const tools = (await runEvents(sql, id)).filter((event) => event.kind === RunEventKind.Tool)
    expect(tools.map((event) => event.detail)).toEqual([`run_command`])
  })
})

Deno.test(`an Antigravity run's cost adds the calls of the subagents it invoked to its own`, async () => {
  await withSchema(async (sql) => {
    const w = await agyWorld(sql)
    w.claude.run = (events) => {
      const lines = [
        AGY_TRANSCRIPT[0],
        AGY_TRANSCRIPT[2],
        AGY_SUBAGENT_DONE,
        agyResultLine(`SUCCESS`, ANSWER),
      ]
      w.files.append(events, `${lines.join(`\n`)}\n`)
      return 0
    }
    const id = await started(w, { ...AGY_INPUT, model: `opus` })
    await supervise(w.deps, id)
    // The child's two calls on gemini-4-hydrogen at $1.50, $0.075 cached and $7.50 per million:
    // 21,879 in and 185 out, $0.034206; 2,298 in, 19,822 cached and 11 out, $0.005016.
    w.deps.accountFiles = accountHost({
      [agyTranscriptFile(`/home/owner`, AGY_CHILD_ID)]: `${AGY_CHILD_TRANSCRIPT.join(`\n`)}\n`,
    }).port
    w.env.set(`SERVICE_RESULT`, `success`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `done` },
    })
    expect((await getRun(sql, id))!.costMicros).toBe(40_853 + 34_206 + 5_016)
  })
})

Deno.test(`an Antigravity run refused at the quota on stderr ends limited and holds its account`, async () => {
  await withSchema(async (sql) => {
    const w = await agyWorld(sql)
    const id = await started(w, AGY_INPUT)
    const paths = runFiles(RUNS_DIR, id)
    w.files.append(paths.events, `${AGY_TRANSCRIPT[0]}\n`)
    w.files.append(paths.stderr, `[agy] starting\n${AGY_QUOTA_ERROR}\n`)
    w.env.set(`SERVICE_RESULT`, `exit-code`)
    expect((await finish(w.deps, id)).body).toEqual({
      success: true,
      output: { id, status: `limited` },
    })
    const holds = await sql`SELECT account FROM engine_account_holds`
    expect(holds.map((hold) => hold.account)).toEqual([AGY_ACCOUNT])
  })
})

Deno.test(`run pushes: the supervisor sends a push while claude still runs, and only once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    const push = { kind: PushKind.Good, title: `Deploy done`, body: `seed is on v2` }
    expect(await askPush(sql, id, push, new Date(w.clock.at))).toBe(true)
    // The fake claude runs until the push goes out, or 10 s pass and the test fails.
    let release = () => {}
    const sent = new Promise<void>((resolve) => release = resolve)
    const guard = setTimeout(release, 10_000)
    const pusher = w.deps.push
    w.deps.push = (push, runId) => {
      release()
      return pusher(push, runId)
    }
    let pushedWhileRunning = 0
    w.deps.exec = async () => {
      await sent
      pushedWhileRunning = w.pushed.length
      return { success: true, code: 0, stdout: ``, stderr: `` } as RunCommandResult
    }
    // Every loop turns every 10 ms of real time, so the push loop gets its turn while claude runs.
    w.deps.sleep = () => new Promise((resolve) => setTimeout(resolve, 10))
    try {
      await supervise(w.deps, id)
    } finally {
      clearTimeout(guard)
    }
    expect(pushedWhileRunning).toBe(1)
    expect(w.pushed).toEqual([[push, id]])
  })
})

/** A `changed` no writer sends: the mark {@link Hints.fence} announces. */
const FENCE = 999_999

/** The `engine_change` hints of one test's schema (docs/engine-mirror.md, "Change notifications"). */
interface Hints {
  /**
   * Announces a fence on the test's one connection and waits up to 5 s for it, so every hint that
   * connection sent before has arrived. Answers how many hints, fences left out, arrived by then.
   */
  fence(): Promise<number>
}

/** Runs `body` while a listener of its own counts the hints of `sql`'s schema. */
async function withHints(sql: postgres.Sql, body: (hints: Hints) => Promise<void>): Promise<void> {
  const [{ schema }] = await sql`SELECT current_schema() AS schema`
  const listener = postgres({
    ...buildPostgresOptions(requireDbConnection()),
    database: schema,
    max: 1,
    onnotice: () => {},
  })
  const heard: number[] = []
  const fences = () => heard.filter((changed) => changed === FENCE).length
  try {
    // Only this schema's hints: integration files running in parallel announce on the same channel.
    await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      const hint = JSON.parse(payload)
      if (hint.schema === schema) heard.push(hint.changed)
    })
    await body({
      async fence() {
        const want = fences() + 1
        await announceEngineChange(sql, FENCE)
        const deadline = Date.now() + 5000
        while (fences() < want) {
          if (Date.now() > deadline) throw new Error(`no engine_change fence within 5 s`)
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        return heard.filter((changed) => changed !== FENCE).length
      },
    })
  } finally {
    await listener.end({ timeout: 5 })
  }
}

Deno.test(`finish announces an engine change after it settles the closed run`, async () => {
  await withSchema((sql) =>
    withHints(sql, async (hints) => {
      const w = world(sql)
      const id = await started(w)
      let atSettle = 0
      w.settle.run = async () => {
        atSettle = await hints.fence()
      }
      await finish(w.deps, id)
      expect(w.settled).toHaveLength(1)
      expect(await hints.fence()).toBeGreaterThan(atSettle)
    })
  )
})

Deno.test(`finish still announces an engine change after a settle that throws`, async () => {
  await withSchema((sql) =>
    withHints(sql, async (hints) => {
      const w = world(sql)
      const id = await started(w)
      let atSettle = 0
      w.settle.run = async () => {
        atSettle = await hints.fence()
        throw new Error(`no database`)
      }
      const { body } = await finish(w.deps, id)
      expect(body).toMatchObject({ success: true, output: { id, status: `failed` } })
      expect(w.settled).toHaveLength(1)
      expect(await hints.fence()).toBeGreaterThan(atSettle)
    })
  )
})

Deno.test(`a second finish announces no engine change`, async () => {
  await withSchema((sql) =>
    withHints(sql, async (hints) => {
      const w = world(sql)
      const id = await started(w)
      await finish(w.deps, id)
      const before = await hints.fence()
      await finish(w.deps, id)
      expect(await hints.fence()).toBe(before)
    })
  )
})

Deno.test(`a gone unit's run closed as stopped announces an engine change after it is settled`, async () => {
  await withSchema((sql) =>
    withHints(sql, async (hints) => {
      const w = world(sql)
      const id = await started(w)
      w.boot.at = new Date(T0.getTime() + 30_000)
      let atSettle = 0
      w.settle.run = async () => {
        atSettle = await hints.fence()
      }
      await goneAfterMinute(w, id)
      expect(w.settled.map((run) => run.status)).toEqual([RunStatus.Stopped])
      expect(await hints.fence()).toBeGreaterThan(atSettle)
    })
  )
})

Deno.test(`a started run announces one engine change, and a second lead refused on its issue none`, async () => {
  await withSchema((sql) =>
    withHints(sql, async (hints) => {
      const w = world(sql)
      const before = await hints.fence()
      await started(w, LEAD)
      expect(await hints.fence()).toBe(before + 1)
      expect((await start(w.deps, LEAD)).code).toBe(1)
      expect(await hints.fence()).toBe(before + 1)
    })
  )
})

Deno.test(`a note on a run announces an engine change, a note on no run none`, async () => {
  await withSchema((sql) =>
    withHints(sql, async (hints) => {
      const w = world(sql)
      const id = await started(w)
      const before = await hints.fence()
      expect(await saveNote(sql, id, `reading the issue`, w.deps.now())).toBe(true)
      expect(await hints.fence()).toBe(before + 1)
      expect(await saveNote(sql, uuidV7(), `lost`, w.deps.now())).toBe(false)
      expect(await hints.fence()).toBe(before + 1)
    })
  )
})

Deno.test(`a read that moves a run's offset announces an engine change, a stale one none`, async () => {
  await withSchema((sql) =>
    withHints(sql, async (hints) => {
      const w = world(sql)
      const id = await started(w)
      const { offset, estimate } = (await ingestState(sql, id))!
      const step = {
        from: offset,
        to: offset + 1,
        estimate,
        tools: [],
        activity: `listing files`,
        outcome: null,
        limits: null,
        stream: null,
        at: w.deps.now(),
      }
      const before = await hints.fence()
      expect(await saveIngest(sql, id, step)).toBe(true)
      expect(await hints.fence()).toBe(before + 1)
      expect(await saveIngest(sql, id, step)).toBe(false)
      expect(await hints.fence()).toBe(before + 1)
    })
  )
})

Deno.test(`a newer usage reading announces an engine change, an older one kept out none`, async () => {
  await withSchema((sql) =>
    withHints(sql, async (hints) => {
      const resetsAt = new Date(T0.getTime() + 3_600_000)
      const reading = (percent: number): UsageReading => ({
        session: { percent, resetsAt },
        weekly: null,
      })
      const before = await hints.fence()
      await saveUsage(sql, `personal`, reading(10), T0, QuotaSource.Ping)
      expect(await hints.fence()).toBe(before + 1)
      await saveUsage(sql, `personal`, reading(5), T0, QuotaSource.Ping)
      expect(await hints.fence()).toBe(before + 1)
    })
  )
})

/** Offers each account of `weights` on the host, in the engine's group, with its weight. */
async function offer(w: World, weights: Record<string, number>): Promise<void> {
  for (const [account, weight] of Object.entries(weights)) {
    await accountInGroup(w.deps.sql, account)
    await w.deps.sql`UPDATE account_groups SET weight = ${weight} WHERE account = ${account}`
    await w.deps.sql`INSERT INTO engine_accounts (account) VALUES (${account})
      ON CONFLICT DO NOTHING`
    if (!w.tokens.has(account)) w.tokens.set(account, `fake-token-${account}`)
  }
}

const accountOf = async (w: World, id: string) => (await getRun(w.deps.sql, id))!.account

Deno.test(`a group's runs are shared by weight, and its zero-weight reserve starts one only while the others are held`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await offer(w, { personal: 3, neatsoft: 1, areserve: 0 })
    const used: (string | null | undefined)[] = []
    for (let i = 0; i < 8; i++) {
      used.push(await accountOf(w, await started(w, { ...INPUT, mode: RunMode.Write })))
    }
    expect(used.filter((account) => account === `personal`)).toHaveLength(6)
    expect(used.filter((account) => account === `neatsoft`)).toHaveLength(2)
    await heldBefore(w, null, 60_000, `personal`)
    await heldBefore(w, null, 60_000, `neatsoft`)
    expect(await accountOf(w, await started(w))).toBe(`areserve`)
  })
})

Deno.test(`two starts of a group that were both placed before either was recorded end on two accounts`, async () => {
  await migratedSchema({ max: 3 }).withFreshSchema(async (sql) => {
    await onAccount(sql, `seed`, `personal`)
    const w = world(sql)
    await offer(w, { personal: 1, neatsoft: 1 })
    let starts: ReturnType<typeof start>[] = []
    // No run can be recorded until this transaction ends, with both starts waiting to record one.
    await sql.begin(async (tx) => {
      await tx`LOCK TABLE runs IN SHARE MODE`
      starts = [start(w.deps, INPUT), start(w.deps, INPUT)]
      for (let i = 0, waiting = 0; waiting < 2; i++) {
        if (i === 500) throw new Error(`the two starts never waited to record their runs`)
        await new Promise((resolve) => setTimeout(resolve, 20))
        const [row] = await tx<{ waiting: number }[]>`
          WITH RECURSIVE blocked AS (
            SELECT pg_backend_pid() AS pid
            UNION SELECT a.pid FROM pg_stat_activity a JOIN blocked b
              ON b.pid = ANY(pg_blocking_pids(a.pid)))
          SELECT count(*)::int - 1 AS waiting FROM blocked`
        waiting = row.waiting
      }
    })
    const outcomes = await Promise.all(starts)
    expect(outcomes.map((outcome) => outcome.body.success)).toEqual([true, true])
    const rows = await sql<{ account: string }[]>`SELECT account FROM runs ORDER BY account`
    expect(rows.map((row) => row.account)).toEqual([`neatsoft`, `personal`])
  })
})

/** `w`'s deps with `meanwhile` run after each placement, before the run is recorded. */
const placedThen = (w: World, meanwhile: (account: string) => Promise<unknown>): EngineDeps => ({
  ...w.deps,
  async signIn(provider, account) {
    await meanwhile(account)
    return await w.deps.signIn(provider, account)
  },
})

Deno.test(`a start that loses its turn three times runs on the account it chose last`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await offer(w, { personal: 1, neatsoft: 1 })
    const chosen: string[] = []
    const deps = placedThen(w, async (account) => {
      chosen.push(account)
      for (let i = 0; i < 2; i++) {
        await insertRun(sql, {
          ...RUN,
          id: uuidV7(),
          startedAt: T0,
          account,
          issue: null,
          cwd: INPUT.cwd,
        })
      }
    })
    const outcome = await start(deps, INPUT)
    if (!outcome.body.success) throw new Error(outcome.body.error)
    expect(chosen).toEqual([`neatsoft`, `personal`, `neatsoft`])
    expect(w.runner.started).toHaveLength(1)
    expect(await accountOf(w, w.runner.started[0].id)).toBe(`neatsoft`)
  })
})

Deno.test(`an account paused between placement and recording gets no run`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await offer(w, { personal: 1, neatsoft: 1 })
    const deps = placedThen(w, (account) => pauseAccount(sql, account))
    expect(await start(deps, INPUT)).toMatchObject({
      accountUnavailable: true,
      body: {
        error: `neatsoft is paused: saving quota; it waits until it is resumed; ` +
          `personal is paused: saving quota; it waits until it is resumed`,
      },
    })
    expect(await sql`SELECT id FROM runs`).toEqual([])
  })
})

Deno.test(`--account starts any eligible account of the project's group and none outside it`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await offer(w, { personal: 10, neatsoft: 0 })
    await accountInGroup(sql, `outside`, await otherGroup(sql))
    await sql`INSERT INTO engine_accounts (account) VALUES ('outside')`
    w.tokens.set(`outside`, `fake-token-outside`)
    const named = { ...INPUT, mode: RunMode.Write, account: `neatsoft` }
    expect(await accountOf(w, await started(w, named))).toBe(`neatsoft`)

    const outside = await start(w.deps, { ...named, account: `outside` })
    expect(outside.body).toEqual({ success: false, error: accountOutsideGroup(`outside`) })
    expect(outside.accountUnavailable).toBeFalsy()

    const until = await heldBefore(w, null, 60_000, `neatsoft`)
    expect(await start(w.deps, named)).toMatchObject({
      accountUnavailable: true,
      body: { success: false, error: limitHold(`neatsoft`, until.toISOString()) },
    })
    await pauseAccount(sql, `neatsoft`)
    expect(await start(w.deps, named)).toMatchObject({
      accountUnavailable: true,
      body: { error: `neatsoft is paused: saving quota; it waits until it is resumed` },
    })
    expect(w.runner.started).toHaveLength(1)
  })
})

Deno.test(`--resume stays on the earlier run's account and starts on no other`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    await offer(w, { personal: 10, neatsoft: 0 })
    const input = { ...CODEX_INPUT, mode: RunMode.Read }
    const resume = await started(w, { ...input, account: `neatsoft` })
    expect(await accountOf(w, await started(w, { ...input, resume }))).toBe(`neatsoft`)

    const other = await start(w.deps, { ...input, resume, account: `personal` })
    expect(other.body).toEqual({
      success: false,
      error: `only the original Claude account can resume a session`,
    })
    const codex = await started(w, { ...CODEX_INPUT, account: CODEX_ACCOUNT })
    expect((await start(w.deps, { ...CODEX_INPUT, resume: codex })).body)
      .toEqual({ success: false, error: NO_RESUME })

    const until = await heldBefore(w, null, 60_000, `neatsoft`)
    expect(await start(w.deps, { ...input, resume })).toMatchObject({
      accountUnavailable: true,
      body: { success: false, error: limitHold(`neatsoft`, until.toISOString()) },
    })
    await sql`DELETE FROM engine_account_holds`

    await accountInGroup(sql, `outside`, await otherGroup(sql))
    await onAccount(sql, `codex-app`, `outside`)
    expect((await start(w.deps, { ...input, resume })).body)
      .toEqual({ success: false, error: accountOutsideGroup(`neatsoft`) })
    expect(w.runner.started).toHaveLength(3)
  })
})

Deno.test(`a group's reads and plans run on its Claude account, and its daily limit, holds of all or deletion stop every start`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    const group = await engineGroup(sql)
    await offer(w, { neatsoft: 1 })
    await accountInGroup(sql, `outside`, await otherGroup(sql))
    await sql`INSERT INTO engine_accounts (account, provider)
      VALUES ('outside', ${Provider.Antigravity})`
    for (const mode of [RunMode.Read, RunMode.Plan, RunMode.Write]) {
      expect(await accountOf(w, await started(w, { ...CODEX_INPUT, mode })))
        .toBe(mode === RunMode.Write ? CODEX_ACCOUNT : `neatsoft`)
    }
    const until = await heldBefore(w, null, 60_000, CODEX_ACCOUNT)
    expect(await accountOf(w, await started(w, CODEX_INPUT))).toBe(`neatsoft`)
    await sql`UPDATE group_daily_limits SET usd = 0 WHERE group_id = ${group}`
    expect((await start(w.deps, CODEX_INPUT)).accountUnavailable).toBe(true)
    await sql`UPDATE group_daily_limits SET usd = 100 WHERE group_id = ${group}`
    await sql`UPDATE groups SET deleted_at = ${T0} WHERE id = ${group}`
    expect((await start(w.deps, CODEX_INPUT)).code).not.toBe(0)
    await sql`UPDATE groups SET deleted_at = NULL WHERE id = ${group}`
    await heldBefore(w, null, 60_000, `neatsoft`)
    for (const mode of [RunMode.Read, RunMode.Write]) {
      expect((await start(w.deps, { ...CODEX_INPUT, mode })).body)
        .toEqual({
          success: false,
          error: [
            limitHold(`neatsoft`, until.toISOString()),
            noSignIn(`personal`),
            limitHold(CODEX_ACCOUNT, until.toISOString()),
          ].join(`; `),
        })
    }
    expect(w.runner.started).toHaveLength(4)
  })
})

Deno.test(`#1797 a held Claude account blocks both direct and fallback reads before launch`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
    await heldBefore(w, null, 60_000)
    for (const cwd of [INPUT.cwd, CODEX_INPUT.cwd]) {
      expect(await start(w.deps, { ...INPUT, cwd })).toMatchObject({
        accountUnavailable: true,
        body: { success: false },
      })
    }
    expect(await sql`SELECT id FROM runs`).toEqual([])
    expect(w.runner.started).toEqual([])
  })
})

Deno.test(`a Codex group's read waits for a Claude account of its own and never borrows personal`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const group = await otherGroup(sql)
    await accountInGroup(sql, CODEX_ACCOUNT, group)
    await onAccount(sql, `codex-app`, CODEX_ACCOUNT)
    await sql`INSERT INTO engine_accounts (account, provider) VALUES
      (${CODEX_ACCOUNT}, ${Provider.Codex}), ('personal', ${Provider.Claude})
      ON CONFLICT (account) DO NOTHING`
    const input = { ...CODEX_INPUT, mode: RunMode.Read }
    expect((await start(w.deps, input)).body).toEqual({
      success: false,
      error: `no eligible account in the group pool for read`,
    })
    await accountInGroup(sql, `neatsoft`, group)
    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('neatsoft', ${Provider.Claude})`
    expect((await getRun(sql, await started(w, input)))!.account).toBe(`neatsoft`)
  })
})

/** Pauses `account` until `until` (`null`: no end), as `set account-pause` stores it. */
const pauseAccount = (sql: postgres.Sql, account: string, until: Date | null = null) =>
  sql`
    INSERT INTO engine_account_pauses (account, reason, until, updated_by)
    VALUES (${account}, 'saving quota', ${until}, 1)`

// spy4x/issuemill#2125: the owner keeps an account's quota for manual work.
Deno.test(`a run on a paused account is refused in every mode with the pause's reason and leaves nothing, and an ended pause does not refuse`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await pauseAccount(sql, `personal`)
    const byHand = { ...INPUT, cwd: `/work`, account: `personal` }
    for (
      const input of [
        INPUT,
        { ...INPUT, mode: RunMode.Write },
        { ...INPUT, mode: RunMode.Plan },
        LEAD,
        byHand,
      ]
    ) {
      expect(await start(w.deps, input)).toMatchObject({
        accountUnavailable: true,
        body: {
          success: false,
          error: `personal is paused: saving quota; it waits until it is resumed`,
        },
      })
    }
    expect(await sql`SELECT id FROM runs`).toEqual([])
    expect(w.runner.started).toEqual([])
    expect(w.files.files.size).toBe(0)
    await sql`UPDATE engine_account_pauses SET until = ${T0}`
    await started(w, LEAD)
  })
})

/**
 * The prompt file of a run of `personal` started with `input`, with `codex-b` in another group.
 * A hold is a usage limit's unless it carries a failure wait or a refused sign-in.
 */
async function briefWith(
  input: StartInput,
  pauses: [account: string, until: Date | null][],
  holds: [account: string, until: Date, failuresWaitMs?: number | null, signIn?: boolean][] = [],
): Promise<string | undefined> {
  let brief: string | undefined
  await withSchema(async (sql) => {
    const w = world(sql)
    await accountInGroup(sql, `personal`)
    await accountInGroup(sql, `spare`)
    await accountInGroup(sql, `codex-a`)
    await accountInGroup(sql, `agy-a`)
    await accountInGroup(sql, `codex-b`, await otherGroup(sql))
    await sql`INSERT INTO engine_accounts (account, provider) VALUES
      ('personal', ${Provider.Claude}), ('codex-a', ${Provider.Codex}),
      ('agy-a', ${Provider.Antigravity}), ('codex-b', ${Provider.Codex})
      ON CONFLICT (account) DO NOTHING`
    await sql`UPDATE account_groups SET weight = 10 WHERE account = 'personal'`
    for (const [account, until] of pauses) await pauseAccount(sql, account, until)
    for (const [account, until, failuresWaitMs = null, signIn = false] of holds) {
      await sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms, sign_in)
        VALUES (${account}, ${until}, ${uuidV7()}, ${failuresWaitMs}, ${signIn})`
    }
    brief = w.files.text(runFiles(RUNS_DIR, await started(w, input)).prompt)
  })
  return brief
}

Deno.test(`a lead's brief names the paused accounts of its group, and no others`, async () => {
  const brief = await briefWith(LEAD, [
    [`codex-a`, null],
    [`agy-a`, new Date(T0.getTime() + 3_600_000)],
    [`codex-b`, null],
  ])
  expect(brief?.startsWith(`${LEAD.brief}\n\n`)).toBe(true)
  expect(brief?.split(`\n`).filter((line) => line.startsWith(`- `))).toEqual([
    `- antigravity: agy-a is paused: saving quota; it waits until 2026-11-12T11:00:00.000Z`,
    `- codex: codex-a is paused: saving quota; it waits until it is resumed`,
  ])
  expect(brief).not.toContain(`codex-b`)
})

Deno.test(`a lead's brief names each spent account of its group once, with its reset`, async () => {
  const [one, two] = [1, 2].map((hours) => new Date(T0.getTime() + hours * 3_600_000))
  const brief = await briefWith(LEAD, [[`codex-a`, null]], [
    [`spare`, two],
    [`codex-a`, one],
    [`agy-a`, one],
    [`codex-b`, one],
  ])
  expect(brief?.startsWith(`${LEAD.brief}\n\n## Paused or spent accounts\n\n`)).toBe(true)
  expect(brief?.split(`\n`).filter((line) => line.startsWith(`- `))).toEqual([
    `- antigravity: A run of agy-a hit its usage limit; it waits until ${one.toISOString()}`,
    `- codex: codex-a is paused: saving quota; it waits until it is resumed`,
    `- A run of spare hit its usage limit; it waits until ${two.toISOString()}`,
  ])
})

Deno.test(`a brief is unchanged by a pause or hold that does not count, none, or a run that is no lead`, async () => {
  const later = new Date(T0.getTime() + 3_600_000)
  expect(await briefWith(LEAD, [])).toBe(given(LEAD.brief))
  expect(await briefWith(LEAD, [[`codex-a`, T0]])).toBe(given(LEAD.brief))
  expect(await briefWith(LEAD, [[`codex-b`, null]])).toBe(given(LEAD.brief))
  expect(await briefWith(INPUT, [[`codex-a`, null]])).toBe(given(INPUT.brief))
  expect(
    await briefWith(LEAD, [], [
      [`codex-a`, T0],
      [`codex-b`, later],
      [`agy-a`, later, 900_000],
      [`spare`, later, null, true],
    ]),
  ).toBe(given(LEAD.brief))
  expect(await briefWith(INPUT, [], [[`codex-a`, later]])).toBe(given(INPUT.brief))
})

Deno.test(`a group passes over paused accounts and uses one again when its pause ends or is lifted`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    await offer(w, { personal: 1, neatsoft: 1 })
    const placed = async () => await accountOf(w, await started(w, CODEX_INPUT))
    await pauseAccount(sql, CODEX_ACCOUNT)
    expect(await placed()).toBe(`neatsoft`)
    await pauseAccount(sql, `neatsoft`)
    expect(await placed()).toBe(`personal`)
    await sql`UPDATE engine_account_pauses SET until = ${T0} WHERE account = ${CODEX_ACCOUNT}`
    expect(await placed()).toBe(CODEX_ACCOUNT)
    await sql`UPDATE engine_account_pauses SET until = NULL`
    expect(await placed()).toBe(`personal`)
    await sql`DELETE FROM engine_account_pauses WHERE account = ${CODEX_ACCOUNT}`
    expect(await placed()).toBe(CODEX_ACCOUNT)
  })
})

for (const block of [`pause`, `usage-limit hold`, `failure hold`, `sign-in hold`]) {
  Deno.test(`a ${block} on a project's own account sends its writes and leads to a peer until it ends`, async () => {
    await withSchema(async (sql) => {
      const w = await codexWorld(sql)
      await offer(w, { neatsoft: 1 })
      const until = new Date(T0.getTime() + 60_000)
      if (block === `pause`) await pauseAccount(sql, CODEX_ACCOUNT, until)
      else await heldBefore(w, block === `failure hold` ? 1 : null, 60_000, CODEX_ACCOUNT)
      if (block === `sign-in hold`) await sql`UPDATE engine_account_holds SET sign_in = true`
      const lead = { ...LEAD, cwd: CODEX_INPUT.cwd, issue: `acme/codex-app#1` }
      for (const input of [CODEX_INPUT, lead]) {
        expect(await accountOf(w, await started(w, input))).toBe(`neatsoft`)
      }
      w.clock.at = until.getTime()
      expect(await accountOf(w, await started(w, CODEX_INPUT))).toBe(CODEX_ACCOUNT)
    })
  })
}

Deno.test(`a Codex project's read is not placed on a paused Claude account`, async () => {
  await withSchema(async (sql) => {
    const w = await codexWorld(sql)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
    const read = { ...CODEX_INPUT, mode: RunMode.Read }
    await pauseAccount(sql, `personal`)
    expect((await start(w.deps, read)).body).toEqual({
      success: false,
      error: `no eligible account in the group pool for read`,
    })
    await sql`UPDATE engine_account_pauses SET until = ${T0}`
    expect((await getRun(sql, await started(w, read)))!.account).toBe(`personal`)
  })
})

const MINUTE_MS = 60_000
/** How long the machine froze the runs of these tests. */
const FROZEN_MS = 120 * MINUTE_MS
const frozen = () => FROZEN_MS

/** The kinds of the time-limit events run `id` recorded. */
const limitEvents = async (sql: postgres.Sql, id: string) =>
  (await kinds(sql, id)).filter((kind) =>
    kind === RunEventKind.HandoffNudge || kind === RunEventKind.DeadlineWrap
  )

Deno.test(`a lead run frozen for 2 hours after 40 minutes of work gets no notice and no wrap-up`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + 40 * MINUTE_MS + FROZEN_MS
    await watchOnce(w.deps, run, frozen)
    expect(await limitEvents(sql, run.id)).toEqual([])
    expect(w.files.files.has(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(false)
  })
})

Deno.test(`a lead run that was frozen is nudged once, at 90 minutes of its own work`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + HANDOFF_AT_MS + FROZEN_MS
    await watchOnce(w.deps, run, frozen)
    w.clock.at += INGEST_POLL_MS
    await watchOnce(w.deps, run, frozen)
    expect(await limitEvents(sql, run.id)).toEqual([RunEventKind.HandoffNudge])
  })
})

Deno.test(`a lead run that was frozen is not nudged a second before 90 minutes of its own work`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + HANDOFF_AT_MS + FROZEN_MS - 1000
    await watchOnce(w.deps, run, frozen)
    expect(await limitEvents(sql, run.id)).toEqual([])
  })
})

Deno.test(`the wrap-up of a frozen run names its deadline with the frozen time added`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + LEAD_DEADLINE_SEC * 1000 + FROZEN_MS - DEADLINE_WRAP_SEC * 1000
    await watchOnce(w.deps, run, frozen)
    // Started at T0 with 3 hours, frozen for 2.
    const deadline = new Date(T0.getTime() + 5 * 3_600_000)
    expect(w.files.text(runFiles(RUNS_DIR, run.id).stopFlag)).toBe(
      deadlineWrapText(new Date(w.clock.at), deadline),
    )
    expect((await runEvents(sql, run.id)).at(-1)).toMatchObject({
      kind: RunEventKind.DeadlineWrap,
      detail: `cut at ${deadline.toISOString()}`,
    })
  })
})

Deno.test(`a freeze in the middle of one look brings no early notice`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + 40 * MINUTE_MS
    // A meter that has watched the run's first 40 minutes without a freeze.
    const meter = freezeMeter(w.deps.now)
    // The machine freezes while the look reads the run's events, before the notice is judged.
    const readFrom = w.files.readFrom
    let froze = false
    w.files.readFrom = (...args) => {
      if (!froze) w.clock.at += FROZEN_MS
      froze = true
      return readFrom(...args)
    }
    await watchOnce(w.deps, run, meter)
    expect(froze).toBe(true)
    expect(await limitEvents(sql, run.id)).toEqual([])
  })
})

const DEADLINE_MS = LEAD_DEADLINE_SEC * 1000

/** The details of run `id`'s Stop events. */
const stopDetails = async (sql: postgres.Sql, id: string) =>
  (await runEvents(sql, id)).filter((event) => event.kind === RunEventKind.Stop).map((event) =>
    event.detail
  )

Deno.test(`a run at its deadline is stopped once, without waiting`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + DEADLINE_MS
    await deadlineCheck(w.deps, run)
    await deadlineCheck(w.deps, run)
    const details = await stopDetails(sql, run.id)
    expect(details).toHaveLength(1)
    expect(details[0].startsWith(DEADLINE_STOP)).toBe(true)
    expect(w.runner.stopped).toEqual([{ id: run.id, wait: false }])
  })
})

Deno.test(`a run past its deadline by the wall clock alone is not stopped`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + DEADLINE_MS + FROZEN_MS - 1000
    await deadlineCheck(w.deps, run, frozen)
    expect(await stopDetails(sql, run.id)).toEqual([])
    expect(w.runner.stopped).toEqual([])
  })
})

Deno.test(`a deadline reached by a run already stopped adds nothing, and that stop decides`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    await addEvent(sql, run.id, RunEventKind.Stop, `stop now asked`, w.deps.now())
    w.clock.at = T0.getTime() + DEADLINE_MS
    await deadlineCheck(w.deps, run)
    expect(await stopDetails(sql, run.id)).toEqual([`stop now asked`])
    expect(w.runner.stopped).toEqual([])
    expect((await finished(w, run.id, `success`)).status).toBe(RunStatus.Stopped)
  })
})

Deno.test(`a run at its deadline is still asked to stop with the database down`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    // An ended client refuses every query, without a server to reach.
    const down = postgres({ max: 1 })
    await down.end()
    w.clock.at = T0.getTime() + DEADLINE_MS
    await deadlineCheck({ ...w.deps, sql: down }, run)
    expect(w.runner.stopped).toEqual([{ id: run.id, wait: false }])
    expect(w.logged.map((line) => JSON.parse(line).step)).toEqual([`deadline`])
  })
})

for (const [answer, events] of [[`no answer`, ``], [`an answer`, `${resultLine()}\n`]]) {
  Deno.test(`a run stopped at its deadline with ${answer} ends timeout`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      const run = await supervised(w)
      w.files.append(runFiles(RUNS_DIR, run.id).events, events)
      w.clock.at = T0.getTime() + DEADLINE_MS
      await deadlineCheck(w.deps, run)
      // systemd reports the supervisor's own stop as a success.
      expect((await finished(w, run.id, `success`)).status).toBe(RunStatus.Timeout)
      expect((await runEvents(sql, run.id)).at(-1)?.detail).toBe(`timeout (timeout)`)
    })
  })
}

Deno.test(`a run stopped at its deadline whose finish throws is closed as failed`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const run = await supervised(w)
    w.clock.at = T0.getTime() + DEADLINE_MS
    await deadlineCheck(w.deps, run)
    w.deps.docker = () => Promise.reject(new Error(`no docker`))
    await activeRuns(w.deps)
    expect((await getRun(sql, run.id))!.status).toBe(RunStatus.Failed)
  })
})

Deno.test(`the supervisor stops a run at its deadline, a freeze left out`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    // The fake claude runs until the runner stops its unit, or 10 s pass and the test fails.
    let release = () => {}
    const stopped = new Promise<void>((resolve) => release = resolve)
    const guard = setTimeout(release, 10_000)
    const stop = w.runner.stop
    w.runner.stop = (unit, options) => {
      release()
      return stop(unit, options)
    }
    w.deps.exec = async () => {
      await stopped
      return { success: false, code: 143, stdout: ``, stderr: `` } as RunCommandResult
    }
    // The frequent loops run on the test's clock, which first jumps an hour: a freeze. The minute
    // loop waits for the end.
    const sleep = w.deps.sleep
    let froze = false
    w.deps.sleep = (ms, signal) => {
      if (ms !== STOP_POLL_MS) return sleep(0, signal)
      w.clock.at += froze ? ms : 60 * MINUTE_MS
      froze = true
      return new Promise((resolve) => setTimeout(resolve, 0))
    }
    try {
      await supervise(w.deps, id)
    } finally {
      clearTimeout(guard)
    }
    expect(w.runner.stopped).toEqual([{ id, wait: false }])
    const event = (await runEvents(sql, id)).find((row) => row.kind === RunEventKind.Stop)!
    expect(event.detail.startsWith(DEADLINE_STOP)).toBe(true)
    // The run has 300 s of its own, after an hour frozen.
    expect(event.at.getTime() - T0.getTime()).toBeGreaterThanOrEqual(60 * MINUTE_MS + 300_000)
  })
})

Deno.test(`a run whose settle step failed takes its own answer on a later pass`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.claude.run = (events) => {
      w.files.append(events, `${resultLine()}\n`)
      return 0
    }
    const id = await started(w)
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
        lease_until, planned_at, updated_at)
      VALUES (${uuidV7()}, 'acme/shop#1', 'shop', 'Fix it', 'p1', 1, ${QueueStatus.Claimed}, ${id},
        ${T0}, ${T0}, ${T0})`
    await supervise(w.deps, id)
    w.env.set(`SERVICE_RESULT`, `success`)
    w.settle.run = () => Promise.reject(new Error(`database down`))
    await finish(w.deps, id)

    w.settle.run = (run) =>
      settleRun({
        sql,
        github: { ...ghCli(fakeGh().exec), isOpen: () => Promise.resolve(false) },
        now: w.deps.now,
      }, run)
    // Past the lease too, so only the settle can keep the claim from expiring.
    w.clock.at += STOP_TIMEOUT_SEC * 1000
    await settleEndedRuns(w.deps)
    expect(await sql.begin((tx) => expireClaims(tx, w.deps.now()))).toEqual([])
    const [item] = await sql`SELECT status, attempts, reason, last_run_status FROM queue_items`
    expect(item).toEqual({
      status: QueueStatus.Done,
      attempts: 0,
      reason: ANSWER.summary,
      last_run_status: RunStatus.Done,
    })
  })
})
