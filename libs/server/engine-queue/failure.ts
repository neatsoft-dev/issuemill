/**
 * How the dispatcher words a caught exception in its log (docs/queue-dispatch.md, "When a pass
 * runs"). Error text can hold private input, so a log line takes a category from a fixed set and
 * nothing of the exception itself.
 *
 * @module
 */

/**
 * An error whose message this codebase wrote for the log and which holds no upstream text, so
 * {@link failureCategory} passes it through. Never put a caught error's text in it: not its
 * message, name, code, stack or cause.
 */
export class DiagnosticError extends Error {}

/**
 * A failed `gh` call. Its message holds what `gh` printed, so {@link failureCategory} answers its
 * `category`, a fixed text chosen by the code that throws it (`github.ts`), never `gh`'s words.
 */
export class GhError extends Error {
  constructor(message: string, readonly category: string) {
    super(message)
  }
}

const NAMES = new Map<unknown, string>([
  [`TimeoutError`, `timed out`],
  [`AbortError`, `aborted`],
  [`ConnectionRefused`, `connection failed`],
  [`ConnectionReset`, `connection failed`],
  [`PostgresError`, `database error`],
  [`NotFound`, `not found`],
  [`PermissionDenied`, `permission denied`],
  [`NotCapable`, `permission denied`],
  [`TypeError`, `code or data fault`],
  [`RangeError`, `code or data fault`],
  [`ReferenceError`, `code or data fault`],
  [`SyntaxError`, `code or data fault`],
])

const CODES = new Map<unknown, string>([
  [`CONNECT_TIMEOUT`, `connection failed`],
  [`CONNECTION_CLOSED`, `connection failed`],
  [`CONNECTION_ENDED`, `connection failed`],
  [`CONNECTION_DESTROYED`, `connection failed`],
  [`ECONNREFUSED`, `connection failed`],
  [`ECONNRESET`, `connection failed`],
  [`ENOENT`, `not found`],
  [`EACCES`, `permission denied`],
  [`EPERM`, `permission denied`],
])

/**
 * What a log line may say of `error`: a {@link DiagnosticError}'s own message, a {@link GhError}'s
 * category, else the fixed category of its `code` or `name`, else `unexpected error`. It takes any
 * thrown value.
 */
export function failureCategory(error: unknown): string {
  if (error instanceof DiagnosticError) return error.message
  if (error instanceof GhError) return error.category
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown }
  return CODES.get(code) ?? NAMES.get(name) ?? `unexpected error`
}
