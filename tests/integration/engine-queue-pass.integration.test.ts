import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  DecisionKind,
  dryTick,
  QueueStatus,
  tick,
  type TickDeps,
} from "@server/engine-queue/+lib.ts"
import { GhError } from "@server/engine-queue/failure.ts"
import { storeMergeWaits } from "@server/engine-queue/pull-steps.ts"
import type { FakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { signals } from "@server/engine-queue/testing/inputs.ts"
import { hintsDuring } from "./engine-hints.ts"
import {
  deps,
  github,
  held,
  JSR,
  leftRow,
  liveShop,
  meta,
  NOW,
  OKO,
  ownCeiling,
  ownUsage,
  P1,
  project,
  published,
  ready,
  release,
  run,
  SEED,
  settledRow,
  SHOP,
  withFreshSchema,
  withSchema,
} from "./engine-queue-fixture.ts"

/**
 * How one tick holds its lock and its transactions (docs/queue-pass.md, "One pass"): what a
 * second tick, a failed save and a stop leave. Needs the same database as the fixture's tests.
 */

const minutesLater = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)

Deno.test(`green waits update only the originating tick after a later tick starts`, async () => {
  await withSchema(async (sql) => {
    const earlier = uuidV7()
    await sql`INSERT INTO tick_passes (tick_id, started_at, duration_ms, counts)
      VALUES (${earlier}, ${NOW}, 0, '{}'), (${uuidV7()}, ${minutesLater(1)}, 0, '{}')`
    const waits = { [SHOP]: `Main`, [SEED]: `Checks` }
    const lines: string[] = []
    await storeMergeWaits(sql, earlier, waits, (line) => lines.push(line))
    expect(lines).toEqual([])
    const rows = await sql`SELECT merge_waits FROM tick_passes ORDER BY started_at`
    expect(rows.map((row) => row.merge_waits)).toEqual([waits, null])
  })
})

// https://github.com/spy4x/issuemill/issues/2384
// https://github.com/spy4x/issuemill/issues/2500
for (
  const [role, repo, leads] of [
    [`focus`, `acme/seed`, 1],
    [`tooling`, `acme/dotfiles`, 0],
    [`focus and tooling`, `acme/ringmaster`, 1],
  ] as const
) {
  Deno.test(`an unreadable ${role} repository keeps its queue while another starts`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await ownUsage(sql)
      await project(sql, repo, leads, 1)
      const name = repo.split(`/`)[1]
      await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES (${name}, FALSE, ${NOW})`
      await leftRow(sql, `${repo}#1`, { handoff: `Keep this.` })
      await leftRow(sql, `${repo}#2`, { status: QueueStatus.Waiting })
      await leftRow(sql, `${repo}#3`, { status: QueueStatus.Blocked })
      await leftRow(sql, `${repo}#4`)
      await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed},
        run_id = ${uuidV7()}, lease_until = ${minutesLater(10)} WHERE issue = ${`${repo}#4`}`
      await leftRow(sql, `${repo}#5`)
      await sql`UPDATE queue_items SET rank = 9, exclusive = TRUE WHERE issue = ${`${repo}#1`}`
      await sql`UPDATE queue_items SET waits_on = ARRAY[${JSR}] WHERE issue = ${`${repo}#2`}`
      const rows = () => sql`SELECT * FROM queue_items WHERE project = ${name} ORDER BY issue`
      const before = await rows()
      const fake = github(P1(4), P1(5))
      fake.blockedBy.set(`${SHOP}#5`, [
        { number: 1, state: `open`, repository_url: `https://api.github.com/repos/${repo}` },
      ])
      fake.views.set(`${repo}#1`, fake.view(P1(1), repo))
      fake.issues.set(repo, [])
      const pass = deps(sql, fake, signals(), published)
      const list = pass.github.listIssues
      let reads = 0
      const raw = `private upstream text`
      const categories = [`GitHub: access refused`, `GitHub: timed out`, `unexpected error`]
      pass.github.listIssues = async (each) => {
        if (each !== repo) return list(each)
        const category = categories[reads++]
        await sql`UPDATE queue_items SET skip_reason = 'newer', updated_at = ${minutesLater(reads)}
          WHERE issue = ${`${repo}#5`}`
        throw category === `unexpected error` ? new Error(raw) : new GhError(raw, category)
      }
      const result = await tick(pass)
      expect(reads).toBe(1)
      expect(result?.focus.map((state) => state.repo)).toEqual([SHOP])
      expect(result?.lines.some((line) => line.startsWith(`planned `))).toBe(true)
      const reason = `gh could not read ${repo}`
      expect(result?.decisions.filter((d) => d.project === name)).toEqual([
        { kind: DecisionKind.Skipped, project: name, issue: null, rank: null, waitsOn: [], reason },
      ])
      expect(result?.decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue))
        .toEqual([`${SHOP}#4`])
      before[4].skip_reason = `newer`
      for (const [index, category] of categories.entries()) {
        const outage = index === 0 ? result : await tick(pass)
        before[4].updated_at = minutesLater(index + 1)
        const detail = `${reason}: ${category}`
        expect(outage?.lines.filter((line) => line.startsWith(reason))).toEqual([detail])
        expect(JSON.stringify(outage)).not.toContain(raw)
        const held = before.map((row, i) => i < 2 ? { ...row, skip_reason: detail } : row)
        expect(await rows()).toEqual(held)
        if (index === 0) {
          await run(sql, { issue: `${SHOP}#4` })
          await ownCeiling(sql, 1)
          expect((await tick(pass))?.decisions.some((d) => d.kind === DecisionKind.Stopped))
            .toBe(true)
          expect(reads).toBe(1)
          expect((await rows()).slice(0, 2)).toEqual(held.slice(0, 2))
          await sql`DELETE FROM engine_ceiling`
        }
      }
      pass.github.listIssues = list
      const recovered = await tick(pass)
      expect(recovered?.lines.some((line) => line.startsWith(reason))).toBe(false)
      expect((await rows()).some((row) => row.skip_reason?.startsWith(reason))).toBe(false)
      expect((await rows()).find((row) => row.issue === `${repo}#3`)?.status)
        .toBe(QueueStatus.Dropped)
    })
  })
}

