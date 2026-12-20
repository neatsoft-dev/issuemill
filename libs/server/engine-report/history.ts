/**
 * The stored digests read back for their history pages (docs/digest-pages.md): a
 * page of the list, newest first, and one digest with its neighbours. Both order by
 * `(at DESC, id DESC)`, so two digests made in the same millisecond keep one order on every page.
 * The text and the facts are agent text that never went through the push's secret scan: the list
 * never reads them, and only the operator's engine route calls these reads.
 *
 * @module
 */
import type postgres from "postgres"
import { DIGEST_PAGE_SIZE, type DigestList, type DigestPage, type DigestRow } from "@domain/engine"
import { type GroupScope, seesEveryGroup } from "@server/engine-settings/groups.ts"

/** The columns of a {@link DigestRow}; `done` is the length of the facts' `done` list, if one. */
const ROW = (sql: postgres.Sql) =>
  sql`id, at, since,
    CASE WHEN jsonb_typeof(facts->'done') = 'array' THEN jsonb_array_length(facts->'done') END
      AS done`

interface Row {
  id: string
  at: Date
  since: Date
  done: number | null
}

const row = ({ id, at, since, done }: Row): DigestRow => ({
  id,
  at: at.toISOString(),
  since: since.toISOString(),
  done: done === null ? null : Number(done),
})

/**
 * One page of the list: the {@link DIGEST_PAGE_SIZE} newest digests, or with `before` the ones
 * after that digest in the list's order. Answers `null` when `before` names no digest.
 */
export async function readDigestList(
  sql: postgres.Sql,
  before: string | null,
): Promise<DigestList | null> {
  if (before !== null) {
    const [known] = await sql`SELECT 1 FROM digests WHERE id = ${before}`
    if (!known) return null
  }
  const after = before === null
    ? sql``
    : sql`WHERE (at, id) < (SELECT at, id FROM digests WHERE id = ${before})`
  const rows = await sql<Row[]>`
    SELECT ${ROW(sql)} FROM digests ${after}
    ORDER BY at DESC, id DESC
    LIMIT ${DIGEST_PAGE_SIZE + 1}`
  const digests = rows.slice(0, DIGEST_PAGE_SIZE).map(row)
  return { digests, next: rows.length > DIGEST_PAGE_SIZE ? digests.at(-1)!.id : null }
}

/** One digest's page with the ids and times of the digests just older and just newer, or `null`. */
export async function readDigestPage(sql: postgres.Sql, id: string): Promise<DigestPage | null> {
  const [found] = await sql<(Row & { text: string; summary: string | null })[]>`
    SELECT ${ROW(sql)}, text, summary FROM digests WHERE id = ${id}`
  if (!found) return null
  const [older] = await sql<{ id: string; at: Date }[]>`
    SELECT id, at FROM digests WHERE (at, id) < (${found.at}::timestamptz, ${id}::uuid)
    ORDER BY at DESC, id DESC LIMIT 1`
  const [newer] = await sql<{ id: string; at: Date }[]>`
    SELECT id, at FROM digests WHERE (at, id) > (${found.at}::timestamptz, ${id}::uuid)
    ORDER BY at ASC, id ASC LIMIT 1`
  return {
    ...row(found),
    text: found.text,
    summary: found.summary,
    previousId: older?.id ?? null,
    previousAt: older?.at.toISOString() ?? null,
    nextId: newer?.id ?? null,
    nextAt: newer?.at.toISOString() ?? null,
  }
}

/**
 * {@link readDigestList} for a viewer of `scope`. A digest's text holds every group's work, so one
 * who does not see every group ({@link seesEveryGroup}) gets an empty list, and `null` for a
 * `before`, as if no digest existed.
 */
export async function readDigestListFor(
  sql: postgres.Sql,
  before: string | null,
  scope: GroupScope,
): Promise<DigestList | null> {
  if (await seesEveryGroup(sql, scope)) return await readDigestList(sql, before)
  return before === null ? { digests: [], next: null } : null
}

/** {@link readDigestPage} for a viewer of `scope`: `null` unless they see every group. */
export async function readDigestPageFor(
  sql: postgres.Sql,
  id: string,
  scope: GroupScope,
): Promise<DigestPage | null> {
  return await seesEveryGroup(sql, scope) ? await readDigestPage(sql, id) : null
}
