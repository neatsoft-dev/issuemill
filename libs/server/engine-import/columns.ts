/**
 * The column kinds of the old engine's SQLite tables: for each, what a SQLite value must look
 * like (an arktype type), how it becomes the value Postgres stores, and the Postgres type the
 * mirror reads it as. docs/engine-mirror-views.md has the same mapping as a table.
 *
 * @module
 */
import { type Type, type } from "arktype"

/** What a SQLite column holds and what its Postgres column is. */
export enum ColumnKind {
  /** TEXT to TEXT. */
  Text = 1,
  /** TEXT holding a lowercase UUID, to UUID. */
  Uuid,
  /** INTEGER to INT4. */
  Int4,
  /** INTEGER to INT8. */
  Int8,
  /** REAL to FLOAT8. Never money. */
  Float8,
  /** ISO 8601 text in UTC with at most milliseconds, to TIMESTAMPTZ(3). */
  Timestamp,
  /** INTEGER 0 or 1, to BOOLEAN. */
  Boolean,
  /** TEXT holding JSON, to JSONB. */
  Json,
  /** REAL dollars, to INT8 millionths of a dollar, converted exactly. */
  Micros,
  /** TEXT holding JSON, to TEXT kept as it is, for views that parse it with `::json`. */
  JsonText,
}

/** One column: its Postgres name, its SQLite name when that differs, its kind. */
export interface Column {
  name: string
  /** The SQLite column; `name` when absent. */
  source?: string
  kind: ColumnKind
  /** NULL allowed. */
  nullable?: boolean
}

/** A value as it goes to Postgres, inside the JSON the write passes. */
export type MappedValue = string | number | boolean | null

const MICROS_PER_DOLLAR = 1_000_000

/** What a character Postgres cannot hold becomes: U+FFFD, the Unicode replacement character. */
const REPLACEMENT = `\uFFFD`

/**
 * Postgres refuses the NUL character in TEXT and the `\u0000` escape in JSONB, so a value holding
 * one is refused here, where the error can name its row.
 */
const text = type(`string`).narrow((value, ctx) => !value.includes(`\0`) || ctx.reject(`no NUL`))

/** Lowercase only, so two SQLite keys never become one Postgres key. */
const uuid = type(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)

const int4 = type(`-2147483648 <= number.integer <= 2147483647`)

const int8 = type(`number.integer`).narrow((value, ctx) =>
  Number.isSafeInteger(value) || ctx.reject(`a safe integer`)
)

const finite = type(`number`).narrow((value, ctx) =>
  Number.isFinite(value) || ctx.reject(`a finite number`)
)

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/

/** A real instant: `Date` rolls February 30 over to March, so the text must survive a round trip. */
const timestamp = type(`string`).narrow((value, ctx) => {
  const parts = TIMESTAMP.exec(value)
  if (!parts) return ctx.reject(`an ISO 8601 time in UTC`)
  const milliseconds = (parts[2] ?? ``).padEnd(3, `0`)
  const instant = new Date(value)
  return (!Number.isNaN(instant.getTime()) &&
    instant.toISOString() === `${parts[1]}.${milliseconds}Z`) ||
    ctx.reject(`a real date and time`)
})

const boolean = type(`0 | 1`)

/** A `\u0000` escape that is not itself an escaped backslash followed by `u0000`. */
const NUL_ESCAPE = /(?<!\\)(?:\\\\)*\\u0000/

const json = type(`string.json`).narrow((value, ctx) =>
  !NUL_ESCAPE.test(value) || ctx.reject(`JSON without \\u0000`)
)

/** Dollars that convert to whole millionths with no remainder. */
const micros = finite.narrow((value, ctx) => {
  const converted = Math.round(value * MICROS_PER_DOLLAR)
  return (Number.isSafeInteger(converted) && converted / MICROS_PER_DOLLAR === value) ||
    ctx.reject(`dollars with at most six decimals`)
})

