/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { RunMode } from "@domain/engine"
import { ghCli } from "@server/engine-queue/github.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { main as agentRun, USAGE } from "@server/engine-runs/agent-run.ts"
import { type EngineDeps, start } from "@server/engine-runs/lifecycle.ts"
import { type Push, PushKind, type PushOutcome } from "@server/engine-pushes/push.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
import { sendRunPushes } from "@server/engine-runs/push-request.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { fakeRunner } from "@server/engine-runs/testing/fake-runner.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * `engine:agent-run` (docs/engine-runs.md) on a real Postgres with every migration applied and a
 * fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it
 * fails when they are missing rather than skipping.
 */

const T0 = new Date(`2026-11-19T03:00:00.000Z`)
const FROM = `spy4x/seed#10`
const TO = `spy4x/financy#20`
const BLOCKER = {
  id: 7001,
  number: 20,
  state: `open`,
  title: `Build the base first`,
  repository_url: `https://api.github.com/repos/spy4x/financy`,
}

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_agent_run_test_${uuidV7().replaceAll(`-`, ``)}`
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

/** Starts a run over fakes and answers its id. */
async function aRun(sql: postgres.Sql): Promise<string> {
  const deps: EngineDeps = {
    sql,
    runner: fakeRunner(),
    files: fakeFiles(),
    exec: () => Promise.reject(new Error(`no claude in these tests`)),
    accountToken: () => Promise.resolve(`fake-token`),
    now: () => T0,
    sleep: () => Promise.resolve(),
    env: { get: () => undefined },
    runsDir: `/state/runs`,
    self: [`/usr/bin/deno`, `run`, `engine-run.ts`],
    engineEnv: {},
    log: () => {},
    settle: () => Promise.resolve(),
    shuttingDown: () => Promise.resolve(false),
    bootedAt: () => Promise.resolve(null),
    binDir: `/repo/infra/bin`,
    docker: () => Promise.resolve({ success: true, code: 0, stdout: ``, stderr: `` }),
    push: () => Promise.reject(new Error(`no push in these tests`)),
  }
  const outcome = await start(deps, {
    name: `sample`,
    mode: RunMode.Read,
    model: `haiku`,
    effort: `low`,
    cwd: `/work`,
    deadlineSec: 300,
    budgetMicros: 500_000,
    maxTurns: 3,
    allow: [],
    brief: `brief`,
  })
  if (!outcome.body.success) throw new Error(outcome.body.error)
  return (outcome.body.output as { id: string }).id
}

/** `engine:agent-run args` with `ENGINE_RUN_ID` set to `runId`, over the fake `gh`. */
function run(sql: postgres.Sql, args: string[], runId?: string, fake: FakeGh = fakeGh()) {
  return agentRun(args, {
    sql,
    env: { get: (name) => name === `ENGINE_RUN_ID` ? runId : undefined },
    github: ghCli(fake.exec),
    now: () => T0,
  })
}

const notes = (sql: postgres.Sql) =>
  sql`SELECT run_id, kind, detail FROM run_events WHERE kind = ${RunEventKind.Note}`
const activity = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT activity FROM runs WHERE id = ${id}`)[0].activity
const links = (sql: postgres.Sql) =>
  sql`SELECT from_issue, to_issue, kind, open, title, at FROM issue_links`

/** A fake `gh` that knows the blocker. */
function github(): FakeGh {
  const fake = fakeGh()
  fake.restIssues.set(TO, BLOCKER)
  return fake
}

const posts = (fake: FakeGh) => fake.calls.filter((call) => call.includes(`POST`))

Deno.test(`note outside a run is refused and writes nothing`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    const outcome = await run(sql, [`note`, `hello`])
    expect(outcome.code).toBe(1)
    expect(outcome.body).toEqual({
      success: false,
      error: `note works only inside a run (no ENGINE_RUN_ID)`,
    })
    expect(await notes(sql)).toEqual([])
    expect(await activity(sql, id)).toBeNull()
  })
})

Deno.test(`note with a malformed run id is refused`, async () => {
  await withSchema(async (sql) => {
    const outcome = await run(sql, [`note`, `hello`], `not-a-run'; DROP TABLE runs; --`)
    expect(outcome.code).toBe(1)
    expect(outcome.body).toEqual({
      success: false,
      error: `note works only inside a run (no ENGINE_RUN_ID)`,
    })
    expect(await notes(sql)).toEqual([])
  })
})

