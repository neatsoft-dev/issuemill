/**
 * The Limits page's Pushes section (spy4x/issuemill#905): whether the engine's pushes are on, as
 * `GET /api/engine/pushes` answers it, and the ask for a test push, `engine.push.test`.
 *
 * @module
 */
import { signal } from "@preact/signals"
import type { EnginePushStatus, TestPushRequest } from "@domain/engine"
import { LIMITS_TEXT } from "@ui/limits-text.ts"
import { callCommand, type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { apiFetch } from "./api.ts"
import {
  type EngineReadFailure,
  failedRead,
  failureOf,
  type ReadFailure,
  readFailure,
  refusedRead,
} from "./engine-read.ts"
import { refusalWords } from "./limits-actions.ts"
import { READ_KEYS } from "./read-keys.ts"

/** The API path of the push state and the latest test push. */
export const ENGINE_PUSHES_PATH = `/api/engine/pushes`

/** One read's outcome: the push state and the latest test push, or why it failed. */
export type EnginePushesRead = { ok: true; status: EnginePushStatus } | EngineReadFailure

/** What the store calls. Injected so tests need no network. */
export interface EnginePushesDependencies {
  read(): Promise<EnginePushesRead>
  /** Asks for a test push; answers the new request, or the one that waits already. */
  test(): Promise<TestPushRequest>
}

/** The read of `GET /api/engine/pushes` and the `engine.push.test` command. */
export const enginePushesHttp: EnginePushesDependencies = {
  read: async () => {
    const result = await apiFetch<EnginePushStatus>(ENGINE_PUSHES_PATH, {})
    return result.ok ? { ok: true, status: result.data } : readFailure(result)
  },
  test: () => callCommand<TestPushRequest>(`engine.push.test`, {}),
}

/**
 * The Pushes section's state: the last read (`null` until one arrives), why the last read failed
 * (`refused` drops what was shown), whether a test push ask is on its way, and why the last one was
 * refused. It reads only while the page is open (`open` returns the close), so a change hint costs
 * nothing elsewhere; an answer older than a later read, or one that arrives after the close or a
 * reset, is dropped. One ask at a time: a second press while one is on its way sends nothing. The
 * device's last copy shows at once, unless an answer is shown, until the server's answer replaces it.
 */
export function createEnginePushesStore(
  dependencies: EnginePushesDependencies = enginePushesHttp,
  device: LocalReads = noLocalReads,
) {
  const status = signal<EnginePushStatus | null>(null)
  const failure = signal<ReadFailure | null>(null)
  const testPending = signal(false)
  const testMessage = signal<string | null>(null)
  /** Whether the status shown is an answer or a copy, so a copy never replaces an answer. */
  let shown = false
  let opened = 0
  const isOpen = () => opened > 0
  let reads = 0
  // Counts resets, so an ask that answers after the person signed out changes nothing.
  let resets = 0

  async function refresh(): Promise<void> {
    if (!isOpen()) return
    const read = ++reads
    const current = () => read === reads && opened > 0
    try {
      const answer = await device.through(
        READ_KEYS.enginePushes,
        async () => {
          const result = await dependencies.read()
          return result.ok ? result.status : refusedRead(result)
        },
        (copy) => {
          if (!current() || (copy && shown)) return false
          status.value = copy?.value ?? null
        },
      )
      if (!current()) return
      status.value = answer.value
      shown = true
      // A copy is the answer when the server could not be reached.
      failure.value = answer.fresh ? null : `unreachable`
    } catch (cause) {
      if (!current()) return
      if (failedRead(cause).refused) {
        status.value = null
        shown = false
      }
      failure.value = failureOf(cause)
    }
  }

  /** The page opened: read now and on every refresh, until the returned close runs. */
  function open(): () => void {
    opened++
    void refresh()
    let closed = false
    return () => {
      if (closed) return
      closed = true
      opened--
    }
  }

  /** Asks for a test push and shows the request the API answered. */
  async function sendTestPush(): Promise<void> {
    if (testPending.value) return
    testPending.value = true
    testMessage.value = null
    const read = reads
    const session = resets
    try {
      const request = await dependencies.test()
      // A read that began since the ask knows as much or more, so it wins.
      if (read === reads && status.value) status.value = { ...status.value, test: request }
    } catch (cause) {
      if (session === resets) testMessage.value = refusalWords(cause, LIMITS_TEXT.pushesFailed)
    } finally {
      if (session === resets) testPending.value = false
    }
  }

  function reset(): void {
    reads++
    resets++
    shown = false
    status.value = null
    failure.value = null
    testPending.value = false
    testMessage.value = null
  }

  return { status, failure, testPending, testMessage, open, isOpen, refresh, sendTestPush, reset }
}

export type EnginePushesStore = ReturnType<typeof createEnginePushesStore>

/** The app's one Pushes store, read by the Limits page. */
export const enginePushesStore = createEnginePushesStore(enginePushesHttp, localReads)
