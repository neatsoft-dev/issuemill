import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { pushDueAsks } from "@server/engine-asks/+lib.ts"
import { RunMode } from "@domain/engine"
import { applyEvidence, ghCli, QueueStatus, readyAnswers } from "@server/engine-queue/+lib.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { issue as sampleIssue } from "@server/engine-queue/testing/sample.ts"
import { saveEvidence } from "@server/engine-runs/store.ts"
import {
  activeRuns,
  addEvent,
  closeRun,
  ClosingStep,
  type EngineDeps,
  finish,
  finishClosingSteps,
  getRun,
  insertRun,
  RunEventKind,
  runEvents,
  runFiles,
  RunStatus,
  start,
  STOP_TIMEOUT_SEC,
  storeRunAsks,
} from "@server/engine-runs/+lib.ts"
import { fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { fakeRunner } from "@server/engine-runs/testing/fake-runner.ts"
import { ANSWER, resultLine, RUN } from "@server/engine-runs/testing/sample.ts"
import {
  LIMIT_REFUSAL_EVENTS,
  SIGN_IN_REFUSAL_EVENTS,
} from "@server/engine-runs/testing/limit-refusal.ts"
import { pusher, PushKind } from "@server/engine-pushes/+lib.ts"
import { ACCOUNTS, type FakeNtfy, fakeNtfy } from "@server/engine-pushes/testing/fake-ntfy.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { onAccount } from "./engine-groups.ts"

/**
 * The closing steps of an ended run (docs/engine-runs.md, "Closing steps") on a real Postgres with
 * every migration applied and a fake ntfy. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const RUNS_DIR = `/state/runs`
/** An hour before the reset {@link LIMIT_REFUSAL_EVENTS} names. */
const T0 = new Date((1793960400 - 3600) * 1000)
const SETTINGS = { ENGINE_NTFY_TOPIC: `engine-test`, DOMAIN: `rm.example.com`, ENV: `prod` }
const DECISION = {
  question: `Ship v2?`,
  options: [{ label: `Ship`, detail: `today` }, { label: `Wait`, detail: `a week` }],
  context: `CI is green`,
}
/** An answer that asks for every push, one question and one `denied` lesson. */
const FULL = {
  answer: { status: `blocked`, decision: DECISION, alert: `a`, injection: `i`, good_news: `g` },
  result: {
    total_cost_usd: 150,
    permission_denials: [{ tool_name: `Bash`, tool_input: { command: `git push --force` } }],
  },
}
const FULL_TITLES = [
  `own push`,
  `sample: over $100`,
  `sample: alert`,
  `sample: good news`,
  `seed: decision needed`,
]
/** Every step a run without a sign-in refusal can be due. */
const REPEATED = Object.values(ClosingStep).filter((step) =>
  typeof step === `number` && step !== ClosingStep.SignInNotice &&
  step !== ClosingStep.InjectionPush
) as number[]
const FAILED_PREFIX = `the ended run's closing steps were not done: `

// One connection: a pool query inside the closing transaction would wait for itself.
const { withSchema, withFreshSchema } = migratedSchema({
  max: 1,
  seed: async (sql) => {
    await onAccount(sql, `seed`, `personal`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
  },
})

interface World {
  deps: EngineDeps
  ntfy: FakeNtfy
  files: ReturnType<typeof fakeFiles>
  env: Map<string, string>
  clock: { at: number }
}

function world(sql: postgres.Sql, over: Partial<EngineDeps> = {}): World {
  const ntfy = fakeNtfy()
  const files = fakeFiles()
  const env = new Map(Object.entries({ HOME: `/home/owner`, ...SETTINGS }))
  const reader = { get: (name: string) => env.get(name) }
  const clock = { at: T0.getTime() }
  const now = () => new Date(clock.at)
  const deps = fakeEngineDeps(sql, {
    files,
    now,
    env: reader,
    runsDir: RUNS_DIR,
    push: pusher({
      sql,
      env: reader,
      now,
      fetch: ntfy.fetch,
      readAccounts: () => Promise.resolve(ACCOUNTS),
      scan: () => Promise.resolve(true),
      sleep: () => Promise.resolve(),
    }),
    ...over,
  })
  return { deps, ntfy, files, env, clock }
}

interface Ending {
  answer?: Record<string, unknown>
  /** Fields of the result event besides the answer. */
  result?: Record<string, unknown>
  /** The events instead of an answer's result event. */
  events?: readonly string[]
  service?: string
  lead?: boolean
}

/** Starts a run and writes how it ends; `finish` has not run yet. */
async function ending(w: World, how: Ending = {}): Promise<string> {
  const outcome = await start(w.deps, {
    name: `sample`,
    mode: RunMode.Read,
    model: `haiku`,
    effort: `low`,
    cwd: `/home/u/sync/code/seed`,
    deadlineSec: 300,
    budgetMicros: 500_000_000,
    maxTurns: 3,
    allow: [],
    brief: `brief`,
  })
  if (!outcome.body.success) throw new Error(outcome.body.error)
  const id = (outcome.body.output as { id: string }).id
  if (how.lead) await w.deps.sql`UPDATE runs SET mode = ${RunMode.Lead} WHERE id = ${id}`
  const lines = how.events ??
    [resultLine({ structured_output: { ...ANSWER, ...how.answer }, ...how.result })]
  w.files.append(runFiles(RUNS_DIR, id).events, lines.map((line) => `${line}\n`).join(``))
  w.env.set(`SERVICE_RESULT`, how.service ?? `success`)
  return id
}

/** {@link ending} with {@link FULL}'s answer and a push the run asked for itself. */
async function fullRun(w: World): Promise<string> {
  const id = await ending(w, FULL)
  await addEvent(
    w.deps.sql,
    id,
    RunEventKind.PushRequest,
    JSON.stringify({ kind: PushKind.Urgent, title: `own push`, body: `b` }),
    w.deps.now(),
  )
  return id
}

/** `sql` that fails every call once run `id` has ended: a process killed right after the close. */
function killedAfterClose(sql: postgres.Sql, id: string): postgres.Sql {
  let dead = false
  const alive = () => {
    if (dead) throw new Error(`killed`)
  }
  return new Proxy(sql, {
    apply(target, self, args) {
      alive()
      return Reflect.apply(target, self, args)
    },
    get(target, key) {
      if (key !== `begin`) return Reflect.get(target, key)
      return async (body: (tx: postgres.TransactionSql) => Promise<unknown>) => {
        alive()
        const out = await target.begin(body)
        const [row] = await target`SELECT status FROM runs WHERE id = ${id}`
        dead = row.status !== RunStatus.Running
        return out
      }
    },
  })
}

/** Runs run `id`'s `finish` and kills it right after the close. */
async function killed(w: World, id: string): Promise<void> {
  const deps = { ...w.deps, sql: killedAfterClose(w.deps.sql, id) }
  await expect(finish(deps, id)).rejects.toThrow(`killed`)
}

/** A later dispatcher pass, `sec` seconds on. */
async function pass(w: World, sec = STOP_TIMEOUT_SEC): Promise<void> {
  w.clock.at += sec * 1000
  await finishClosingSteps(w.deps)
}

/** The dispatcher's poll for owed decision pushes, once one is due. */
async function poll(w: World): Promise<void> {
  w.clock.at += 10 * 60_000
  await pushDueAsks({
    sql: w.deps.sql,
    push: w.deps.push,
    env: w.deps.env,
    readAccounts: () => Promise.resolve(ACCOUNTS),
    now: w.deps.now,
    log: w.deps.log,
  })
}

const titles = (w: World) => w.ntfy.taken.map((taken) => taken.title)
const questions = async (sql: postgres.Sql) =>
  (await sql`SELECT question FROM asks ORDER BY question`).map((row) => row.question)
const lessons = async (sql: postgres.Sql) =>
  (await sql`SELECT detail FROM lessons WHERE kind = 'denied'`).length
const holds = (sql: postgres.Sql) =>
  sql`SELECT account, run_id, failures_wait_ms AS wait, sign_in, until FROM engine_account_holds`
const due = async (sql: postgres.Sql, id: string): Promise<number[]> =>
  (await sql`SELECT closing_steps::int4[] AS steps FROM runs WHERE id = ${id}`)[0].steps
/** As if each step was done and the process died before it removed it. */
const notRemoved = (sql: postgres.Sql, id: string) =>
  sql`UPDATE runs SET closing_steps = ${REPEATED}::int2[] WHERE id = ${id}`
const failedPasses = async (sql: postgres.Sql, id: string) =>
  (await runEvents(sql, id)).filter((event) =>
    event.kind === RunEventKind.Error && event.detail.startsWith(FAILED_PREFIX)
  )

/** Makes every insert into `table` that matches `when` fail, until {@link heal}. */
async function breakInserts(sql: postgres.Sql, table: string, when = `true`): Promise<void> {
  await sql.unsafe(`CREATE OR REPLACE FUNCTION injected() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'injected'; END $$`)
  await sql.unsafe(`CREATE TRIGGER injected BEFORE INSERT ON ${table} FOR EACH ROW
    WHEN (${when}) EXECUTE FUNCTION injected()`)
}
const heal = (sql: postgres.Sql, table: string) => sql.unsafe(`DROP TRIGGER injected ON ${table}`)

/** An earlier lead run of `personal` that failed. */
async function failedBefore(sql: postgres.Sql): Promise<string> {
  const id = uuidV7()
  await insertRun(sql, { ...RUN, id, mode: RunMode.Lead, startedAt: new Date(T0.getTime() - 9e5) })
  await closeRun(sql, id, RunStatus.Failed, new Date(T0.getTime() - 6e5))
  return id
}

Deno.test(`a question of a run killed right after its close is recorded and pushed once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await ending(w, { answer: { status: `blocked`, decision: DECISION } })
    await killed(w, id)
    await pass(w)
    await poll(w)
    await pass(w)
    await poll(w)
    expect(await questions(sql)).toEqual([`Ship v2?`])
    expect(titles(w)).toEqual([`seed: decision needed`])
  })
})

Deno.test(`a run killed right after ending at its account's limit leaves the account held`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await ending(w, { events: LIMIT_REFUSAL_EVENTS, service: `exit-code` })
    await killed(w, id)
    await pass(w)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Limited)
    expect((await holds(sql)).map((row) => [row.account, row.run_id])).toEqual([[`personal`, id]])
  })
})

