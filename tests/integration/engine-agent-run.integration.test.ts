import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { OLD_REPO, REPO, RunMode } from "@domain/engine"
import { recordAsk } from "@server/engine-asks/+lib.ts"
import { ghCli, QueueStatus } from "@server/engine-queue/+lib.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import {
  agentRunCli as agentRun,
  RunEventKind,
  RunStatus,
  sendRunPushes,
  start,
  USAGE,
} from "@server/engine-runs/+lib.ts"
import { type Push, type Pusher, PushKind, type PushOutcome } from "@server/engine-pushes/+lib.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * `engine:agent-run` (docs/engine-runs.md) on a real Postgres with every migration applied and a
 * fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it
 * fails when they are missing rather than skipping.
 */

const T0 = new Date(`2026-11-19T03:00:00.000Z`)
const FROM = `spy4x/seed#10`
const TO = `acme/shop#20`
const BLOCKER = {
  id: 7001,
  number: 20,
  state: `open`,
  title: `Build the base first`,
  repository_url: `https://api.github.com/repos/spy4x/shop`,
}

const { withSchema, withFreshSchema } = migratedSchema({ max: 4 })

/** Starts a run over fakes and answers its id. */
async function aRun(sql: postgres.Sql): Promise<string> {
  const deps = fakeEngineDeps(sql, { now: () => T0 })
  const outcome = await start(deps, {
    name: `sample`,
    mode: RunMode.Read,
    model: `haiku`,
    effort: `low`,
    cwd: `/work`,
    account: `personal`,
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
    scan: () => Promise.resolve(true),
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

Deno.test(`check-merge rechecks the running project and target even after the worker starts`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    await sql`UPDATE runs SET issue = 'acme/shop#42' WHERE id = ${id}`
    const check = (...target: string[]) => run(sql, [`check-merge`, ...target], id)
    const missing = { code: 1, body: { success: false, error: `no such project` } }
    const manual = { code: 1, body: { success: false, error: `manual merge required` } }
    const denied = { code: 1, body: { success: false, error: `merge permission not confirmed` } }
    expect(await check()).toEqual(missing)
    await sql`INSERT INTO queue_projects (project, updated_at, manual_only)
              VALUES ('shop', ${T0}, false), ('other-app', ${T0}, true)`
    expect((await check()).code).toBe(0)
    expect((await check(`acme/SHOP`)).code).toBe(0)
    expect(await check(`acme/missing`)).toEqual(missing)
    expect(await check(`acme/Other-App`)).toEqual(manual)
    expect(await check(`one`, `two`)).toEqual(denied)
    await sql`UPDATE queue_projects SET manual_only = true WHERE project = 'shop'`
    expect(await check()).toEqual(manual)
    await sql`UPDATE queue_projects SET project = ${OLD_REPO.split(`/`)[1]}, manual_only = false
              WHERE project = 'shop'`
    await sql`UPDATE runs SET issue = ${REPO + `#42`} WHERE id = ${id}`
    expect((await check(REPO)).code).toBe(0)
    await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = ${T0} WHERE id = ${id}`
    expect(await check()).toEqual(denied)
  })
})

Deno.test(`check-merge hides a failed project query`, async () => {
  await withFreshSchema(async (sql) => {
    const id = await aRun(sql)
    await sql`ALTER TABLE queue_projects RENAME TO unavailable`
    expect(await run(sql, [`check-merge`], id)).toEqual({
      code: 1,
      body: { success: false, error: `merge permission not confirmed` },
    })
  })
})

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
  await withFreshSchema(async (sql) => {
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
      `acme/..#1`,
      `../seed#1`,
      `-spy4x/seed#1`,
      `spy4x/seed#1 --method`,
      `spy4x/seed/issues#1`,
      `${`a`.repeat(40)}/seed#1`,
      `acme/${`a`.repeat(101)}#1`,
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
    fake.restIssues.set(`Acme/Shop#20`, BLOCKER)
    const again = [`link`, `Spy4x/Seed#10`, `--blocked-by`, `Acme/Shop#20`]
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
    const outcome = await run(sql, [`push`, `--good`, `Deploy done`, `seed is on v2`], id)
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

Deno.test(`push --notice asks for a notice push`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    expect((await run(sql, [`push`, `--notice`, `Decided: #10`, `Chose A`], id)).code).toBe(0)
    const pusher = recordingPusher()
    await sendRunPushes({ sql, push: pusher.push, now: () => T0 }, id)
    await sendRunPushes({ sql, push: pusher.push, now: () => T0 }, id)
    expect(pusher.calls).toEqual([
      { push: { kind: PushKind.Notice, title: `Decided: #10`, body: `Chose A` }, runId: id },
    ])
  })
})

Deno.test(`a push the engine did not send is recorded as handled and not tried again`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    expect((await run(sql, [`push`, `--good`, `Title`, `body`], id)).code).toBe(0)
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
      const outcome = await run(sql, [`push`, `--good`, `Title`, `body`], runId)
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
    expect((await run(sql, [`push`, `--good`, `Other`, `body`], other)).code).toBe(0)
    const pusher = recordingPusher()
    await sendRunPushes({ sql, push: pusher.push, now: () => T0 }, mine)
    expect(pusher.calls).toEqual([])
  })
})

