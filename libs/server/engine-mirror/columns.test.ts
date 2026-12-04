/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type } from "arktype"
import { type Column, ColumnKind, columnValidator, mapValue, sqliteText } from "./columns.ts"

function accepts(kind: ColumnKind, value: unknown, nullable = false): boolean {
  const column: Column = { name: `c`, kind, nullable }
  return !(columnValidator(column)(value) instanceof type.errors)
}

/** Dollars and their micro-dollars; 2.01 times a million is 2009999.9999999998 in floating point. */
const DOLLARS_TO_MICROS: [number, number][] = [
  [50, 50_000_000],
  [0, 0],
  [0.1, 100_000],
  [19.99, 19_990_000],
  [2.01, 2_010_000],
]

Deno.test("dollars become whole micro-dollars with no rounding error", () => {
  for (const [dollars, micros] of DOLLARS_TO_MICROS) {
    expect(accepts(ColumnKind.Micros, dollars)).toBe(true)
    expect(mapValue(ColumnKind.Micros, dollars)).toBe(micros)
  }
})

Deno.test("dollars finer than a micro-dollar, or too large for an exact integer, are refused", () => {
  for (const dollars of [0.0000015, 1e-7, 1e10, Infinity, NaN]) {
    expect(accepts(ColumnKind.Micros, dollars)).toBe(false)
  }
})

Deno.test("a timestamp is ISO 8601 in UTC with at most milliseconds, and a real date", () => {
  for (
    const value of [`2026-11-11T20:52:52.552Z`, `2026-11-10T19:29:27Z`, `2024-02-29T00:00:00.5Z`]
  ) {
    expect(accepts(ColumnKind.Timestamp, value)).toBe(true)
  }
  for (
    const value of [
      `2026-02-30T00:00:00.000Z`,
      `2026-11-11T25:00:00.000Z`,
      `2026-11-11T20:52:52.5521Z`,
      `2026-11-11T20:52:52.552+01:00`,
      `2026-11-11 20:52:52`,
      `yesterday`,
      1794430443179,
    ]
  ) {
    expect(accepts(ColumnKind.Timestamp, value)).toBe(false)
  }
})

Deno.test("an INTEGER 0 or 1 becomes a boolean, and anything else is refused", () => {
  expect(mapValue(ColumnKind.Boolean, 0)).toBe(false)
  expect(mapValue(ColumnKind.Boolean, 1)).toBe(true)
  expect(accepts(ColumnKind.Boolean, 2)).toBe(false)
  expect(accepts(ColumnKind.Boolean, `1`)).toBe(false)
})

Deno.test("JSON text passes as text, and text that is not JSON or holds \\u0000 is refused", () => {
  expect(accepts(ColumnKind.Json, `[{"label":"Keep"}]`)).toBe(true)
  expect(accepts(ColumnKind.Json, `null`)).toBe(true)
  expect(mapValue(ColumnKind.Json, `[1]`)).toBe(`[1]`)
  expect(accepts(ColumnKind.Json, `{"a":`)).toBe(false)
  expect(accepts(ColumnKind.Json, `"a\\u0000b"`)).toBe(false)
  expect(accepts(ColumnKind.Json, `"a\\\\\\u0000b"`)).toBe(false)
  expect(accepts(ColumnKind.Json, `"printf '\\\\u0000'"`)).toBe(true)
  expect(accepts(ColumnKind.Json, `"a\\\\\\\\u0000b"`)).toBe(true)
  expect(accepts(ColumnKind.Json, `"a\\\\\\\\\\u0000b"`)).toBe(false)
})

Deno.test("a UUID is lowercase, so two SQLite keys never become one", () => {
  expect(accepts(ColumnKind.Uuid, `01a1cc62-8ac8-75b4-ba95-0229c4530ff2`)).toBe(true)
  expect(accepts(ColumnKind.Uuid, `01A1CC62-8AC8-75B4-BA95-0229C4530FF2`)).toBe(false)
  expect(accepts(ColumnKind.Uuid, `github:manual:x`)).toBe(false)
})

Deno.test("text with a NUL character is refused, since Postgres cannot store it", () => {
  expect(accepts(ColumnKind.Text, `plain`)).toBe(true)
  expect(accepts(ColumnKind.Text, `a\0b`)).toBe(false)
})

Deno.test("integers outside their Postgres type and non-finite reals are refused", () => {
  expect(accepts(ColumnKind.Int4, 2147483647)).toBe(true)
  expect(accepts(ColumnKind.Int4, 2147483648)).toBe(false)
  expect(accepts(ColumnKind.Int4, 1.5)).toBe(false)
  expect(accepts(ColumnKind.Int8, 2 ** 53 - 1)).toBe(true)
  expect(accepts(ColumnKind.Int8, 2 ** 53)).toBe(false)
  expect(accepts(ColumnKind.Float8, 16.04)).toBe(true)
  expect(accepts(ColumnKind.Float8, Infinity)).toBe(false)
})

Deno.test("NULL passes only where the column allows it", () => {
  expect(accepts(ColumnKind.Text, null, true)).toBe(true)
  expect(accepts(ColumnKind.Text, null)).toBe(false)
  expect(mapValue(ColumnKind.Boolean, null)).toBe(null)
})

Deno.test("JSON kept as text stays byte for byte, escaped backslashes and whole pairs included", () => {
  for (const text of [`{ "a" : 1 }`, `{"command":"printf '\\\\u0000'"}`, `["\\ud83d\\ude00"]`]) {
    expect(accepts(ColumnKind.JsonText, text)).toBe(true)
    expect(mapValue(ColumnKind.JsonText, text)).toBe(text)
  }
  expect(accepts(ColumnKind.JsonText, `{"a":`)).toBe(false)
})

Deno.test("JSON kept as text loses only what Postgres cannot read: a NUL or half a surrogate pair", () => {
  expect(mapValue(ColumnKind.JsonText, `{ "a\\u0000": "b\\u0000c" }`)).toBe(
    `{"a\uFFFD":"b\uFFFDc"}`,
  )
  expect(mapValue(ColumnKind.JsonText, `["\\ud83d", "\\ude00x"]`)).toBe(`["\uFFFD","\uFFFDx"]`)
})

Deno.test("text reads back as from SQLite: cut at its first NUL, half a surrogate pair replaced", () => {
  expect(sqliteText(`a\uD800b\0c`)).toBe(`a�b`)
  expect(sqliteText(`\0`)).toBe(``)
  expect(sqliteText(`plain 😀`)).toBe(`plain 😀`)
})