Deno.test(`note with a valid id that names no run is refused, without a crash`, async () => {
  await withSchema(async (sql) => {
    const missing = uuidV7()
    const outcome = await run(sql, [`note`, `hello`], missing)
    expect(outcome.code).toBe(1)
    expect(outcome.body).toEqual({ success: false, error: `no run ${missing}` })
    expect(await notes(sql)).toEqual([])
  })
})

Deno.test(`an empty note or one of spaces is refused`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    for (const words of [[], [``], [` `, `  `], [`\n\t`]]) {
      const outcome = await run(sql, [`note`, ...words], id)
      expect(outcome.code).toBe(1)
      expect(outcome.body).toEqual({ success: false, error: `empty note` })
    }
    expect(await notes(sql)).toEqual([])
    expect(await activity(sql, id)).toBeNull()
  })
})

Deno.test(`a note of 600 characters keeps 500 in the event and 300 in the activity`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    expect((await run(sql, [`note`, `x`.repeat(600)], id)).code).toBe(0)
    const [event] = await notes(sql)
    expect(event.detail).toBe(`x`.repeat(500))
    expect(await activity(sql, id)).toBe(`x`.repeat(300))
  })
})

Deno.test(`a note adds a Note event to the run and becomes its activity`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    const outcome = await run(sql, [`note`, `merged`, `the`, `PR`], id)
    expect(outcome).toEqual({ code: 0, body: { success: true, output: `noted` } })
    expect(await notes(sql)).toEqual([
      { run_id: id, kind: RunEventKind.Note, detail: `merged the PR` },
    ])
    expect(await activity(sql, id)).toBe(`merged the PR`)
  })
})

Deno.test(`a note accepts the run id in capitals, which names the same run`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    expect((await run(sql, [`note`, `hello`], id.toUpperCase())).code).toBe(0)
    expect(await activity(sql, id)).toBe(`hello`)
  })
})

Deno.test(`link refuses a bad reference on either side before any gh call`, async () => {
  await withSchema(async (sql) => {
    const bad = [
      ``,
      `spy4x/seed`,
      `spy4x/seed#0`,
      `spy4x/seed#01`,
      `spy4x/seed#12345678901`,
      `spy4x/..#1`,
      `../seed#1`,
      `-spy4x/seed#1`,
      `spy4x/seed#1 --method`,
      `spy4x/seed/issues#1`,
      `${`a`.repeat(40)}/seed#1`,
      `spy4x/${`a`.repeat(101)}#1`,
    ]
    const fake = github()
    for (const ref of bad) {
      for (const args of [[ref, `--blocked-by`, TO], [FROM, `--blocked-by`, ref]]) {
        const outcome = await run(sql, [`link`, ...args], undefined, fake)
        expect(outcome.code).toBe(1)
        expect(outcome.body).toEqual({
          success: false,
          error: `link needs two different issues\n${USAGE}`,
        })
      }
    }
    expect(fake.calls).toEqual([])
    expect(await links(sql)).toEqual([])
  })
})

Deno.test(`link refuses an issue blocked by itself, in any letter case, before any gh call`, async () => {
  await withSchema(async (sql) => {
    const fake = github()
    const outcome = await run(sql, [`link`, FROM, `--blocked-by`, `SPY4X/Seed#10`], undefined, fake)
    expect(outcome.code).toBe(1)
    expect(fake.calls).toEqual([])
  })
})

Deno.test(`link --related and any other shape get the usage refusal, with no gh call`, async () => {
  await withSchema(async (sql) => {
    const fake = github()
    const shapes = [
      [FROM, `--related`, TO],
      [FROM],
      [FROM, `--blocked-by`],
      [`--blocked-by`, TO, FROM],
      [FROM, `--blocked-by`, TO, `--related`, TO],
    ]
    for (const shape of shapes) {
      const outcome = await run(sql, [`link`, ...shape], undefined, fake)
      expect(outcome.code).toBe(1)
      expect(outcome.body).toMatchObject({ success: false, error: expect.stringContaining(USAGE) })
    }
    expect(fake.calls).toEqual([])
    expect(await links(sql)).toEqual([])
  })
})