Deno.test(`an unreadable set of all focus repositories still fails with the first error`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 1, 1)
    const pass = deps(sql, github())
    pass.github.listIssues = (repo) => Promise.reject(new Error(`failed ${repo}`))
    await expect(tick(pass)).rejects.toThrow(`failed ${SHOP}`)
  })
})

for (const role of [`focus`, `intermediate`]) {
  Deno.test(`a blocker keeps its handoff through an unreadable ${role} project and recovery`, async () => {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 1)
      await project(sql, OKO, 1, 1)
      const repo = role === `focus` ? SEED : `acme/dotfiles`
      await project(sql, repo, role === `focus` ? 1 : 0, 2)
      const waiting = `${repo}#2`
      const blocker = `${OKO}#9`
      const root = role === `focus` ? waiting : `${SHOP}#1`
      const source = `unblock:${root}`
      await leftRow(sql, waiting, { status: QueueStatus.Waiting })
      await sql`UPDATE queue_items SET waits_on = ARRAY[${blocker}] WHERE issue = ${waiting}`
      await leftRow(sql, blocker, { handoff: `Keep this.` })
      await leftRow(sql, `${OKO}#10`)
      await sql`UPDATE queue_items SET source = ${source} WHERE project = 'oko'`
      const fake = github(P1(1))
      fake.issues.set(OKO, [])
      fake.issues.set(repo, [P1(2)])
      fake.views.set(waiting, fake.view(P1(2), repo))
      fake.views.set(blocker, fake.view(P1(9), OKO))
      if (root !== waiting) {
        fake.blockedBy.set(root, [
          { number: 2, state: `open`, repository_url: `https://api.github.com/repos/${repo}` },
        ])
      }
      const pass = deps(sql, fake, signals(), published)
      const list = pass.github.listIssues
      pass.github.listIssues = (each) =>
        each === repo ? Promise.reject(new Error(`repository unavailable`)) : list(each)
      const row = () => sql`SELECT source, rank, handoff FROM queue_items WHERE issue = ${blocker}`
      const expected = { source, rank: 0, handoff: `Keep this.` }
      const failed = await tick(pass)
      expect(failed?.lines).toContain(`gh could not read ${repo}: unexpected error`)
      expect((await row())[0]).toEqual(expected)
      expect(failed?.lines).toContain(`released ${OKO}#10: ${root} no longer waits on it`)
      pass.github.listIssues = list
      const recovered = await tick(pass)
      expect(recovered?.lines.some((line) => line.startsWith(`planned `))).toBe(true)
      expect((await row())[0]).toEqual(expected)
    })
  })
}

