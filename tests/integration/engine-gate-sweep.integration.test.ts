/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { sweepGates } from "@server/engine-queue/gate-sweep.ts"
import { ghCli } from "@server/engine-queue/github.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { failurePauseReason } from "@server/engine-runs/failure-pause.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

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

/** Runs `body` on a fresh schema with every migration applied and no gate sweep recorded. */
async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_gate_sweep_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 4,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql, migrationNames())
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A fake `gh` that lists the owner's open PR acme/rostok#5, closing #3, gate passed on its head. */
function gatePassed(): FakeGh {
  const fake = fakeGh()
  fake.search = [{ number: 5, repository: { nameWithOwner: `acme/rostok` }, url: `x` }]
  fake.gateViews.set(GATE_PR, {
    title: `feat: thing`,
    url: `https://github.com/acme/rostok/pull/5`,
    author: { login: `acme` },
    headRefOid: HEAD,
    comments: [{ author: { login: `acme` }, body: `<!-- agent -->\n<!-- gate-passed ${HEAD} -->` }],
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
      expect(result.found).toEqual([
        { pr: GATE_PR, head: HEAD, item: `acme/rostok#3`, title: `feat: thing` },
      ])
      expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: NOW }])
    })
  })
}
