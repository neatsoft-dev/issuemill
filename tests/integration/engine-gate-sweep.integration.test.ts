import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { ghCli, sweepGates } from "@server/engine-queue/+lib.ts"
import { oweSweeps } from "@server/engine-queue/gate-sweep.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * `sweepGates` called directly on a real Postgres, paused by the own pause and by the mirrored one.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when
 * they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const HEAD = `c`.repeat(40)
const GATE_PR = `acme/rostok#5`
const OWNER_PAUSE = `owner away`

/** Runs `body` on a reset schema with every migration applied and no gate sweep recorded. */
const { withSchema } = migratedSchema({ max: 4 })

/** A fake `gh` that lists the owner's open PR acme/rostok#5, closing #3, gate passed on its head. */
function gatePassed(): FakeGh {
  const fake = fakeGh()
  fake.search = [{ number: 5, repository: { nameWithOwner: `acme/rostok` }, url: `x` }]
  fake.gateViews.set(GATE_PR, {
    title: `feat: thing`,
    url: `https://github.com/acme/rostok/pull/5`,
    author: { login: `acme` },
    headRefOid: HEAD,
    comments: [{
      author: { login: `acme` },
      body: `<!-- agent -->\n<!-- gate-passed ${HEAD} -->`,
      createdAt: `2026-12-01T00:00:00Z`,
    }],
    closingIssuesReferences: [{
      number: 3,
      repository: { name: `rostok`, owner: { login: `acme` } },
    }],
  })
  return fake
}

/**
 * Pauses the pass for `reason`: with a live project, through the own pause (`engine_pause`);
 * without one, through the old engine's mirrored pause (`engine_meta`).
 */
async function pause(sql: postgres.Sql, live: boolean, reason: string) {
  if (live) {
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('shop', FALSE, ${NOW})`
    await sql`INSERT INTO engine_pause (reason) VALUES (${reason})`
  } else {
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', ${reason})`
  }
}

Deno.test(`a database failure after the reservation marks the sweep as failed`, async () => {
  await withSchema(async (sql) => {
    const broken = new Proxy(sql, {
      apply: (target, self, args) =>
        args[0].join(``).includes(`ORDER BY shadow`)
          ? Promise.reject(new Error(`connection lost`))
          : Reflect.apply(target, self, args),
    })
    const fake = gatePassed()
    const result = await sweepGates({ sql: broken, github: ghCli(fake.exec) }, NOW)
    expect(result).toEqual({
      reserved: true,
      failed: true,
      found: [],
      lines: [`gate-sweep failed: connection lost`],
    })
    expect(fake.calls).toEqual([])
  })
})

for (const [live, which] of [[true, `the own pause`], [false, `the mirrored pause`]] as const) {
  Deno.test(`${which}, set by the owner, stops the gate sweep: no GitHub call, no sweep row`, async () => {
    await withSchema(async (sql) => {
      await pause(sql, live, OWNER_PAUSE)
      const fake = gatePassed()
      const result = await sweepGates({ sql, github: ghCli(fake.exec) }, NOW)
      expect(result).toEqual({ found: [], lines: [] })
      expect(fake.calls).toEqual([])
      expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([])
    })
  })
}

const sweepRow = (sql: postgres.Sql) => sql`SELECT swept_at, owed FROM gate_sweep`
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)

/** A gate sweep at {@link NOW} that owes acme/rostok its own search. */
const owing = (sql: postgres.Sql) =>
  sql`INSERT INTO gate_sweep (swept_at, owed) VALUES (${NOW}, ${[`acme/rostok`]}::text[])`

Deno.test(`asking for a search adds each repository once and needs no newer full search`, async () => {
  await withSchema(async (sql) => {
    // No sweep stored: a full one is due anyway.
    await oweSweeps(sql, [`acme/rostok`], NOW)
    expect(await sweepRow(sql)).toEqual([])
    await owing(sql)
    await oweSweeps(sql, [`acme/rostok`, `acme/seed`], later(1))
    const [row] = await sweepRow(sql)
    expect([...row.owed].sort()).toEqual([`acme/rostok`, `acme/seed`])
    expect(row.swept_at).toEqual(NOW)
    await sql`UPDATE gate_sweep SET swept_at = ${later(20)}, owed = '{}'`
    await oweSweeps(sql, [`acme/rostok`], later(1))
    expect(await sweepRow(sql)).toEqual([{ swept_at: later(20), owed: [] }])
  })
})

for (
  const [when, minutes, paused, searched, left] of [
    [`a full one is due`, 20, false, undefined, []],
    [`none is due`, 1, false, [`acme/rostok`], []],
    [`merges are paused`, 1, true, undefined, [`acme/rostok`]],
  ] as const
) {
  Deno.test(`a sweep with a repository owed, when ${when}`, async () => {
    await withSchema(async (sql) => {
      await owing(sql)
      if (paused) await pause(sql, false, OWNER_PAUSE)
      const result = await sweepGates({ sql, github: ghCli(gatePassed().exec) }, later(minutes))
      expect(result.searched).toEqual(searched && [...searched])
      expect(result.found.map(({ pr }) => pr)).toEqual(paused ? [] : [GATE_PR])
      expect(await sweepRow(sql)).toEqual([
        { swept_at: minutes === 20 ? later(20) : NOW, owed: [...left] },
      ])
    })
  })
}

Deno.test(`#3528 with few GitHub requests left a due full sweep waits and an owed search goes on`, async () => {
  await withSchema(async (sql) => {
    await owing(sql)
    const sweep = async (low: boolean) => {
      const github = ghCli(gatePassed().exec)
      const { searched, found } = await sweepGates({ sql, github, restLow: () => low }, later(20))
      return { searched, found: found.map(({ pr }) => pr) }
    }
    expect(await sweep(true)).toEqual({ searched: [`acme/rostok`], found: [GATE_PR] })
    expect(await sweep(true)).toEqual({ searched: undefined, found: [] })
    expect(await sweepRow(sql)).toEqual([{ swept_at: NOW, owed: [] }])
    expect(await sweep(false)).toEqual({ searched: undefined, found: [GATE_PR] })
  })
})

Deno.test(`a sweep with nothing due or owed reads nothing`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    const fake = gatePassed()
    const result = await sweepGates({ sql, github: ghCli(fake.exec) }, later(1))
    expect(result).toEqual({ found: [], lines: [] })
    expect(fake.calls).toEqual([])
  })
})

Deno.test(`of two overlapping sweeps only one gets the owed repositories`, async () => {
  await withSchema(async (sql) => {
    await owing(sql)
    const held = Promise.withResolvers<void>()
    const locked = Promise.withResolvers<void>()
    // Holds the row so that both sweeps wait on it together.
    const holder = sql.begin(async (tx) => {
      await tx`SELECT 1 FROM gate_sweep FOR UPDATE`
      locked.resolve()
      await held.promise
    })
    await locked.promise
    const both = [1, 2].map(() => sweepGates({ sql, github: ghCli(gatePassed().exec) }, later(1)))
    for (const deadline = Date.now() + 30_000;;) {
      const waiting = await sql`SELECT 1 FROM pg_stat_activity
        WHERE application_name = current_setting('application_name') AND wait_event_type = 'Lock'`
      if (waiting.length === 2) break
      if (Date.now() > deadline) throw new Error(`the two sweeps never both waited for the row`)
      await new Promise((done) => setTimeout(done, 10))
    }
    held.resolve()
    await holder
    const results = await Promise.all(both)
    expect(results.filter((result) => result.searched)).toHaveLength(1)
  })
})
