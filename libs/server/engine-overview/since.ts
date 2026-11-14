import type postgres from "postgres"
import { ACROSS_DAYS } from "@domain/engine"

/** The start of the cards across projects: {@link ACROSS_DAYS} × 24 hours before `now`. */
export const acrossSince = (now: Date): Date =>
  new Date(now.getTime() - ACROSS_DAYS * 24 * 60 * 60 * 1000)

/** A span of time: from `since`, to `until` excluded; a `null` `until` has no end. */
export interface Span {
  since: Date
  until: Date | null
}

/** The span of the cards across projects: from {@link acrossSince}, with no end. */
export const acrossSpan = (now: Date): Span => ({ since: acrossSince(now), until: null })

/** `column < until` for a span with an end, else `TRUE`. */
export const before = (sql: postgres.Sql, column: string, until: Date | null) =>
  until === null ? sql`TRUE` : sql`${sql(column)} < ${until}`
