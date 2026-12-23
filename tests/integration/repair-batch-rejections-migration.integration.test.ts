import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { migratedSchema } from "./migrated-schema.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * The migration that repairs saved batch review rejections (spy4x/issuemill#1953). Needs
 * `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they
 * are missing rather than skipping.
 */

const MIGRATION = `t_2026_12_23_090544_repair_batch_rejections.sql`
const AFTER = new Date(`2026-12-22T14:00:00.000Z`)
const BEFORE = new Date(`2026-12-22T13:59:59.999Z`)
const DONE = 2
const FAILED = 6
const PREFIX = `CODE REJECT ${`a`.repeat(40)} ${`b`.repeat(40)}\n`

const { withFreshSchema } = migratedSchema({ max: 1 })
const names = migrationNames()
const before = names.slice(0, names.indexOf(MIGRATION))

Deno.test(`the migration drops no-verdict holds and lets rejections with only notes be repaired`, async () => {
  expect(names).toContain(MIGRATION)
  await withFreshSchema(async (sql) => {
    const run = async (summary: string, extra = {}, status = DONE, startedAt = AFTER) => {
      const id = uuidV7()
      const result = {
        subtype: `success`,
        summary,
        injection: null,
        alert: null,
        needs_owner: null,
        noticed: [],
        ...extra,
      }
      await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
          max_turns, started_at, ended_at, status, result)
        VALUES (${id}, 'batch code', 1, 'opus', 'medium', '/tmp', 60, 1, 1, ${startedAt},
          ${status === 1 ? null : startedAt}, ${status},
          ${sql.json(result)})`
      return id
    }
    const findings = (pr: number) =>
      PREFIX + JSON.stringify([{ pr, path: `file.ts`, finding: `bug` }])
    const entry = (pr: number, id: string, repairable = false) => ({
      pr: `acme/shop#${pr}`,
      head: `c`.repeat(40),
      run: id,
      base: `a`.repeat(40),
      combined: `b`.repeat(40),
      repairable,
    })
    const noVerdict = await run(`I could not reach a verdict.`, {}, FAILED)
    const old = await run(`A defect, no source named.`, {}, FAILED, BEFORE)
    const notes = await run(findings(3), { noticed: [`note`] })
    const failedNotes = await run(findings(4), { noticed: [`note`] }, FAILED)
    const warned = await Promise.all(
      [{ alert: `x` }, { injection: `x` }, { needs_owner: `x` }, { denied: [`x`] }].map((w) =>
        run(findings(5), w)
      ),
    )
    const broken = await run(`${PREFIX}[{"pr":6,`, {}, FAILED)
    const nul = await run(`${PREFIX}[{"pr":6,"finding":"\\u0000"}]`)
    const oneLine = await run(`CODE REJECT`)
    const other = await run(findings(12))
    const running = await run(findings(7), {}, 1)
    const kept = [
      entry(2, old),
      ...warned.map((id) => entry(5, id)),
      entry(6, broken),
      entry(6, nul),
      entry(6, oneLine),
      entry(1, other),
      entry(7, running),
      entry(8, uuidV7()),
      entry(9, noVerdict, true),
    ]
    const sibling = { retryAt: 5, turn: { pr: `acme/shop#20`, head: `d`.repeat(40) } }
    const save = (repo: string, state: object) =>
      sql`INSERT INTO queue_batches (repo, state)
        VALUES (${repo}, ${JSON.stringify(state)}::text::jsonb)`
    await save(`acme/shop`, {
      ...sibling,
      rejected: [entry(1, noVerdict), entry(3, notes), ...kept, entry(4, failedNotes)],
    })
    await save(`acme/empty`, { rejected: [entry(1, noVerdict)] })
    await save(`acme/plain`, sibling)

    const states = () => sql`SELECT repo, state FROM queue_batches ORDER BY repo`
    const expected = [
      { repo: `acme/empty`, state: { rejected: [] } },
      { repo: `acme/plain`, state: sibling },
      {
        repo: `acme/shop`,
        state: {
          ...sibling,
          rejected: [entry(3, notes, true), ...kept, entry(4, failedNotes, true)],
        },
      },
    ]
    await applyMigrations(sql, [MIGRATION])
    expect(await states()).toEqual(expected)
    await applyMigrations(sql, [MIGRATION])
    expect(await states()).toEqual(expected)
  }, before)
})