/** Shop live with a queued item. */
async function queuedShop(sql: postgres.Sql): Promise<FakeGh> {
  await liveShop(sql, 5)
  await ownUsage(sql)
  await settledRow(sql, `${SHOP}#1`, {})
  return github(P1(1))
}

/** The sessions that hold the tick's lock. Another `tick` proves less: its session may hold it. */
const lockHolders = (sql: postgres.Sql) =>
  sql`SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted
    AND objid::int8 = hashtext('engine-queue-tick:' || current_schema())::int8 & 4294967295`

/** Each way a pass goes: its name, what sets it up and what runs it. */
const PASSES: [string, (sql: postgres.Sql) => Promise<unknown>, typeof tick][] = [
  [`full`, () => Promise.resolve(), tick],
  [`paused`, (sql) => meta(sql, `paused`, `owner away`), tick],
  [
    `ceiling-stopped`,
    async (sql) => {
      // A due gate sweep reads GitHub even when no lead can start.
      await sql`DELETE FROM gate_sweep`
      await run(sql, { issue: `${SHOP}#3` })
      await ownCeiling(sql, 1)
    },
    tick,
  ],
  [`dry`, () => Promise.resolve(), dryTick],
]

for (const [name, setUp, run] of PASSES) {
  // The fixture fails a test that read GitHub, CI or the load inside a transaction.
  Deno.test(`a ${name} pass reads GitHub outside every transaction`, async () => {
    await withSchema(async (sql) => {
      const fake = await queuedShop(sql)
      await setUp(sql)
      expect(await run(deps(sql, fake, signals(), published))).not.toBeNull()
      expect(fake.calls.length).toBeGreaterThan(0)
      if (name === `ceiling-stopped`) {
        expect(await held(sql)).toEqual([[DecisionKind.Stopped, null, `a lead run is active`]])
      }
    })
  })
}

Deno.test(`a concurrent tick returns null without calling GitHub`, async () => {
  await withSchema(async (sql) => {
    const fake = await queuedShop(sql)
    const pass = deps(sql, fake)
    const listIssues = pass.github.listIssues
    let during: unknown = `not run`
    pass.github.listIssues = async (repo) => {
      if (during === `not run`) {
        during = null
        const before = fake.calls.length
        const holders = await lockHolders(sql)
        during = [await tick(deps(sql, fake)), fake.calls.length - before, holders.length]
      }
      return await listIssues(repo)
    }
    expect(await tick(pass)).not.toBeNull()
    expect(during).toEqual([null, 0, 1])
    expect(await tick(deps(sql, fake))).not.toBeNull()
  })
})

/** Makes every save step fail at its last write, the pass's summary row. */
const breakSave = (sql: postgres.Sql) =>
  sql.unsafe(`
    CREATE FUNCTION refuse_pass() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'the save failed'; END $$;
    CREATE TRIGGER refuse BEFORE INSERT ON tick_passes
      FOR EACH ROW EXECUTE FUNCTION refuse_pass();`)

/** What ends a pass early: how it is set up, the deps it changes, its error and how it is undone. */
const ENDS: [
  string,
  (sql: postgres.Sql, pass: TickDeps) => Promise<TickDeps>,
  string,
  (sql: postgres.Sql) => Promise<unknown>,
][] = [
  [
    `whose save fails`,
    async (sql, pass) => {
      await breakSave(sql)
      return pass
    },
    `the save failed`,
    (sql) => sql`DROP TRIGGER refuse ON tick_passes`,
  ],
  [
    `that is stopped`,
    (_sql, pass) => {
      const stop = new AbortController()
      const listIssues = pass.github.listIssues
      pass.github.listIssues = (repo) => {
        stop.abort()
        return listIssues(repo)
      }
      return Promise.resolve({ ...pass, signal: stop.signal })
    },
    `dispatcher is stopping`,
    () => Promise.resolve(),
  ],
]