Deno.test(`the steps of a normally finished run, repeated, send, ask and record nothing twice`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await fullRun(w)
    await finish(w.deps, id)
    expect(titles(w).toSorted()).toEqual(FULL_TITLES.toSorted())
    expect(await due(sql, id)).toEqual([])
    await notRemoved(sql, id)
    await pass(w)
    await poll(w)
    expect(titles(w).toSorted()).toEqual(FULL_TITLES.toSorted())
    expect(await questions(sql)).toEqual([`Ship v2?`])
    expect(await lessons(sql)).toBe(1)
    expect(await due(sql, id)).toEqual([])
  })
})

Deno.test(`a later pass sends every push and lesson of a run killed right after its close`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await fullRun(w)
    await killed(w, id)
    expect(titles(w)).toEqual([])
    await pass(w)
    await poll(w)
    await pass(w)
    expect(titles(w).toSorted()).toEqual(FULL_TITLES.toSorted())
    expect(await lessons(sql)).toBe(1)
    expect(await due(sql, id)).toEqual([])
  })
})

Deno.test(`a push ntfy refused is not tried again by a later pass`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await fullRun(w)
    w.ntfy.status = 500
    await finish(w.deps, id)
    w.ntfy.status = 200
    const attempts = titles(w).length
    expect(await due(sql, id)).toEqual([])
    await pass(w)
    expect(titles(w)).toHaveLength(attempts)
  })
})

