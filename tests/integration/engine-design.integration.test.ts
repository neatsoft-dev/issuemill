import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { RunMode } from "@domain/engine"
import { ghCli, QueueStatus, settleRun } from "@server/engine-queue/+lib.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { issue as sampleIssue } from "@server/engine-queue/testing/sample.ts"
import { finish, getRun, RunStatus, start, supervise } from "@server/engine-runs/+lib.ts"
import { fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { fakeRunner } from "@server/engine-runs/testing/fake-runner.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { ANSWER, resultLine } from "@server/engine-runs/testing/sample.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { onAccount } from "./engine-groups.ts"

const T0 = new Date(`2026-11-12T10:00:00.000Z`)
const HOUR = 3_600_000
const ISSUE = `acme/shop#7`
const OPTIONS = [{ label: `Approve`, detail: `build it` }, { label: `Change`, detail: `redo` }]

const { withSchema } = migratedSchema({
  max: 2,
  seed: async (sql) => {
    await onAccount(sql, `shop`, `personal`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
  },
})

/** Finish a lead on a design issue with the supplied structured answer. */
async function lead(sql: postgres.Sql, answer: Record<string, unknown>) {
  const gh = fakeGh()
  const issue = sampleIssue(7, [`design`])
  gh.views.set(ISSUE, {
    ...gh.view(issue, `acme/shop`),
    state: answer.status === `done` ? `CLOSED` : `OPEN`,
  })
  const github = ghCli(gh.exec)
  const files = fakeFiles()
  const clock = { at: T0.getTime() }
  const env = new Map([[`PATH`, `/usr/bin`], [`HOME`, `/home/owner`]])
  const now = () => new Date(clock.at)
  const push = () => Promise.resolve({ sent: false, detail: `` })
  const deps = fakeEngineDeps(sql, {
    runner: fakeRunner(),
    files,
    exec(argv) {
      files.append(
        argv.find((arg) => arg.endsWith(`/events.jsonl`))!,
        `${resultLine({ structured_output: answer })}\n`,
      )
      return Promise.resolve({ success: true, code: 0, stdout: ``, stderr: `` })
    },
    now,
    sleep(ms) {
      clock.at += ms
      return Promise.resolve()
    },
    env: { get: (name) => env.get(name) },
    push,
    settle: (run) => settleRun({ sql, github, now }, run),
  })
  env.set(`SERVICE_RESULT`, `success`)
  const outcome = await start(deps, {
    name: `lead`,
    mode: RunMode.Lead,
    model: `opus`,
    effort: `medium`,
    cwd: `/work`,
    issue: ISSUE,
    deadlineSec: 600,
    budgetMicros: 500_000,
    maxTurns: 3,
    allow: [],
    brief: `x`,
  })
  if (!outcome.body.success) throw new Error(outcome.body.error)
  const { id } = outcome.body.output as { id: string }
  await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed}, run_id = ${id},
      lease_until = ${new Date(clock.at + HOUR)} WHERE issue = ${ISSUE}`
  await supervise(deps, id)
  const finished = await finish(deps, id)
  if (!finished.body.success) throw new Error(finished.body.error)
  return (await getRun(sql, id))!.status
}

const itemOf = async (sql: postgres.Sql) =>
  (await sql`SELECT status, reason, attempts, handoff FROM queue_items WHERE issue = ${ISSUE}`)[0]

async function seedItem(sql: postgres.Sql) {
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
      handoff, attempts, planned_at, updated_at)
    VALUES (${uuidV7()}, ${ISSUE}, 'shop', 'Design', 'p1', 4, ${QueueStatus.Queued}, '{}',
      'old handoff', 0, ${T0}, ${T0})`
}

Deno.test(`#2814 a design stays done despite an unanswered earlier question`, async () => {
  await withSchema(async (sql) => {
    await seedItem(sql)
    const id = uuidV7()
    const at = new Date(T0.getTime() - HOUR)
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
        budget_micros, max_turns, started_at, ended_at, status)
      VALUES (${id}, 'lead', ${RunMode.Lead}, 'opus', 'medium', '/work', ${ISSUE}, 600,
        1000000, 10, ${at}, ${at}, ${RunStatus.Blocked})`
    await sql`INSERT INTO asks (id, project, issue, run_id, source, kind, question, options,
        created_at)
      VALUES (${uuidV7()}, 'shop', ${ISSUE}, ${id}, ${`run:${id}`}, 'decision',
        'Build this layout?', ${sql.json(OPTIONS)}, ${at})`
    expect(await lead(sql, ANSWER)).toBe(RunStatus.Done)
    expect(await itemOf(sql)).toMatchObject({
      status: QueueStatus.Done,
      attempts: 0,
      handoff: null,
    })
  })
})

Deno.test(`a design lead blocked on data loss still asks the owner`, async () => {
  await withSchema(async (sql) => {
    await seedItem(sql)
    const question = `Delete existing customer data?`
    const decision = {
      question,
      options: [{ label: `Keep`, detail: `Preserve records` }, {
        label: `Delete`,
        detail: `Lose records`,
      }],
      context: `This cannot be undone.`,
    }
    expect(await lead(sql, { ...ANSWER, status: `blocked`, decision })).toBe(RunStatus.Blocked)
    expect(await itemOf(sql)).toMatchObject({ status: QueueStatus.Blocked, reason: question })
    const asks = await sql`SELECT question FROM asks WHERE kind = 'decision' AND closed_at IS NULL`
    expect([...asks]).toEqual([{ question }])
  })
})
