/**
 * The `digests` table (`2026_12_16_0053_digests.sql`): one row per digest `engine:report --store`
 * makes, shadow mode included (docs/engine-report.md, "What is stored").
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type { Digest } from "./digest.ts"

/** One digest as it is stored. */
export interface StoredDigest {
  /** When it was made: the window's end. */
  at: Date
  /** The window's start. */
  since: Date
  /** The whole report as printed, never the push's cut body. */
  text: string
  /** The facts the text was made from. */
  facts: Digest
  /** The model's few sentences on top (`digestSummary`); `null` when it wrote none. */
  summary: string | null
}

/** The facts as JSON: dates as ISO strings and the notes map as an object keyed by run id. */
export function factsJson(facts: Digest): postgres.JSONValue {
  return JSON.parse(
    JSON.stringify(facts, (_, value) => value instanceof Map ? Object.fromEntries(value) : value),
  )
}

/** When the newest digest stored before `now` was made: its window's end; `null` for none. */
export async function lastDigestAt(sql: postgres.Sql, now: Date): Promise<Date | null> {
  const [row] = await sql<{ at: Date }[]>`
    SELECT at FROM digests WHERE at < ${now} ORDER BY at DESC LIMIT 1`
  return row?.at ?? null
}

/** Stores one digest and answers its id. */
export async function storeDigest(sql: postgres.Sql, digest: StoredDigest): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO digests (id, at, since, text, facts, summary)
    VALUES (${id}, ${digest.at}, ${digest.since}, ${digest.text}, ${
    sql.json(factsJson(digest.facts))
  }, ${digest.summary})`
  return id
}
