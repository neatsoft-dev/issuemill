import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type Canon, mergeAliases, repoAliases } from "@server/engine-queue/aliases.ts"
import type { Rows } from "@server/engine-queue/build.ts"
import { ghCli, type GitHub, REPO_IDENTITY_JQ } from "@server/engine-queue/github.ts"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import { readItems, saveUnlessChanged } from "@server/engine-queue/store.ts"
import { type FakeGh, fakeGh, fakeRepoId } from "@server/engine-queue/testing/fake-gh.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The repository aliases (`aliases.ts`) on a real Postgres: the repository id read and stored on
 * `queue_projects`, and the queue rows and `waits_on` refs moved to their registered names. `acme/old`
 * is registered; GitHub renamed it `acme/new`.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when
 * they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-12T05:00:00.000Z`)

/** Runs `body` on a reset schema with every migration applied. */
const { withSchema } = migratedSchema({ max: 4 })

/** Registers `project` in `queue_projects`, live unless `shadow`. */
const register = (sql: postgres.Sql, project: string, shadow = false) =>
  sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES (${project}, ${shadow}, ${NOW})`

/** A fake `gh` on which `acme/old` (and any of `also`) is now `acme/new`. */
function renamed(...also: string[]): FakeGh {
  const fake = fakeGh()
  for (const repo of [`acme/old`, ...also]) fake.renames.set(repo, `acme/new`)
  return fake
}

/** Adds `issue`'s queue row with `status` and `waitsOn`. */
const row = (
  sql: postgres.Sql,
  issue: string,
  status = QueueStatus.Queued,
  waitsOn: string[] = [],
) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, ${issue.split(`/`)[1].split(`#`)[0]}, ${issue}, 'p1', 1,
      ${status}, ${waitsOn}::text[], ${NOW}, ${NOW})`

/** The `queue_projects` row of `old`, which the test registers; the migrations add others. */
const oldRow = (sql: postgres.Sql) =>
  sql`SELECT project, repo_id FROM queue_projects WHERE project = 'old'`

/** One alias step as the tick runs it: the aliases read, the rows merged, the changed ones saved. */
async function aliasPass(sql: postgres.Sql, github: GitHub) {
  return await sql.begin(async (tx) => {
    const lines: string[] = []
    const canon = await repoAliases(tx, github, lines)
    const rows: Rows = {
      items: new Map((await readItems(tx, NOW)).map((item) => [item.issue, item])),
      changed: new Set(),
      handoffGone: new Set(),
    }
    lines.push(...await mergeAliases(tx, rows, canon, NOW))
    for (const issue of rows.changed) await saveUnlessChanged(tx, rows.items.get(issue)!, NOW)
    return { canon, lines, rows }
  }) as { canon: Canon; lines: string[]; rows: Rows }
}

const stored = (sql: postgres.Sql) =>
  sql`SELECT issue, project, status FROM queue_items ORDER BY issue`

Deno.test(`a stale row under a repository's new name is renamed to its registered name`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `old`)
    await row(sql, `acme/new#5`, QueueStatus.Waiting)
    const { lines } = await aliasPass(sql, ghCli(renamed().exec))
    expect(lines).toEqual([`renamed acme/new#5 to acme/old#5`])
    expect(await stored(sql)).toEqual([
      { issue: `acme/old#5`, project: `old`, status: QueueStatus.Waiting },
    ])
  })
})

Deno.test(`a renamed row's version moves to the pass's time, so a late save sees the change`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `old`)
    await row(sql, `acme/new#5`, QueueStatus.Waiting)
    await sql`UPDATE queue_items SET updated_at = ${new Date(NOW.getTime() - 60_000)}`
    const { rows } = await aliasPass(sql, ghCli(renamed().exec))
    expect([...rows.changed]).toEqual([])
    const [{ updatedAt }] = await sql`SELECT updated_at AS "updatedAt" FROM queue_items`
    expect(updatedAt).toEqual(NOW)
  })
})

Deno.test(`a row under a new name is deleted when its registered name has a row, which keeps its state`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `old`)
    await row(sql, `acme/new#5`)
    await row(sql, `acme/old#5`, QueueStatus.Waiting)
    const { lines } = await aliasPass(sql, ghCli(renamed().exec))
    expect(lines).toEqual([`deleted acme/new#5: acme/old#5 holds the issue`])
    expect(await stored(sql)).toEqual([
      { issue: `acme/old#5`, project: `old`, status: QueueStatus.Waiting },
    ])
  })
})

