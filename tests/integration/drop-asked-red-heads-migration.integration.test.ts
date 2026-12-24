import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { migratedSchema } from "./migrated-schema.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * The migration that drops the "owner was asked about this red head" state (spy4x/issuemill#1969).
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when
 * they are missing rather than skipping.
 */

const MIGRATION = `t_2026_12_23_151339_drop_asked_red_heads.sql`
const AT = new Date(`2026-12-20T10:00:00.000Z`)
const ASK =
  `acme/shop#7 is still red at abc1234 after two lead runs: push a fix or merge it by hand`

const { withFreshSchema } = migratedSchema({ max: 1 })
const names = migrationNames()
const before = names.slice(0, names.indexOf(MIGRATION))

Deno.test(`the migration drops asked red heads and closes only their open questions`, async () => {
  expect(names).toContain(MIGRATION)
  await withFreshSchema(async (sql) => {
    const head = `a`.repeat(40)
    for (const act of [2, 4, 11, 12]) {
      await sql`INSERT INTO ci_red_heads (pr, head, act, at)
        VALUES ('acme/shop#7', ${head}, ${act}, ${AT})`
    }
    const ask = (source: string, kind: string, question: string, closedAt: Date | null = null) =>
      sql`INSERT INTO asks (id, project, source, kind, question, created_at, closed_at)
        VALUES (${uuidV7()}, 'shop', ${source}, ${kind}, ${question}, ${AT}, ${closedAt})`
    await ask(`open`, `action`, ASK)
    await ask(`closed`, `action`, ASK, AT)
    await ask(`other-wording`, `action`, `Push a fix for acme/shop#7`)
    await ask(`other-kind`, `question`, ASK)

    const acts = async () =>
      (await sql<{ act: number }[]>`SELECT act FROM ci_red_heads ORDER BY act`).map((r) => r.act)
    const asks = () => sql`SELECT source, closed_at FROM asks ORDER BY source`

    await applyMigrations(sql, [MIGRATION])
    expect(await acts()).toEqual([2, 4, 11])
    const after = await asks()
    expect(after.map((row) => [row.source, row.closed_at !== null])).toEqual([
      [`closed`, true],
      [`open`, true],
      [`other-kind`, false],
      [`other-wording`, false],
    ])
    expect(after[0].closed_at).toEqual(AT)

    await applyMigrations(sql, [MIGRATION])
    expect(await acts()).toEqual([2, 4, 11])
    expect(await asks()).toEqual(after)
  }, before)
})