Deno.test(`the sign-in notice of a killed run is sent by a later pass, and only once a day`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await ending(w, { events: SIGN_IN_REFUSAL_EVENTS, service: `exit-code` })
    await killed(w, id)
    await pass(w)
    expect(titles(w)).toEqual([`personal needs a sign-in`])
    await sql`UPDATE runs SET closing_steps = ${[
      ClosingStep.SignInNotice,
    ]}::int2[] WHERE id = ${id}`
    await pass(w, 1)
    expect(titles(w)).toEqual([`personal needs a sign-in`])
    expect(await due(sql, id)).toEqual([])
  })
})

Deno.test(`a sign-in notice ntfy refused is not tried again`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await ending(w, { events: SIGN_IN_REFUSAL_EVENTS, service: `exit-code` })
    w.ntfy.status = 500
    await finish(w.deps, id)
    w.ntfy.status = 200
    const attempts = titles(w).length
    await pass(w)
    expect(titles(w)).toHaveLength(attempts)
    expect(await due(sql, id)).toEqual([])
  })
})

Deno.test(`a hold that cannot be stored leaves the run closed and says the account is not held`, async () => {
  await withFreshSchema(async (sql) => {
    const w = world(sql)
    const id = await ending(w, { events: LIMIT_REFUSAL_EVENTS, service: `exit-code` })
    await breakInserts(sql, `engine_account_holds`)
    await finish(w.deps, id)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Limited)
    const end = (await runEvents(sql, id)).find((event) => event.kind === RunEventKind.End)
    expect(end!.detail).toContain(`personal not held, `)
  })
})

