import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { sweepGates } from "@server/engine-queue/gate-sweep.ts"
import { ghCli } from "@server/engine-queue/github.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { failurePauseReason } from "@server/engine-runs/failure-pause.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * `sweepGates` called directly on a real Postgres, with each kind of pause: the owner's stops it,
 * and the one the engine sets itself after failed lead runs does not.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when
 * they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const HEAD = `c`.repeat(40)
const GATE_PR = `acme/rostok#5`
const OWNER_PAUSE = `owner away`
const FAILURE_PAUSE = failurePauseReason(`019a0000-0000-7000-8000-000000000001`)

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

  Deno.test(`${which}, set by the engine after failed leads, lets the gate sweep run`, async () => {
    await withSchema(async (sql) => {
      await pause(sql, live, FAILURE_PAUSE)
      const fake = gatePassed()
      const result = await sweepGates({ sql, github: ghCli(fake.exec) }, NOW)
      expect(result.found).toEqual([{
        pr: GATE_PR,
        head: HEAD,
        item: `acme/rostok#3`,
        title: `feat: thing`,
        passedAt: `2026-12-01T00:00:00Z`,
      }])
      expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: NOW }])
    })
  })
}