for (const [name, end, error, undo] of ENDS) {
  Deno.test(`a pass ${name} frees the lock and leaves its red-main, release and gate decisions to the next`, async () => {
    await withFreshSchema(async (sql) => {
      await ready(sql)
      await sql`INSERT INTO engine_red_mains (repo, pipeline) VALUES (${SHOP}, 7)`
      await release(sql, { stage: `queued`, version: null })
      await sql`DELETE FROM gate_sweep`
      const fake = github(P1(1))
      const head = `c`.repeat(40)
      fake.search = [{ number: 5, repository: { nameWithOwner: `acme/rostok` }, url: `x` }]
      fake.gateViews.set(`acme/rostok#5`, {
        title: `feat: thing`,
        url: `https://github.com/acme/rostok/pull/5`,
        author: { login: `acme` },
        headRefOid: head,
        comments: [{
          author: { login: `acme` },
          body: `<!-- agent -->\n<!-- gate-passed ${head} -->`,
          createdAt: `2026-12-01T00:00:00Z`,
        }],
        closingIssuesReferences: [],
      })
      await expect(tick(await end(sql, deps(sql, fake)))).rejects.toThrow(error)
      expect([...await lockHolders(sql)]).toEqual([])
      expect(await held(sql)).toEqual([])
      expect([...await sql`SELECT 1 FROM tick_red_mains`]).toEqual([])
      expect([...await sql`SELECT 1 FROM gate_adoptions`]).toEqual([])
      await undo(sql)
      // A failed or stopped pass gives its gate sweep back, so the next one searches at once.
      const next = await tick({ ...deps(sql, fake), now: () => minutesLater(1) })
      const kinds = next?.decisions.map((decision) => decision.kind)
      expect(kinds).toContain(DecisionKind.WouldFileFix)
      expect(kinds).toContain(DecisionKind.WouldAlert)
      expect(kinds).not.toContain(DecisionKind.WouldHoldRelease)
      expect(kinds).not.toContain(DecisionKind.WouldReleaseStep)
      expect(next?.decisions.filter(({ reason }) => reason.startsWith(`gate-sweep: `)))
        .toHaveLength(1)
    })
  })
}

Deno.test(`a claim that expired is queued again by a pass that then fails, and only once`, async () => {
  await withFreshSchema(async (sql, _app, schema) => {
    await liveShop(sql)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed}, attempts = 0,
      run_id = ${uuidV7()}, lease_until = ${minutesLater(-1)}`
    await breakSave(sql)
    const run = () => tick(deps(sql, github(P1(1))))
    const failed = () => expect(run()).rejects.toThrow(`the save failed`)
    expect(await hintsDuring(sql, schema, failed)).toEqual([1])
    const row = async () => (await sql`SELECT status, attempts FROM queue_items`)[0]
    expect(await row()).toEqual({ status: QueueStatus.Queued, attempts: 1 })
    await sql`DROP TRIGGER refuse ON tick_passes`
    expect((await run())?.lines).not.toContain(`lease expired: ${SHOP}#1`)
    expect((await row()).attempts).toBe(1)
  })
})

Deno.test(`the green waits of a tick's passes add up, the newest of a PR winning`, async () => {
  await withSchema(async (sql) => {
    const tick = uuidV7()
    await sql`INSERT INTO tick_passes (tick_id, started_at, duration_ms, counts)
      VALUES (${tick}, ${NOW}, 0, '{}')`
    const store = (waits: Record<string, string>) => storeMergeWaits(sql, tick, waits, () => {})
    await store({ [SHOP]: `Main` })
    await store({ [SEED]: `Checks` })
    await store({ [SHOP]: `Checks` })
    const [row] = await sql`SELECT merge_waits FROM tick_passes`
    expect(row.merge_waits).toEqual({ [SHOP]: `Checks`, [SEED]: `Checks` })
  })
})