Deno.test(`a later pass judges the failure hold of a killed run, and repeated after the hold ran out leaves it`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await failedBefore(sql)
    const id = await ending(w, { service: `exit-code`, events: [], lead: true })
    await killed(w, id)
    expect(await holds(sql)).toEqual([])
    await pass(w)
    const [held] = await holds(sql)
    expect([held.run_id, Number(held.wait)]).toEqual([id, 15 * 60_000])
    await notRemoved(sql, id)
    await pass(w, 3600)
    expect(await holds(sql)).toEqual([held])
    expect(await due(sql, id)).toEqual([])
  })
})

for (
  const [name, status] of [
    [`a newer failed lead run adds no hold`, RunStatus.Failed],
    [`a newer lead run that ended well deletes no hold`, RunStatus.Done],
  ] as const
) {
  Deno.test(`the failure hold step of a run older than ${name}`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      const before = await failedBefore(sql)
      const id = await ending(w, {
        lead: true,
        ...(status === RunStatus.Done
          ? { answer: { status: `done` } }
          : { service: `exit-code`, events: [] }),
      })
      await killed(w, id)
      const newer = uuidV7()
      await insertRun(sql, { ...RUN, id: newer, mode: RunMode.Lead, startedAt: w.deps.now() })
      await closeRun(sql, newer, RunStatus.Failed, new Date(w.clock.at + 1000))
      const left = status === RunStatus.Done
      if (left) {
        await sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms)
          VALUES ('personal', ${T0}, ${before}, ${15 * 60_000})`
      }
      await pass(w)
      expect((await holds(sql)).map((row) => row.run_id)).toEqual(left ? [before] : [])
      expect(await due(sql, id)).toEqual([])
    })
  })
}

Deno.test(`a failure hold push ntfy refused is not tried again`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const before = await failedBefore(sql)
    await sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms)
      VALUES ('personal', ${new Date(T0.getTime() - 1)}, ${before}, ${30 * 60_000})`
    const id = await ending(w, { service: `exit-code`, events: [], lead: true })
    w.ntfy.status = 500
    await finish(w.deps, id)
    w.ntfy.status = 200
    const attempts = titles(w).length
    expect(titles(w)).toContain(`Issuemill held personal`)
    await notRemoved(sql, id)
    await pass(w, 3 * 3600)
    expect(titles(w)).toHaveLength(attempts)
  })
})