Deno.test(`an aged-out registered row still takes precedence over an alias`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `old`)
    await row(sql, `acme/new#5`)
    await row(sql, `acme/old#5`, QueueStatus.Done)
    await sql`UPDATE queue_items SET updated_at = updated_at - interval '31 days'
      WHERE issue = 'acme/old#5'`
    await aliasPass(sql, ghCli(renamed().exec))
    expect(await stored(sql)).toEqual([
      { issue: `acme/old#5`, project: `old`, status: QueueStatus.Done },
    ])
  })
})

Deno.test(`what a row waits on under a new name is rewritten to the registered name`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `old`)
    await row(sql, `acme/old#6`, QueueStatus.Waiting, [`acme/new#5`, `jsr:@acme/x@1.0.0`])
    const { lines, rows } = await aliasPass(sql, ghCli(renamed().exec))
    expect(lines).toEqual([`acme/old#6 waits on acme/old#5, jsr:@acme/x@1.0.0`])
    expect(rows.items.get(`acme/old#6`)?.waitsOn).toEqual([`acme/old#5`, `jsr:@acme/x@1.0.0`])
    expect([...rows.changed]).toEqual([`acme/old#6`])
  })
})

Deno.test(`the alias step run twice changes nothing the second time`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `old`)
    await row(sql, `acme/new#5`)
    await row(sql, `acme/new#6`, QueueStatus.Waiting, [`acme/new#5`])
    const github = ghCli(renamed().exec)
    expect((await aliasPass(sql, github)).lines.length).toBe(3)
    const again = await aliasPass(sql, github)
    expect(again.lines).toEqual([])
    expect([...again.rows.changed]).toEqual([])
  })
})

Deno.test(`a repository never renamed changes no row`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `seed`)
    await row(sql, `acme/seed#5`, QueueStatus.Waiting, [`acme/seed#4`, `acme/oko#1`])
    const { lines, rows } = await aliasPass(sql, ghCli(fakeGh().exec))
    expect(lines).toEqual([])
    expect([...rows.changed]).toEqual([])
  })
})

Deno.test(`a shadow project sharing a live project's repository id maps to the live one`, async () => {
  await withSchema(async (sql) => {
    // `old-next` sorts after `old` anyway: make the shadow one sort first by name.
    await register(sql, `next`, true)
    await register(sql, `old`)
    const { canon } = await aliasPass(sql, ghCli(renamed(`acme/next`).exec))
    expect(canon(`acme/next#5`)).toBe(`acme/old#5`)
    expect(canon(`acme/new#5`)).toBe(`acme/old#5`)
  })
})

Deno.test(`the repository id is stored once and read once per instance`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `old`)
    const fake = renamed()
    const github = ghCli(fake.exec)
    await aliasPass(sql, github)
    await aliasPass(sql, github)
    // The migrations register more projects: each is read once too.
    expect(fake.calls.filter((argv) => argv[2] === `repos/acme/old`)).toEqual([
      [`gh`, `api`, `repos/acme/old`, `--jq`, REPO_IDENTITY_JQ],
    ])
    expect(new Set(fake.calls.map(String)).size).toBe(fake.calls.length)
    expect(await oldRow(sql)).toEqual([
      { project: `old`, repo_id: String(fakeRepoId(`acme/new`)) },
    ])
  })
})

Deno.test(`a project whose repository cannot be read is not aliased, and is read again next pass`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `old`)
    await row(sql, `acme/new#5`)
    const fake = renamed()
    fake.failing.add(`acme/old`)
    const github = ghCli(fake.exec)
    const first = await aliasPass(sql, github)
    expect(first.lines).toEqual([
      `could not read the repository of acme/old: gh api failed: HTTP 502: Bad Gateway`,
    ])
    expect(first.canon(`acme/new#5`)).toBe(`acme/new#5`)
    expect(await oldRow(sql)).toEqual([{ project: `old`, repo_id: null }])
    fake.failing.delete(`acme/old`)
    expect((await aliasPass(sql, github)).lines).toEqual([`renamed acme/new#5 to acme/old#5`])
  })
})