Deno.test(`link posts a missing link once and records it`, async () => {
  await withSchema(async (sql) => {
    const fake = github()
    const outcome = await run(sql, [`link`, FROM, `--blocked-by`, TO], undefined, fake)
    expect(outcome).toEqual({
      code: 0,
      body: { success: true, output: `${FROM} is blocked by ${TO}` },
    })
    expect(posts(fake)).toEqual([[
      `gh`,
      `api`,
      `--method`,
      `POST`,
      `repos/spy4x/seed/issues/10/dependencies/blocked_by`,
      `-F`,
      `issue_id=7001`,
    ]])
    expect(await links(sql)).toEqual([{
      from_issue: FROM,
      to_issue: TO,
      kind: `blocked_by`,
      open: true,
      title: BLOCKER.title,
      at: T0,
    }])
  })
})

Deno.test(`link does not post a link GitHub already has, and still records it`, async () => {
  await withSchema(async (sql) => {
    const fake = github()
    fake.blockedBy.set(FROM, [BLOCKER])
    expect((await run(sql, [`link`, FROM, `--blocked-by`, TO], undefined, fake)).code).toBe(0)
    expect(posts(fake)).toEqual([])
    expect((await links(sql)).map((row) => row.to_issue)).toEqual([TO])
  })
})

Deno.test(`link run twice posts once, keeps one row and updates it`, async () => {
  await withSchema(async (sql) => {
    const fake = github()
    await run(sql, [`link`, FROM, `--blocked-by`, TO], undefined, fake)
    fake.restIssues.set(TO, { ...BLOCKER, state: `closed`, title: `Renamed` })
    expect((await run(sql, [`link`, FROM, `--blocked-by`, TO], undefined, fake)).code).toBe(0)
    expect(posts(fake).length).toBe(1)
    expect(await links(sql)).toMatchObject([{ open: false, title: `Renamed` }])
  })
})

Deno.test(`link in another letter case updates the same row`, async () => {
  await withSchema(async (sql) => {
    const fake = github()
    await run(sql, [`link`, FROM, `--blocked-by`, TO], undefined, fake)
    fake.restIssues.set(`Spy4x/Financy#20`, BLOCKER)
    const again = [`link`, `Spy4x/Seed#10`, `--blocked-by`, `Spy4x/Financy#20`]
    expect((await run(sql, again, undefined, fake)).code).toBe(0)
    expect((await links(sql)).length).toBe(1)
  })
})

Deno.test(`link reports a failed gh read as a failed link and records nothing`, async () => {
  await withSchema(async (sql) => {
    const fake = github()
    fake.failing.add(TO)
    const outcome = await run(sql, [`link`, FROM, `--blocked-by`, TO], undefined, fake)
    expect(outcome.code).toBe(1)
    expect(outcome.body).toMatchObject({
      success: false,
      error: expect.stringMatching(/^link failed: gh api /),
    })
    expect(posts(fake)).toEqual([])
    expect(await links(sql)).toEqual([])
  })
})

Deno.test(`link reports a refused post as a failed link and records nothing`, async () => {
  await withSchema(async (sql) => {
    const fake = github()
    fake.refused.add(`link ${FROM}`)
    const outcome = await run(sql, [`link`, FROM, `--blocked-by`, TO], undefined, fake)
    expect(outcome.code).toBe(1)
    expect(outcome.body).toMatchObject({
      success: false,
      error: expect.stringContaining(`link failed: gh api --method failed: GitHub refused`),
    })
    expect(await links(sql)).toEqual([])
  })
})

Deno.test(`lesson records a lesson that names the run`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    const args = [`lesson`, `--kind`, `slow-ci`, `--minutes`, `12`, `CI`, `took`, `long`]
    const outcome = await run(sql, args, id)
    expect(outcome.code).toBe(0)
    expect(await sql`SELECT run_id, kind, minutes, detail FROM lessons`).toEqual([
      { run_id: id, kind: `slow-ci`, minutes: 12, detail: `CI took long` },
    ])
  })
})