const proofs = (sql: postgres.Sql) =>
  sql`SELECT issue, run_id, reason, evidence, applied_at FROM queue_evidence`

let itemNumber = 0

/** Adds a queue item of `status` with `reason`; answers its issue. */
async function item(sql: postgres.Sql, status: QueueStatus, reason: string | null = `Wait`) {
  const issue = `Acme/Shop#${++itemNumber}`
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      waits_on, attempts, planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, 'shop', 'Fix', 'p1', 1, ${status}, ${reason},
      ${[] as string[]}::text[], 0, ${T0}, ${T0})`
  return issue
}

Deno.test(`done outside a run or in an unknown run is refused and stores nothing`, async () => {
  await withSchema(async (sql) => {
    const issue = await item(sql, QueueStatus.Blocked)
    const outside = await run(sql, [`done`, issue, `merged`])
    expect(outside.body).toEqual({
      success: false,
      error: `done works only inside a run (no ENGINE_RUN_ID)`,
    })
    const missing = uuidV7()
    const unknown = await run(sql, [`done`, issue, `merged`], missing)
    expect(unknown.body).toEqual({ success: false, error: `no run ${missing}` })
    expect(await proofs(sql)).toEqual([])
  })
})

Deno.test(`done refuses a bad ref, blank evidence and evidence over 2000 characters, storing nothing`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    const issue = await item(sql, QueueStatus.Blocked)
    for (const args of [[`nope`, `x`], [issue, ` `], [issue, `x`.repeat(2001)]]) {
      const outcome = await run(sql, [`done`, ...args], id)
      expect(outcome.code).toBe(1)
      expect(outcome.body.success).toBe(false)
    }
    expect(await proofs(sql)).toEqual([])
  })
})

Deno.test(`done refuses an issue that is not in the queue, queued or waiting`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    const absent = `acme/shop#999`
    const refs = [
      absent,
      await item(sql, QueueStatus.Queued),
      await item(sql, QueueStatus.Waiting),
    ]
    for (const ref of refs) {
      expect((await run(sql, [`done`, ref, `merged`], id)).body).toEqual({
        success: false,
        error: `${ref} is not blocked`,
      })
    }
    expect(await proofs(sql)).toEqual([])
  })
})

Deno.test(`done on a blocked issue stores the evidence with the item's reason and spelling`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    const issue = await item(sql, QueueStatus.Blocked, `Needs 19`)
    const outcome = await run(sql, [`done`, issue.toLowerCase(), `PR`, `merged`], id)
    expect(outcome).toEqual({
      code: 0,
      body: {
        success: true,
        output: `recorded: ${issue.toLowerCase()} is released at the next tick`,
      },
    })
    expect(await proofs(sql)).toEqual([
      { issue, run_id: id, reason: `Needs 19`, evidence: `PR merged`, applied_at: null },
    ])
  })
})

/** A blocked item held by a run that opened an ask of each of `kinds`; answers its issue. */
async function itemWithAsks(sql: postgres.Sql, kinds: string[], prefix = `run`) {
  const runId = await aRun(sql)
  const issue = await item(sql, QueueStatus.Blocked)
  await sql`UPDATE queue_items SET run_id = ${runId} WHERE issue = ${issue}`
  for (const kind of kinds) {
    if (kind === `injection`) {
      // Legacy rows inserted before injection asks were retired.
      await sql`INSERT INTO asks (id, project, source, kind, question, issue, run_id, options,
          context, created_at)
        VALUES (${uuidV7()}, 'shop', ${`${prefix}:${runId}`}, 'injection', 'Which one?',
          ${issue}, ${runId}, '[]'::jsonb, '', ${T0})`
      continue
    }
    const id = await recordAsk(sql, T0, {
      project: `shop`,
      source: `${prefix}:${runId}`,
      kind,
      question: `Which one?`,
      issue,
      runId,
      options: kind === `decision` ? [{ label: `Wait`, detail: `a week` }] : [],
      context: ``,
    })
    if (!id) throw new Error(`the ${kind} was not recorded`)
  }
  return issue
}