/** The arktype type a SQLite value of each kind must match, NULL aside. */
const VALIDATORS: Record<ColumnKind, Type> = {
  [ColumnKind.Text]: text,
  [ColumnKind.Uuid]: uuid,
  [ColumnKind.Int4]: int4,
  [ColumnKind.Int8]: int8,
  [ColumnKind.Float8]: finite,
  [ColumnKind.Timestamp]: timestamp,
  [ColumnKind.Boolean]: boolean,
  [ColumnKind.Json]: json,
  [ColumnKind.Micros]: micros,
  [ColumnKind.JsonText]: type(`string.json`),
}

/**
 * The type each value takes inside `jsonb_to_recordset`. JSON goes in as text and is cast after,
 * so the JSON `null` stays a JSONB `null` instead of turning into SQL NULL.
 */
export const RECORD_TYPES: Record<ColumnKind, string> = {
  [ColumnKind.Text]: `text`,
  [ColumnKind.Uuid]: `uuid`,
  [ColumnKind.Int4]: `int4`,
  [ColumnKind.Int8]: `int8`,
  [ColumnKind.Float8]: `float8`,
  [ColumnKind.Timestamp]: `timestamptz(3)`,
  [ColumnKind.Boolean]: `boolean`,
  [ColumnKind.Json]: `text`,
  [ColumnKind.Micros]: `int8`,
  [ColumnKind.JsonText]: `text`,
}

/** The arktype type of one column, NULL included when the column allows it. */
export function columnValidator(column: Column): Type {
  const base = VALIDATORS[column.kind]
  return column.nullable ? base.or(`null`) : base
}

/** Turns a value that passed {@link columnValidator} into the value Postgres stores. */
export function mapValue(kind: ColumnKind, value: unknown): MappedValue {
  if (value === null) return null
  switch (kind) {
    case ColumnKind.Boolean:
      return value === 1
    case ColumnKind.Micros:
      return Math.round((value as number) * MICROS_PER_DOLLAR)
    case ColumnKind.JsonText:
      return readableJson(value as string)
    default:
      return value as MappedValue
  }
}

/** An escape Postgres's JSON parser refuses to turn into text: NUL, or half a surrogate pair. */
const UNREADABLE_ESCAPE = /\\u(?:0000|d[89a-f])/i

/**
 * Every string in a parsed JSON value, keys included, with NULs and lone surrogates replaced. Only
 * for JSON values: a `Date` would come back as `{}`.
 */
export function readable<T>(value: T): T
export function readable(value: unknown): unknown {
  if (typeof value === `string`) return value.replaceAll(`\0`, REPLACEMENT).toWellFormed()
  if (Array.isArray(value)) return value.map(readable)
  if (value && typeof value === `object`) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [readable(key), readable(item)]),
    )
  }
  return value
}

/**
 * Valid JSON text as Postgres's `->>` can read it. Postgres refuses the whole document when one
 * string holds `\u0000` or half a surrogate pair, so such a document is written again with U+FFFD
 * in their place; any other document, escaped backslashes and whole pairs included, stays byte for
 * byte as SQLite holds it.
 */
export function readableJson(text: string): string {
  if (!UNREADABLE_ESCAPE.test(text)) return text
  const parsed = JSON.parse(text)
  const cleaned = JSON.stringify(readable(parsed))
  return cleaned === JSON.stringify(parsed) ? text : cleaned
}

/**
 * A string as the mirror read it back from the old file: SQLite stored it as UTF-8, which turned
 * half a surrogate pair into U+FFFD, and `node:sqlite` returns TEXT up to its first NUL. The
 * transcript import stores its text this way, so its rows equal the ones the mirror copied.
 */
export function sqliteText(value: string): string {
  const nul = value.indexOf(`\0`)
  return (nul === -1 ? value : value.slice(0, nul)).toWellFormed()
}
