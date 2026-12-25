import { isRefusal, ReadRefused, type ReadResult } from "@spy4x/realtime/read-cache"

/** Why a page shows no fresh answer: the server refused this person, or it could not be reached. */
export type ReadFailure = `refused` | `unreachable`

/** What a read through the device that threw means for the page: {@link ReadFailure}. */
export function failureOf(cause: unknown): ReadFailure {
  return failedRead(cause).refused ? `refused` : `unreachable`
}

/**
 * When the device's copy shown was taken (ISO), or `null` when the server answered just now. A
 * change made on this device over a copy keeps this time, since the rest of the copy is that old.
 */
export function copyTime(answer: Pick<ReadResult<unknown>, `fresh` | `savedAt`>): string | null {
  return answer.fresh ? null : new Date(answer.savedAt).toISOString()
}

/**
 * Why an engine read failed, with the HTTP status and error code that tell the device what to do
 * with its copy (`@spy4x/realtime/read-cache`): a refusal deletes it, a proxy's answer shows it.
 */
export interface EngineReadFailure {
  ok: false
  error: string
  status?: number
  code?: string
}

/** The failure of an `apiFetch` answer that was not ok. */
export function readFailure(
  result: { status: number; error: { message: string; code?: string } },
): EngineReadFailure {
  return { ok: false, error: result.error.message, status: result.status, code: result.error.code }
}

/** Throws `failure` as the refusal the device's read copies understand. */
export function refusedRead(failure: EngineReadFailure): never {
  throw new ReadRefused(failure, failure.status ?? 0, failure.code)
}

/**
 * What a read through the device that threw says: its message, and whether the server refused
 * this person, in which case the device deleted its copy and the page drops what it shows.
 */
export function failedRead(cause: unknown): { error: string; refused: boolean } {
  if (cause instanceof ReadRefused) {
    return { error: (cause.failure as EngineReadFailure).error, refused: isRefusal(cause) }
  }
  return { error: cause instanceof Error ? cause.message : String(cause), refused: false }
}