Deno.test(`done is refused, storing nothing, while the item's run waits on the owner's answer`, async () => {
  await withSchema(async (sql) => {
    const recorder = await aRun(sql)
    const issues = [
      await itemWithAsks(sql, [`decision`]),
      // Asked with `engine:ask` inside the run.
      await itemWithAsks(sql, [`decision`], `ask`),
    ]
    for (const issue of issues) {
      expect(await run(sql, [`done`, issue, `merged`], recorder)).toEqual({
        code: 1,
        body: { success: false, error: `${issue} waits on the owner's answer` },
      })
    }
    expect(await proofs(sql)).toEqual([])
  })
})

Deno.test(`done records an item whose run has no ask, an open action, a legacy injection or a closed decision`, async () => {
  await withSchema(async (sql) => {
    const recorder = await aRun(sql)
    const answered = await itemWithAsks(sql, [`decision`, `injection`])
    await sql`UPDATE asks SET closed_at = ${T0}`
    const issues = [
      await itemWithAsks(sql, []),
      await itemWithAsks(sql, [`action`]),
      await itemWithAsks(sql, [`injection`]),
      await itemWithAsks(sql, [`action`, `injection`]),
      answered,
      // It names no run, whatever other runs ask.
      await item(sql, QueueStatus.Blocked),
    ]
    await itemWithAsks(sql, [`decision`])
    for (const issue of issues) {
      expect((await run(sql, [`done`, issue, `merged`], recorder)).code).toBe(0)
    }
    expect((await proofs(sql)).map((row) => row.issue)).toEqual(issues)
  })
})

Deno.test(`done twice for the same block keeps one live row`, async () => {
  await withSchema(async (sql) => {
    const id = await aRun(sql)
    const issue = await item(sql, QueueStatus.Blocked)
    const noReason = await item(sql, QueueStatus.Blocked, null)
    for (const ref of [issue, noReason]) {
      await run(sql, [`done`, ref, `first`], id)
      expect((await run(sql, [`done`, ref, `second`], id)).code).toBe(0)
    }
    expect((await proofs(sql)).map((row) => row.evidence)).toEqual([`first`, `first`])
  })
})

/** `engine:agent-run args` at a chosen timestamp `at`. */
function runAt(sql: postgres.Sql, args: string[], runId: string, at: Date) {
  return agentRun(args, {
    sql,
    env: { get: (name) => name === `ENGINE_RUN_ID` ? runId : undefined },
    github: ghCli(fakeGh().exec),
    now: () => at,
    scan: () => Promise.resolve(true),
  })
}

async function runForIssue(sql: postgres.Sql, issue: string): Promise<string> {
  const id = await aRun(sql)
  await sql`UPDATE runs SET issue = ${issue} WHERE id = ${id}`
  return id
}

const reservationRows = (sql: postgres.Sql) =>
  sql`SELECT run_id, project, branch, path, reserved_at, expires_at, warned_of
        FROM file_reservations ORDER BY reserved_at ASC, id ASC`

Deno.test(`reserve saves nothing when reserve-files is off or the project has no row`, async () => {
  await withSchema(async (sql) => {
    const id = await runForIssue(sql, `acme/shop#1`)
    const unknown = await runAt(sql, [`reserve`, `--branch`, `feat/a`, `src/a.ts`], id, T0)
    expect(unknown).toEqual({
      code: 0,
      body: { success: true, output: `file reservations are off for shop` },
    })
    await sql`INSERT INTO queue_projects (project, updated_at, reserve_files)
              VALUES ('shop', ${T0}, FALSE)`
    const off = await runAt(sql, [`reserve`, `--branch`, `feat/a`, `src/a.ts`], id, T0)
    expect(off).toEqual({
      code: 0,
      body: { success: true, output: `file reservations are off for shop` },
    })
    expect(await reservationRows(sql)).toEqual([])
  })
})

