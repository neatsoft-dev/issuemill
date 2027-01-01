import { expect } from "@std/expect"
import { DiagnosticError, failureCategory, GhError } from "./failure.ts"

const PRIVATE = `private-value-1801`
const thrown = (fields: { name?: string; code?: unknown }) =>
  Object.assign(new Error(PRIVATE), fields)

const ROWS: [string, unknown, string][] = [
  [`a DiagnosticError`, new DiagnosticError(`claude timed out`), `claude timed out`],
  [`a GhError`, new GhError(PRIVATE, `GitHub: rate limited`), `GitHub: rate limited`],
  [`name TimeoutError`, new DOMException(PRIVATE, `TimeoutError`), `timed out`],
  [`name AbortError`, new DOMException(PRIVATE, `AbortError`), `aborted`],
  ...[
    `CONNECT_TIMEOUT`,
    `CONNECTION_CLOSED`,
    `CONNECTION_ENDED`,
    `CONNECTION_DESTROYED`,
    `ECONNREFUSED`,
    `ECONNRESET`,
  ].map((
    code,
  ): [string, unknown, string] => [`code ${code}`, thrown({ code }), `connection failed`]),
  [`name ConnectionRefused`, thrown({ name: `ConnectionRefused` }), `connection failed`],
  [`name ConnectionReset`, thrown({ name: `ConnectionReset` }), `connection failed`],
  [`name PostgresError`, thrown({ name: `PostgresError`, code: `23505` }), `database error`],
  [`code ENOENT`, thrown({ code: `ENOENT` }), `not found`],
  [`name NotFound`, thrown({ name: `NotFound` }), `not found`],
  [`code EACCES`, thrown({ code: `EACCES` }), `permission denied`],
  [`code EPERM`, thrown({ code: `EPERM` }), `permission denied`],
  [`name PermissionDenied`, thrown({ name: `PermissionDenied` }), `permission denied`],
  [`name NotCapable`, thrown({ name: `NotCapable` }), `permission denied`],
  [`a TypeError`, new TypeError(PRIVATE), `code or data fault`],
  [`a RangeError`, new RangeError(PRIVATE), `code or data fault`],
  [`a ReferenceError`, new ReferenceError(PRIVATE), `code or data fault`],
  [`a SyntaxError`, new SyntaxError(PRIVATE), `code or data fault`],
  [`a plain Error`, new Error(PRIVATE), `unexpected error`],
  [`a string`, PRIVATE, `unexpected error`],
  [`null`, null, `unexpected error`],
  [`undefined`, undefined, `unexpected error`],
  [`an object with no fields`, {}, `unexpected error`],
  [`a private name and code`, thrown({ name: PRIVATE, code: PRIVATE }), `unexpected error`],
  [`a numeric code`, thrown({ code: 23505 }), `unexpected error`],
  [`name constructor`, thrown({ name: `constructor`, code: `__proto__` }), `unexpected error`],
  [`name __proto__`, { name: `__proto__`, code: `constructor` }, `unexpected error`],
]

for (const [input, error, category] of ROWS) {
  Deno.test(`${input} is logged as "${category}"`, () => {
    expect(failureCategory(error)).toBe(category)
  })
}