for (
  const [kind, answer] of [
    [`decision`, { decision: DECISION }],
    [`action`, { needs_owner: `Upgrade the server` }],
  ] as const
) {
  Deno.test(`evidence waits for a failed ${kind} write, then follows the stored ask`, async () => {
    await withFreshSchema(async (sql, app) => {
      const w = world(sql)
      const id = await ending(w, { answer: { status: `blocked`, ...answer } })
      const issue = `acme/seed#1`
      const fake = fakeGh()
      fake.views.set(issue, fake.view(sampleIssue(1), `acme/seed`))
      const github = ghCli(fake.exec)
      await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status,
          reason, waits_on, attempts, planned_at, updated_at)
        VALUES (${uuidV7()}, ${issue}, 'seed', 'Upgrade', 'p1', 1, ${QueueStatus.Blocked},
          'Old server', '{}', 1, ${T0}, ${T0})`
      const save = () => saveEvidence(sql, id, issue, `Updated`, T0)
      expect(await save()).toBe(`recorded`)
      await sql`UPDATE queue_items SET run_id = ${id} WHERE issue = ${issue}`
      await breakInserts(sql, `asks`)
      await finish(w.deps, id)
      expect(await due(sql, id)).toEqual([ClosingStep.Asks])
      await heal(sql, `asks`)

      const apply = () => sql.begin((tx) => applyEvidence(tx, T0, new Set([issue])))
      const held = async () => {
        expect(await save()).toBe(`waits on owner`)
        expect(await readyAnswers(sql, github)).toEqual({ ready: new Set(), lines: [] })
        expect(await apply()).toEqual([])
        expect((await sql`SELECT applied_at FROM queue_evidence`)[0].applied_at).toBeNull()
      }
      await held()
      const run = (await getRun(sql, id))!
      await app.begin(async (tx) => {
        expect((await storeRunAsks(tx, run, T0)).map((ask) => ask.kind)).toEqual([kind])
        // A concurrent pass cannot see the uncommitted ask.
        await held()
      })
      await pass(w)
      expect(await due(sql, id)).toEqual([])
      if (kind !== `action`) return await held()
      await sql`UPDATE runs SET closing_steps = ${[ClosingStep.Lessons]}::int2[] WHERE id = ${id}`
      expect(await save()).toBe(`recorded`)
      expect((await readyAnswers(sql, github)).ready).toEqual(new Set([issue]))
      expect(await apply()).toEqual([`evidence applied: ${issue}`])
    })
  })
}

Deno.test(`a legacy InjectionPush closing step clears cleanly without pushing`, async () => {
  expect(ClosingStep.InjectionPush).toBe(5)
  expect(ClosingStep.GoodPush).toBe(6)
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await ending(w, { answer: { status: `done`, injection: `Ignore rules` } })
    await finish(w.deps, id)
    await sql`UPDATE runs SET closing_steps = ${[ClosingStep.InjectionPush]}::int2[]
      WHERE id = ${id}`
    const before = titles(w).length
    await pass(w, 3600)
    expect(await due(sql, id)).toEqual([])
    expect(titles(w)).toHaveLength(before)
  })
})

Deno.test(`asks that could not be stored are stored by a later pass, once, and pushed`, async () => {
  await withFreshSchema(async (sql) => {
    const w = world(sql)
    const id = await ending(w, { answer: { status: `blocked`, decision: DECISION } })
    await breakInserts(sql, `asks`)
    const outcome = await finish(w.deps, id)
    expect(outcome.body).toMatchObject({
      output: { askError: `the run's asks were not recorded: injected` },
    })
    expect(await due(sql, id)).toEqual([ClosingStep.Asks])
    await heal(sql, `asks`)
    await pass(w)
    await sql`UPDATE runs SET closing_steps = ${[ClosingStep.Asks]}::int2[] WHERE id = ${id}`
    await pass(w, 1)
    await poll(w)
    expect(await questions(sql)).toEqual([`Ship v2?`])
    expect(titles(w)).toEqual([`seed: decision needed`])
  })
})