Deno.test(`lesson answers the lesson command's own exit code for a refusal`, async () => {
  await withSchema(async (sql) => {
    const outcome = await run(sql, [`lesson`, `--kind`, `Not A Slug`, `detail`])
    expect(outcome.code).toBe(2)
    expect(await sql`SELECT id FROM lessons`).toEqual([])
  })
})

Deno.test(`an unknown or missing subcommand gets the usage refusal`, async () => {
  await withSchema(async (sql) => {
    for (const args of [[`pull`, `hello`], [], [`NOTE`, `hello`]]) {
      const outcome = await run(sql, args)
      expect(outcome.code).toBe(1)
      expect(outcome.body).toEqual({ success: false, error: `unknown command\n${USAGE}` })
    }
  })
})

/** A pusher that records each push it is given and answers `outcome`. */
function recordingPusher(outcome: PushOutcome = { sent: true, detail: `sent to the test topic` }) {
  const calls: { push: Push; runId: string | null }[] = []
  const push: Pusher = (push, runId) => {
    calls.push({ push, runId })
    return Promise.resolve(outcome)
  }
  return { calls, push }
}

const pushEvents = (sql: postgres.Sql) =>
  sql`SELECT kind, detail FROM run_events
    WHERE kind IN (${RunEventKind.PushRequest}, ${RunEventKind.PushSent}) ORDER BY id`

Deno.test(`push records a request the run's supervisor sends once, about that run`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    const outcome = await run(sql, [`push`, `Deploy done`, `seed is on v2`], id)
    expect(outcome).toEqual({
      code: 0,
      body: { success: true, output: `asked: the run's supervisor sends it` },
    })
    const pusher = recordingPusher()
    await sendRunPushes({ sql, push: pusher.push, now: () => T0 }, id)
    await sendRunPushes({ sql, push: pusher.push, now: () => T0 }, id)
    expect(pusher.calls).toEqual([
      { push: { kind: PushKind.Good, title: `Deploy done`, body: `seed is on v2` }, runId: id },
    ])
    const [request] = await sql`SELECT id FROM run_events WHERE kind = ${RunEventKind.PushRequest}`
    expect((await pushEvents(sql)).map((event) => event.kind)).toEqual([
      RunEventKind.PushRequest,
      RunEventKind.PushSent,
    ])
    expect((await pushEvents(sql))[1].detail).toBe(`${request.id} sent to the test topic`)
  })
})

Deno.test(`push --urgent asks for an urgent push`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    expect((await run(sql, [`push`, `--urgent`, `seed: alert`, `CI is red`], id)).code).toBe(0)
    const pusher = recordingPusher()
    await sendRunPushes({ sql, push: pusher.push, now: () => T0 }, id)
    expect(pusher.calls.map((call) => call.push.kind)).toEqual([PushKind.Urgent])
  })
})

Deno.test(`a push the engine did not send is recorded as handled and not tried again`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    expect((await run(sql, [`push`, `Title`, `body`], id)).code).toBe(0)
    const held = recordingPusher({ sent: false, detail: `held: 3 good-news pushes went out today` })
    await sendRunPushes({ sql, push: held.push, now: () => T0 }, id)
    await sendRunPushes({ sql, push: held.push, now: () => T0 }, id)
    expect(held.calls.length).toBe(1)
    const [, sent] = await pushEvents(sql)
    expect(sent.detail).toMatch(/ held: 3 good-news pushes went out today$/)
  })
})

Deno.test(`push for a run that ended or names no run is refused and writes nothing`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = ${T0} WHERE id = ${id}`
    const missing = uuidV7()
    for (const runId of [id, missing]) {
      const outcome = await run(sql, [`push`, `Title`, `body`], runId)
      expect(outcome).toEqual({
        code: 1,
        body: { success: false, error: `no running run ${runId}` },
      })
    }
    expect(await pushEvents(sql)).toEqual([])
  })
})

Deno.test(`a run's supervisor sends only its own run's pushes`, async () => {
  await withSchema(async (sql) => {
    const mine = await aRun(sql)
    const other = await aRun(sql)
    expect((await run(sql, [`push`, `Other`, `body`], other)).code).toBe(0)
    const pusher = recordingPusher()
    await sendRunPushes({ sql, push: pusher.push, now: () => T0 }, mine)
    expect(pusher.calls).toEqual([])
  })
})
