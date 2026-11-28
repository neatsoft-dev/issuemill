import { isRefusal, ReadRefused } from "@spy4x/realtime/read-cache"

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
