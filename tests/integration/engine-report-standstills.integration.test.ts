import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readStretches } from "@server/engine-report/standstills.ts"
import { ENGINE_GROUP, engineGroup, OTHER_GROUP, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The daily digest's reader of standstill stretches (docs/engine-report.md, "What the report says")
 * on a real Postgres. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails when they are
 * missing rather than skipping.
 */

const NOW = new Date(`2026-12-24T09:00:00.000Z`)
const HOUR = 3_600_000
const SINCE = new Date(NOW.getTime() - 24 * HOUR)
/** The instant `hours` before {@link NOW}. */
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR)

const { withSchema } = migratedSchema({ max: 2 })

/** A stretch of `group` with its causes, each as when it began and its text. */
async function stretch(
  sql: postgres.Sql,
  group: string,
  startedAt: Date,
  endedAt: Date | null,
  causes: [Date, string][],
): Promise<void> {
  const id = uuidV7()
  await sql`
    INSERT INTO engine_standstills (id, group_id, started_at, ended_at)
    VALUES (${id}, ${group}, ${startedAt}, ${endedAt})`
  for (const [beganAt, text] of causes) {
    await sql`
      INSERT INTO engine_standstill_causes (id, standstill_id, key, text, began_at)
      VALUES (${uuidV7()}, ${id}, ${text}, ${text}, ${beganAt})`
  }
}

/** A stretch of the engine's group that began `from` and ended `to` hours before now. */
const ended = async (sql: postgres.Sql, from: number, to: number, cause: string) =>
  await stretch(sql, await engineGroup(sql), ago(from), ago(to), [[ago(from), cause]])

/** The first cause of each stretch read, which names it in these tests. */
const names = async (sql: postgres.Sql) =>
  (await readStretches(sql, SINCE, NOW)).map((s) => s.causes[0])

Deno.test(`a stretch counts from three hours on, and one still open counts to now`, async () => {
  await withSchema(async (sql) => {
    await ended(sql, 10, 7, `exactly three hours`)
    await ended(sql, 6, 3 + 1 / 3600, `a second under`)
    await stretch(sql, await otherGroup(sql), ago(2), null, [[ago(2), `open two hours`]])
    expect(await names(sql)).toEqual([`exactly three hours`])
  })
})

Deno.test(`a stretch counts when it ended after the window's start, with its true start`, async () => {
  await withSchema(async (sql) => {
    await ended(sql, 30, 24, `ended at the start`)
    await ended(sql, 26, 23, `began the day before`)
    const read = await readStretches(sql, SINCE, NOW)
    expect(read).toEqual([{
      group: ENGINE_GROUP,
      startedAt: ago(26),
      endedAt: ago(23),
      causes: [`began the day before`],
    }])
  })
})

Deno.test(`a past window reads each stretch and its causes as they were then`, async () => {
  await withSchema(async (sql) => {
    const group = await engineGroup(sql)
    await stretch(sql, group, ago(5), ago(-1), [[ago(5), `before`], [ago(-0.5), `after`]])
    await stretch(sql, await otherGroup(sql), ago(4), ago(0), [[ago(4), `ends at now`]])
    await ended(sql, -1, -6, `starts after now`)
    expect(await readStretches(sql, SINCE, NOW)).toEqual([
      { group: ENGINE_GROUP, startedAt: ago(5), endedAt: null, causes: [`before`] },
      { group: OTHER_GROUP, startedAt: ago(4), endedAt: null, causes: [`ends at now`] },
    ])
  })
})

Deno.test(`stretches come oldest first, each with its own causes in the order they began`, async () => {
  await withSchema(async (sql) => {
    const other = await otherGroup(sql)
    await stretch(sql, other, ago(8), null, [[ago(8), `newer`]])
    await stretch(sql, await engineGroup(sql), ago(9), ago(1), [
      [ago(2), `C`],
      [ago(9), `A`],
      [ago(3), `A`],
      [ago(5), `B`],
    ])
    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${other}`
    expect((await readStretches(sql, SINCE, NOW)).map((s) => [s.group, s.causes])).toEqual([
      [ENGINE_GROUP, [`A`, `B`, `A`, `C`]],
      [OTHER_GROUP, [`newer`]],
    ])
  })
})