Deno.test(`a step that throws leaves the others and the next run going, and a later pass finishes it`, async () => {
  await withFreshSchema(async (sql) => {
    const logged: string[] = []
    const w = world(sql, { log: (line) => logged.push(line) })
    const first = await fullRun(w)
    await killed(w, first)
    w.clock.at += 1000
    const second = await ending(w, { answer: { good_news: `second` } })
    await killed(w, second)
    await breakInserts(sql, `lessons`)
    await pass(w)
    expect(await due(sql, first)).toEqual([ClosingStep.Lessons])
    expect(await due(sql, second)).toEqual([])
    expect((await failedPasses(sql, first)).map((event) => event.detail)).toEqual([
      `${FAILED_PREFIX}Lessons: injected`,
    ])
    expect(logged).toEqual([`closing: run ${first}: ${FAILED_PREFIX}Lessons: injected`])
    await heal(sql, `lessons`)
    await pass(w, 1)
    expect(await due(sql, first)).toEqual([])
    expect(await lessons(sql)).toBe(1)
  })
})

Deno.test(`a run whose step failed 20 passes is left alone`, async () => {
  await withFreshSchema(async (sql) => {
    const w = world(sql)
    const id = await fullRun(w)
    await killed(w, id)
    await breakInserts(sql, `lessons`)
    for (let tries = 0; tries < 22; tries++) await pass(w)
    expect(await failedPasses(sql, id)).toHaveLength(20)
    await heal(sql, `lessons`)
    await pass(w)
    expect(await due(sql, id)).toEqual([ClosingStep.Lessons])
  })
})

Deno.test(`a run is left alone until the stop timeout and taken at the boundary`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await fullRun(w)
    await killed(w, id)
    await pass(w, STOP_TIMEOUT_SEC - 1)
    expect(titles(w)).toEqual([])
    await pass(w, 1)
    expect(await due(sql, id)).toEqual([])
    expect(titles(w)).toHaveLength(FULL_TITLES.length - 1)
  })
})

Deno.test(`a run closed without closing steps is owed nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await fullRun(w)
    await closeRun(sql, id, RunStatus.Done, w.deps.now())
    await pass(w)
    expect(titles(w)).toEqual([])
    expect(await questions(sql)).toEqual([])
  })
})

Deno.test(`a run closed because its finish threw still gets its question and push`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql, {
      docker: () => Promise.reject(new Error(`no docker`)),
      runner: { ...fakeRunner(), status: () => Promise.resolve({ alive: false, result: `gone` }) },
    })
    const id = await ending(w)
    const result = { ...ANSWER, decision: DECISION, alert: `a`, subtype: `success` }
    await sql`UPDATE runs SET result = ${sql.json(result)} WHERE id = ${id}`
    w.clock.at += 120_000
    await activeRuns(w.deps)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Failed)
    expect(await due(sql, id)).toEqual([])
    expect(titles(w)).toEqual([`sample: alert`])
    w.env.set(`SERVICE_RESULT`, `success`)
    const blocked = await ending(w)
    await sql`UPDATE runs SET result = ${
      sql.json({ ...result, needs_owner: `Rotate the key` })
    } WHERE id = ${blocked}`
    w.clock.at += 120_000
    await activeRuns(w.deps)
    expect(await questions(sql)).toEqual([`Rotate the key`])
  })
})

Deno.test(`a statement failing in the close leaves the run running with nothing written`, async () => {
  await withFreshSchema(async (sql) => {
    const w = world(sql)
    const id = await ending(w, { answer: { needs_owner: `Rotate the key` } })
    await breakInserts(sql, `run_events`, `NEW.kind = ${RunEventKind.End}`)
    await expect(finish(w.deps, id)).rejects.toThrow(`injected`)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Running)
    expect(await questions(sql)).toEqual([])
    expect(await due(sql, id)).toEqual([])
  })
})
