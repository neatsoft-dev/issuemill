/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  activeRuns,
  type EngineDeps,
  finish,
  start,
  type StartInput,
  stepFailure,
  stop,
  stopCheck,
  supervise,
  wait,
  watchOnce,
} from "@server/engine-runs/lifecycle.ts"
import { ingest } from "@server/engine-runs/ingest.ts"
import { leadInput } from "@server/engine-queue/starter.ts"
import { RunMode } from "@domain/engine"
import {
  GRACEFUL_STOP_SEC,
  HANDOFF_AT_SEC,
  HANDOFF_MIN_DEADLINE_SEC,
  INGEST_POLL_MS,
  type Run,
  RunEventKind,
  runFiles,
  RunStatus,
  STOP_POLL_MS,
} from "@server/engine-runs/run.ts"
import { handoffText, wrapUpText } from "@server/engine-runs/claude-args.ts"
import { readRunStop, recordStop } from "@server/engine-runs/stop-request.ts"
import {
  addEvent,
  closeRun,
  getRun,
  ingestState,
  runEvents,
  saveIngest,
} from "@server/engine-runs/store.ts"
import { type FakeFiles, fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { type FakeRunner, fakeRunner } from "@server/engine-runs/testing/fake-runner.ts"
import { ANSWER, resultLine, spendLine } from "@server/engine-runs/testing/sample.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The run lifecycle (docs/engine-runs.md) on a real Postgres with every migration applied, with
 * a fake runner, fake files and a fake `claude`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and
 * `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const RUNS_DIR = `/state/runs`
const T0 = new Date(`2026-11-12T10:00:00.000Z`)

const INPUT: StartInput = {
  name: `sample`,
  mode: RunMode.Read,
  model: `haiku`,
  effort: `low`,
  cwd: `/work`,
  deadlineSec: 300,
  budgetMicros: 500_000,
  maxTurns: 3,
  allow: [],
  brief: `Reply with status done and summary 'hello'`,
}

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_runs_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 4,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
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
  env: Map<string, string>
  /** The runs `settle` was called with, and what it does for each. */
  settled: Run[]
  settle: { run: (run: Run) => Promise<void> }
  logged: string[]
}

function world(sql: postgres.Sql): World {
  const runner = fakeRunner()
  const files = fakeFiles()
  const clock = { at: T0.getTime() }
  const env = new Map([[`PATH`, `/usr/bin`], [`HOME`, `/home/owner`], [`DB_PASS`, `secret`]])
  const claude = { run: (_events: string) => 0 }
  const execs: string[][] = []
  const settled: Run[] = []
  const settle = { run: (_run: Run) => Promise.resolve() }
  const logged: string[] = []
  const deps: EngineDeps = {
    sql,
    runner,
    files,
    exec(argv) {
      execs.push(argv)
      const events = argv.find((arg) => arg.endsWith(`/events.jsonl`))!
      const code = claude.run(events)
      return Promise.resolve(
        { success: code === 0, code, stdout: ``, stderr: `` } as RunCommandResult,
      )
    },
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
    self: [`/usr/bin/deno`, `run`, `engine-run.ts`],
    engineEnv: { DB_HOST: `127.0.0.1` },
    push: () => Promise.resolve({ sent: false, detail: `no pushes in these tests` }),
    log: (line) => logged.push(line),
    settle(run) {
      settled.push(run)
      return settle.run(run)
    },
  }
  return { deps, runner, files, clock, claude, execs, env, settled, settle, logged }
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
  deadlineSec = HANDOFF_MIN_DEADLINE_SEC + 1,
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
    expect(w.files.text(runFiles(RUNS_DIR, id).prompt)).toBe(INPUT.brief)
    expect(w.files.modes.get(runFiles(RUNS_DIR, id).dir)).toBe(0o700)

    expect((await supervise(w.deps, id)).code).toBe(0)
    expect(w.execs[0].join(` `)).not.toContain(`DB_PASS`)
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

Deno.test(`the unit and claude get the run id as both ENGINE_RUN_ID and AGENT_RUN_ID`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await started(w)
    expect(w.runner.started[0].env).toMatchObject({ ENGINE_RUN_ID: id, AGENT_RUN_ID: id })
    await supervise(w.deps, id)
    expect(w.execs[0]).toContain(`ENGINE_RUN_ID=${id}`)
    expect(w.execs[0]).toContain(`AGENT_RUN_ID=${id}`)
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
    // Opus 5.5 output at $20 a million: 1000 tokens is $0.02. The same call twice counts once.
    w.files.append(runFiles(RUNS_DIR, id).events, `${spendLine(`msg_1`, 1000)}\n`.repeat(2))
    w.env.set(`SERVICE_RESULT`, `timeout`)
    await finish(w.deps, id)
    const run = (await getRun(sql, id))!
    expect(run.status).toBe(RunStatus.Timeout)
    expect(run.costMicros).toBe(20_000)
    expect(run.result).toBeNull()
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

Deno.test(`a settle that throws for a dead run is logged and the next dead run still closes`, async () => {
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
    expect(w.logged.map((line) => JSON.parse(line)).map((line) => line.message)).toEqual([
      `no database`,
      `no database`,
    ])
    expect((await getRun(sql, first))!.status).toBe(RunStatus.Failed)
    expect((await getRun(sql, second))!.status).toBe(RunStatus.Failed)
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
      at: w.deps.now(),
    })
    expect(stale).toBe(false)
    expect((await ingestState(sql, id))!.offset).toBe(state.offset)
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
      detail: `90 min since launch`,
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
      issue: `spy4x/financy#7`,
      title: `Fix the thing`,
      source: `p1`,
      reason: null,
      handoff: null,
    }
    const id = await started(w, leadInput(item, `The brief.`, `/home/owner`))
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

const LEAD_ISSUE = `spy4x/financy#7`
const LEAD: StartInput = { ...INPUT, mode: RunMode.Lead, issue: LEAD_ISSUE }

const rowsOn = async (sql: postgres.Sql, issue: string) =>
  (await sql<{ id: string }[]>`SELECT id FROM runs WHERE issue = ${issue}`).map((row) => row.id)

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
