import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  type Canon,
  mergeAliases,
  readCurrentNames,
  repoAliases,
  saveAliasMoves,
  saveRepoIds,
} from "@server/engine-queue/aliases.ts"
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
const oldRow = (sql: postgres.Sql | postgres.TransactionSql) =>
  sql`SELECT project, repo_id FROM queue_projects WHERE project = 'old'`

/** The queue rows as the tick reads them. */
const readRows = async (tx: postgres.TransactionSql): Promise<Rows> => ({
  items: new Map((await readItems(tx, NOW)).map((item) => [item.issue, item])),
  changed: new Set(),
  handoffGone: new Set(),
})

/** One alias step as the tick runs it: the aliases read, the rows merged, then all of it saved. */
async function aliasPass(sql: postgres.Sql, github: GitHub) {
  return await sql.begin(async (tx) => {
    const lines: string[] = []
    const { canon, ids } = await repoAliases(tx, github, lines)
    const rows = await readRows(tx)
    const merged = await mergeAliases(tx, rows, canon)
    await saveRepoIds(tx, ids)
    lines.push(...(await saveAliasMoves(tx, merged.moves, NOW)).lines, ...merged.lines)
    for (const issue of rows.changed) await saveUnlessChanged(tx, rows.items.get(issue)!, NOW)
    return { canon, lines, rows }
  }) as { canon: Canon; lines: string[]; rows: Rows }
}

const stored = (sql: postgres.Sql) =>
  sql`SELECT issue, project, status FROM queue_items ORDER BY issue`

Deno.test(`two names for one repository are both shown renamed, and no row changes`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `old`)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('old-next', 'acme/old-next')`
    await row(sql, `acme/old#5`, QueueStatus.Waiting, [`acme/old-next#6`])
    await row(sql, `acme/old-next#6`)
    const snapshot = async () => [
      await sql`SELECT * FROM queue_projects ORDER BY project`,
      await sql`SELECT * FROM queue_items ORDER BY issue`,
      await sql`SELECT * FROM projects_added ORDER BY name`,
    ]
    const before = await snapshot()
    const rename = await readCurrentNames(sql, renamed(`acme/old-next`).exec)
    expect(rename(`acme/old#5 (waits on acme/old-next#6)`))
      .toBe(`acme/new#5 (waits on acme/new#6)`)
    expect(await snapshot()).toEqual(before)
  })
})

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

Deno.test(`reading the aliases and merging the rows write nothing until the save`, async () => {
  await withSchema(async (sql) => {
    await register(sql, `old`)
    await row(sql, `acme/new#5`)
    await row(sql, `acme/new#6`)
    await row(sql, `acme/old#6`)
    await sql.begin(async (tx) => {
      const rows = () => tx`SELECT issue, updated_at FROM queue_items ORDER BY issue`
      const before = await rows()
      const { canon, ids } = await repoAliases(tx, ghCli(renamed().exec), [])
      const { moves } = await mergeAliases(tx, await readRows(tx), canon)
      expect(moves.map((move) => [move.alias, move.drop]).toSorted()).toEqual([
        [`acme/new#5`, false],
        [`acme/new#6`, true],
      ])
      expect(ids).toContainEqual({ project: `old`, id: fakeRepoId(`acme/new`) })
      expect(await rows()).toEqual(before)
      expect(await oldRow(tx)).toEqual([{ project: `old`, repo_id: null }])
    })
  })
})

/** Two aliases of one issue: `acme/old` and the shadow `acme/next` are both `acme/new` now. */
async function twoAliases(sql: postgres.Sql): Promise<GitHub> {
  await register(sql, `old`)
  await register(sql, `next`, true)
  await row(sql, `acme/new#5`)
  await row(sql, `acme/next#5`)
  return ghCli(renamed(`acme/next`).exec)
}

Deno.test(`of two aliases of one issue one is renamed and the other deleted`, async () => {
  await withSchema(async (sql) => {
    const { lines } = await aliasPass(sql, await twoAliases(sql))
    expect(lines).toEqual([
      `renamed acme/new#5 to acme/old#5`,
      `deleted acme/next#5: acme/old#5 holds the issue`,
    ])
    expect(await stored(sql)).toEqual([
      { issue: `acme/old#5`, project: `old`, status: QueueStatus.Queued },
    ])
  })
})

Deno.test(`a refused rename leaves the next alias of that issue renamed, not deleted`, async () => {
  await withSchema(async (sql) => {
    const github = await twoAliases(sql)
    const lines = await sql.begin(async (tx) => {
      const { canon } = await repoAliases(tx, github, [])
      const { moves } = await mergeAliases(tx, await readRows(tx), canon)
      await sql`UPDATE queue_items SET title = 'theirs', updated_at = ${new Date(0)}
        WHERE issue = 'acme/new#5'`
      return (await saveAliasMoves(tx, moves, NOW)).lines
    })
    expect(lines).toEqual([
      `kept acme/new#5 as it changed during the pass`,
      `renamed acme/next#5 to acme/old#5`,
    ])
    expect((await stored(sql)).map((r) => r.issue)).toEqual([`acme/new#5`, `acme/old#5`])
  })
})

// READ COMMITTED shows the version guard alone; REPEATABLE READ, as the tick runs, refuses with a
// serialization failure first.
for (const isolation of [`READ COMMITTED`, `REPEATABLE READ`]) {
  for (const move of [`rename`, `delete`]) {
    for (const change of [`changed`, `deleted`]) {
      Deno.test(`a row ${change} by another writer after the read survives its ${move}, ${isolation}`, async () => {
        await withSchema(async (sql) => {
          await register(sql, `old`)
          await row(sql, `acme/new#5`)
          if (move === `delete`) await row(sql, `acme/old#5`)
          const github = ghCli(renamed().exec)
          const lines = await sql.begin(`ISOLATION LEVEL ${isolation}`, async (tx) => {
            const { canon } = await repoAliases(tx, github, [])
            const { moves } = await mergeAliases(tx, await readRows(tx), canon)
            await (change === `changed`
              ? sql`UPDATE queue_items SET title = 'theirs', updated_at = ${new Date(0)}
                  WHERE issue = 'acme/new#5'`
              : sql`DELETE FROM queue_items WHERE issue = 'acme/new#5'`)
            return (await saveAliasMoves(tx, moves, NOW)).lines
          })
          expect(lines).toEqual([`kept acme/new#5 as it changed during the pass`])
          const theirs = await sql`SELECT title FROM queue_items WHERE issue = 'acme/new#5'`
          expect(theirs.map((r) => r.title)).toEqual(change === `changed` ? [`theirs`] : [])
        })
      })
    }
  }
}