Deno.test(`reserve refuses a finished or missing run`, async () => {
  await withSchema(async (sql) => {
    const id = await runForIssue(sql, `acme/shop#1`)
    await sql`INSERT INTO queue_projects (project, updated_at, reserve_files)
              VALUES ('shop', ${T0}, TRUE)`
    await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = ${T0} WHERE id = ${id}`
    expect(await runAt(sql, [`reserve`, `--branch`, `feat/a`, `src/a.ts`], id, T0)).toEqual({
      code: 1,
      body: { success: false, error: `no running run ${id}` },
    })
    const missing = uuidV7()
    expect(await runAt(sql, [`reserve`, `--branch`, `feat/a`, `src/a.ts`], missing, T0)).toEqual({
      code: 1,
      body: { success: false, error: `no running run ${missing}` },
    })
  })
})

Deno.test(`reserve warns later running leads, ignores expired or finished runs, and handles renewals`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO queue_projects (project, updated_at, reserve_files)
              VALUES ('shop', ${T0}, TRUE)`
    const r1 = await runForIssue(sql, `acme/shop#1`)
    const r2 = await runForIssue(sql, `acme/shop#2`)
    const r3 = await runForIssue(sql, `acme/shop#3`)
    const t1 = new Date(T0.getTime() + 1_000)
    const t2 = new Date(T0.getTime() + 2_000)
    const t3 = new Date(T0.getTime() + 3_000)

    const first = await runAt(
      sql,
      [`reserve`, `--branch`, `feat/1`, `routes/[slug].tsx`, `routes/[slug].tsx`],
      r1,
      T0,
    )
    expect(first).toEqual({
      code: 0,
      body: {
        success: true,
        output: `reserved 1 file on feat/1 until ${
          new Date(T0.getTime() + 7_200_000).toISOString()
        }`,
      },
    })

    const second = await runAt(sql, [`reserve`, `--branch`, `feat/2`, `routes/[slug].tsx`], r2, t1)
    expect(second.code).toBe(0)
    expect((second.body as { output: string }).output).toContain(
      `warning: routes/[slug].tsx is also reserved by acme/shop#1 (branch feat/1)`,
    )

    const third = await runAt(sql, [`reserve`, `--branch`, `feat/3`, `routes/[slug].tsx`], r3, t2)
    const thirdOut = (third.body as { output: string }).output
    expect(thirdOut).toContain(`acme/shop#1 (branch feat/1)`)
    expect(thirdOut).toContain(`acme/shop#2 (branch feat/2)`)

    // First reserver renewing while active keeps reserved_at and gets no warning about later r2/r3.
    const renewActive = await runAt(
      sql,
      [`reserve`, `--branch`, `feat/1b`, `routes/[slug].tsx`],
      r1,
      t3,
    )
    expect((renewActive.body as { output: string }).output).not.toContain(`warning:`)

    const rows = await reservationRows(sql)
    expect(rows.map((r) => [r.run_id, r.project, r.branch, r.warned_of])).toEqual([
      [r1, `shop`, `feat/1b`, null],
      [r2, `shop`, `feat/2`, r1],
      [r3, `shop`, `feat/3`, r1],
    ])
    expect(rows[0].reserved_at).toEqual(T0)
    expect(rows[0].expires_at).toEqual(new Date(t3.getTime() + 7_200_000))

    // Finished run does not warn a new reserver.
    await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = ${t3} WHERE id = ${r1}`
    await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = ${t3} WHERE id = ${r2}`
    const r4 = await runForIssue(sql, `acme/shop#4`)
    const tExpired = new Date(t2.getTime() + 7_200_001)
    const afterDoneAndExpired = await runAt(
      sql,
      [`reserve`, `--branch`, `feat/4`, `routes/[slug].tsx`],
      r4,
      tExpired,
    )
    expect((afterDoneAndExpired.body as { output: string }).output).not.toContain(`warning:`)

    // Renewing an expired reservation after another run took the file resets reserved_at & warns.
    const tLater = new Date(tExpired.getTime() + 1_000)
    const renewExpired = await runAt(
      sql,
      [`reserve`, `--branch`, `feat/3b`, `routes/[slug].tsx`],
      r3,
      tLater,
    )
    expect((renewExpired.body as { output: string }).output).toContain(
      `warning: routes/[slug].tsx is also reserved by acme/shop#4 (branch feat/4)`,
    )
    const [r3Row] = await sql`SELECT reserved_at, warned_of FROM file_reservations
                              WHERE run_id = ${r3} AND path = 'routes/[slug].tsx'`
    expect(r3Row.reserved_at).toEqual(tLater)
    expect(r3Row.warned_of).toBe(r4)
  })
})

Deno.test(`two concurrent reserve calls for the same file produce exactly one warning`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO queue_projects (project, updated_at, reserve_files)
              VALUES ('shop', ${T0}, TRUE)`
    const r1 = await runForIssue(sql, `acme/shop#1`)
    const r2 = await runForIssue(sql, `acme/shop#2`)
    const [a, b] = await Promise.all([
      runAt(sql, [`reserve`, `--branch`, `feat/1`, `src/shared.ts`], r1, T0),
      runAt(sql, [`reserve`, `--branch`, `feat/2`, `src/shared.ts`], r2, T0),
    ])
    expect(a.code).toBe(0)
    expect(b.code).toBe(0)
    const warned = [a, b].filter((r) => (r.body as { output: string }).output.includes(`warning:`))
    expect(warned.length).toBe(1)
  })
})
